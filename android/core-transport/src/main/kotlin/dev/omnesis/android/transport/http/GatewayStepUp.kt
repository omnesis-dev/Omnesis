// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.http

import dev.omnesis.android.transport.GatewayException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Request

/**
 * Shows the gateway's step-up page and returns the address it sent the person back to. Throws
 * [GatewayStepUpException] with [GatewayStepUpException.Reason.CANCELLED] when the person left
 * the page without finishing it.
 */
typealias StepUpConfirm = suspend (page: String, callbackScheme: String) -> String

/** Why a step-up did not happen. */
class GatewayStepUpException(val reason: Reason) : Exception("step-up ${reason.name.lowercase()}") {
    enum class Reason {
        /** The person left the gateway's page. Nothing changed; they can try again. */
        CANCELLED,

        /**
         * The page returned without a confirmation the gateway holds for this phone: it expired, or
         * the passkey was never used.
         */
        NOT_CONFIRMED,

        /**
         * No step-up can start now (403 `STEP_UP_UNAVAILABLE`): a security lock is on, or the gateway
         * has no secure address of its own.
         */
        UNAVAILABLE,

        /** The gateway answered something this app does not understand. */
        UNEXPECTED,
    }
}

/**
 * Sends an administrative request and, when the gateway asks for the owner's passkey first
 * (428 `STEP_UP_REQUIRED`, `packages/gateway/src/http/step-up.ts`), runs that confirmation and
 * sends the request again with its one-use step-up id. Mirrors the iOS `GatewayStepUp`.
 *
 * The passkey works only on the gateway's own origin, so the prompt runs on a gateway page in the
 * phone's browser (`packages/gateway/src/http/step-up-page.ts`):
 *
 * 1. With the request's own credential, open a ceremony for exactly the refused request
 *    (`POST /admin/step-up/page` with the refusal's method, path and body hash).
 * 2. Show the page the gateway named; the owner confirms there, and the page returns to
 *    `omnesis-step-up://done?ceremony=…`, carrying nothing secret.
 * 3. Collect the step-up id with the same credential (`POST /admin/step-up/page/result`) and send
 *    the request again with `X-Omnesis-Step-Up`.
 *
 * A step-up id that expired or was spent in between is refused with another 428, and the
 * confirmation starts over once. A gateway that never asks (one older than step-up, or a device
 * it does not ask) answers the first request, and nothing else happens.
 */
class GatewayStepUp(private val http: GatewayHttp, private val confirm: StepUpConfirm) {

    /**
     * Sends [request], confirming with the owner's passkey whenever the gateway asks, and returns
     * the 2xx body. The request's body must be one that can be sent twice (any in-memory body).
     */
    suspend fun send(request: Request): String {
        var attempt = request
        var confirmations = 0
        while (true) {
            try {
                return http.execute(attempt)
            } catch (refusal: GatewayException.ServerError) {
                val target = refusedTarget(refusal) ?: throw refusal
                if (confirmations >= MAX_CONFIRMATIONS) throw refusal
                confirmations += 1
                attempt = request.newBuilder().header(HEADER, stepUp(target)).build()
            }
        }
    }

    @Serializable
    internal data class Target(val method: String, val path: String, val bodySha256: String)

    @Serializable
    private data class Opened(val ceremony: String = "", val page: String = "")

    @Serializable
    private data class CeremonyBody(val ceremony: String)

    @Serializable
    private data class Collected(val stepUpId: String = "")

    /** One confirmation on the gateway's page for [target]. */
    private suspend fun stepUp(target: Target): String {
        val opened = ceremonyCall<Target, Opened>("admin/step-up/page", target)
        val page = opened.page.toHttpUrlOrNull()
        if (opened.ceremony.isBlank() || page == null || !page.isHttps) {
            throw GatewayStepUpException(GatewayStepUpException.Reason.UNEXPECTED)
        }
        val returned = confirm(opened.page, CALLBACK_SCHEME)
        if (ceremony(returned) != opened.ceremony) {
            throw GatewayStepUpException(GatewayStepUpException.Reason.UNEXPECTED)
        }
        val collected = ceremonyCall<CeremonyBody, Collected>(
            "admin/step-up/page/result",
            CeremonyBody(opened.ceremony),
        )
        if (collected.stepUpId.isBlank()) throw GatewayStepUpException(GatewayStepUpException.Reason.UNEXPECTED)
        return collected.stepUpId
    }

    private suspend inline fun <reified B, reified T> ceremonyCall(path: String, body: B): T =
        try {
            http.postJson(path, body)
        } catch (error: GatewayException.Network) {
            throw error
        } catch (error: GatewayException) {
            throw GatewayStepUpException(ceremonyFailure(error))
        }

    companion object {
        /** The scheme the gateway's page returns to (`STEP_UP_CALLBACK_SCHEME`). */
        const val CALLBACK_SCHEME = "omnesis-step-up"
        internal const val HEADER = "X-Omnesis-Step-Up"

        /**
         * Says this app runs the passkey step-up, which is what lets the gateway guard a watch
         * decision from it. Sent only where the gateway advertises `watchApprovalStepUp`.
         */
        val APP_HEADERS = mapOf("X-Omnesis-App-Step-Up" to "1")

        /** One confirmation, and one more when the first id was refused. */
        internal const val MAX_CONFIRMATIONS = 2

        /** The request a 428 `STEP_UP_REQUIRED` names, as the ceremony must name it. */
        internal fun refusedTarget(error: GatewayException.ServerError): Target? {
            if (error.status != 428 || error.code != "STEP_UP_REQUIRED") return null
            val detail = error.detail as? JsonObject ?: return null
            fun field(name: String) = (detail[name] as? JsonPrimitive)?.takeIf { it.isString }?.content
            val method = field("method") ?: return null
            val path = field("path") ?: return null
            val bodySha256 = field("bodySha256") ?: return null
            return Target(method, path, bodySha256)
        }

        /** The ceremony a page's return address names, when it is the gateway page's own. */
        fun ceremony(returnedTo: String): String? {
            val separator = returnedTo.indexOf("://")
            if (separator <= 0) return null
            if (!returnedTo.substring(0, separator).equals(CALLBACK_SCHEME, ignoreCase = true)) return null
            // Parse the rest as an https address so the host and query read the same way.
            val parsed = "https://${returnedTo.substring(separator + 3)}".toHttpUrlOrNull() ?: return null
            if (parsed.host != "done") return null
            return parsed.queryParameter("ceremony")?.takeIf { it.isNotEmpty() }
        }

        /**
         * 403 `STEP_UP_UNAVAILABLE` is the lock; 409 is a page that returned before the passkey
         * confirmed it and 404 a ceremony that is gone; anything else is unexpected.
         */
        private fun ceremonyFailure(error: GatewayException): GatewayStepUpException.Reason = when {
            error is GatewayException.Forbidden && error.code == "STEP_UP_UNAVAILABLE" ->
                GatewayStepUpException.Reason.UNAVAILABLE
            error is GatewayException.NotFound -> GatewayStepUpException.Reason.NOT_CONFIRMED
            error is GatewayException.ServerError && error.status == 409 -> GatewayStepUpException.Reason.NOT_CONFIRMED
            else -> GatewayStepUpException.Reason.UNEXPECTED
        }
    }
}
