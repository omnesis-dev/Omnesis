// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** One way a sign-in can come back from the browser, for the person to pick from. */
data class SignInWay(
    val kind: Kind,
    /** The address the browser ends on. */
    val address: String,
    /** What starts the sign-in over on this way, for [SignInReturnOptions.skip]. */
    val skip: List<String>,
    /** The way the running sign-in uses. */
    val isCurrent: Boolean = false,
    /** Turned down before another way brought an earlier sign-in back. */
    val isPassedOver: Boolean = false,
) {
    enum class Kind(val via: String) { LOOPBACK("loopback"), GATEWAY("gateway"), PAGE("page") }

    companion object {
        /** Null for a way this app does not know, or cannot start over on. */
        fun from(json: JsonObject): SignInWay? {
            return SignInWay(
                kind = Kind.entries.firstOrNull { it.via == json.text("via") } ?: return null,
                address = json.text("address")?.ifEmpty { null } ?: return null,
                skip = json.textsOrNull("skip") ?: return null,
                isCurrent = json.flag("current"),
                isPassedOver = json.flag("passedOver"),
            )
        }
    }
}

/** What a sign-in asks of the person right now, in the source's own words. */
data class SignInChallenge(
    val kind: String,
    val title: String = "",
    val instructions: String? = null,
    val url: String? = null,
    /**
     * Where the browser ends up: `loopback` is the collector's own machine, `gateway` the
     * gateway's callback, `page` the sign-in page at [page], `elsewhere` the provider's page.
     */
    val via: String? = null,
    val page: String? = null,
    /** What to skip to be sent another way, for [SignInReturnOptions.skip]; null when there is none left. */
    val otherWay: List<String>? = null,
    /** Every way this sign-in could come back, in the order they are tried; empty when the collector lists none. */
    val ways: List<SignInWay> = emptyList(),
    /**
     * The gateway lets this sign-in come back to the device that opens it. Without it the page opens
     * in the phone's browser and nothing listens.
     */
    val catchable: Boolean = false,
    val data: String? = null,
    val pattern: String? = null,
    val patternHint: String? = null,
    val fields: List<SourceFormField> = emptyList(),
    val prefill: Map<String, String> = emptyMap(),
    val renderer: String? = null,
    val payload: Map<String, String> = emptyMap(),
) {
    companion object {
        fun from(json: JsonObject): SignInChallenge? {
            return SignInChallenge(
                kind = json.text("kind") ?: return null,
                title = json.text("title").orEmpty(),
                instructions = json.text("instructions"),
                url = json.text("url"),
                via = json.text("via"),
                page = json.text("page"),
                otherWay = json.texts("otherWay").ifEmpty { null },
                ways = json.children("ways").mapNotNull(SignInWay::from),
                catchable = json.flag("catchable"),
                data = json.text("data"),
                pattern = json.text("pattern"),
                patternHint = json.text("patternHint"),
                fields = json.children("fields").mapNotNull(SourceFormField::from),
                prefill = json.textMap("prefill"),
                renderer = json.text("renderer"),
                payload = json.textMap("payload"),
            )
        }
    }
}

/**
 * A running sign-in as the gateway keeps it, from `GET /admin/auth-flows/:id`.
 *
 * The app reads the whole record instead of following events, so a sign-in looks the same after
 * the app was in the background as if it never left.
 */
data class SignInRecord(
    val state: String = "starting",
    val authUrl: String? = null,
    val qrData: String? = null,
    val message: String? = null,
    val widget: Widget? = null,
    val pendingChallenge: Pending? = null,
    val errorMessage: String? = null,
    val errorDetail: Failure? = null,
    /** Every account the finished sign-in covers. */
    val accountIds: List<String> = emptyList(),
    val accessEndsAt: String? = null,
    val notices: List<Notice> = emptyList(),
) {
    data class Widget(val kind: String, val payload: Map<String, String>)

    data class Pending(val id: String, val challenge: SignInChallenge, val expectsAnswer: Boolean = true)

    data class Notice(val title: String, val detail: String? = null)

    data class Failure(
        val code: String? = null,
        val fileKey: String? = null,
        val remedy: String? = null,
        val retryAfterMs: Double? = null,
    )

    companion object {
        fun from(json: JsonObject): SignInRecord? {
            val accounts = json.texts("resolvedAccountIds").ifEmpty { listOfNotNull(json.text("resolvedAccountId")) }
                .filter { it.isNotEmpty() }.distinct()
            return SignInRecord(
                state = json.text("state") ?: return null,
                authUrl = json.text("authUrl"),
                qrData = json.text("qrData"),
                message = json.text("message"),
                widget = json.child("widget")?.let { widget -> widget.text("kind")?.let { Widget(it, widget.textMap("payload")) } },
                pendingChallenge = json.child("pendingChallenge")?.let(::pending),
                errorMessage = json.text("errorMessage"),
                errorDetail = json.child("errorDetail")
                    ?.let { Failure(it.text("code"), it.text("fileKey"), it.text("remedy"), it.number("retryAfterMs")) },
                accountIds = accounts,
                accessEndsAt = accounts.firstOrNull()?.let { json.child("resolvedAccountStates")?.child(it)?.text("expiresAt") },
                notices = json.children("resolvedNotices").mapNotNull { notice -> notice.text("title")?.let { Notice(it, notice.text("detail")) } },
            )
        }

        private fun pending(json: JsonObject): Pending? {
            return Pending(
                id = json.text("id") ?: return null,
                challenge = json.child("challenge")?.let(SignInChallenge::from) ?: return null,
                expectsAnswer = (json["expectsAnswer"] as? JsonPrimitive)?.booleanOrNull != false,
            )
        }
    }
}

/** What the sign-in screen shows for a record. */
sealed interface SignInStep {
    data object Starting : SignInStep

    /** Nothing to do; the provider's own words when it sent any. */
    data class Waiting(val message: String?) : SignInStep

    /** An answer went through and the sign-in is being completed. */
    data class Finishing(val message: String?) : SignInStep

    /** A page to open in a browser. */
    data class Page(
        val url: String,
        val title: String? = null,
        val instructions: String? = null,
        /** Whether the address of the last page, or its code, can be pasted back. */
        val acceptsPaste: Boolean = false,
        /** The last page loads only on the machine that runs the collector. */
        val finishesOnCollector: Boolean = false,
        /** The return address of the sign-in page this one comes back through. */
        val signInPage: String? = null,
        /**
         * The last page is the gateway's own, which takes the sign-in without this app. Said only of a
         * sign-in that had other ways to end; any other opens like a page that brings nothing back.
         */
        val finishesOnGateway: Boolean = false,
        /** See [SignInChallenge.otherWay]. */
        val otherWay: List<String>? = null,
        /** See [SignInChallenge.ways]. */
        val ways: List<SignInWay> = emptyList(),
        /** See [SignInChallenge.catchable]. */
        val catchable: Boolean = false,
    ) : SignInStep {
        /** Where this device can catch the redirect that ends the sign-in, if it can. */
        val catchPlan: CatchPlan? = if (catchable && finishesOnCollector && acceptsPaste) SignInReturns.catchPlan(url) else null
    }

    /** A code another app has to scan. */
    data class Scan(val data: String, val title: String? = null, val instructions: String? = null) : SignInStep

    /** A code the provider sent the person. */
    data class Code(val id: String, val challenge: SignInChallenge) : SignInStep

    /** Values the provider wants typed in. */
    data class Fields(val id: String, val challenge: SignInChallenge) : SignInStep

    /** A sign-in the provider runs in a window of its own. */
    data class Widget(
        val kind: String,
        val payload: Map<String, String> = emptyMap(),
        val title: String? = null,
        val instructions: String? = null,
    ) : SignInStep

    /** A step of a kind this app cannot draw. */
    data class Unsupported(val title: String, val instructions: String?) : SignInStep

    companion object {
        /**
         * The step for [record]. [acceptsAuthCode] is the source's own word on pasted codes, which
         * a page from an older collector does not carry. [hasStartedOver] tells that the sign-in
         * already left another way to end.
         */
        fun of(record: SignInRecord, acceptsAuthCode: Boolean, hasStartedOver: Boolean = false): SignInStep {
            val address = record.authUrl
            val code = record.qrData
            return when {
                record.state == "completing" -> Finishing(record.message)
                record.pendingChallenge != null -> of(record.pendingChallenge, hasStartedOver)
                record.widget != null -> Widget(record.widget.kind, record.widget.payload)
                !code.isNullOrEmpty() -> Scan(code)
                !address.isNullOrEmpty() -> Page(
                    url = address,
                    acceptsPaste = acceptsAuthCode,
                    finishesOnCollector = SignInAddress.returnsToLoopback(address),
                )
                record.message == null && record.state == "starting" -> Starting
                else -> Waiting(record.message)
            }
        }

        private fun of(pending: SignInRecord.Pending, hasStartedOver: Boolean): SignInStep {
            val challenge = pending.challenge
            val title = challenge.title.ifEmpty { null }
            return when {
                challenge.kind == "redirect" && challenge.url != null -> Page(
                    url = challenge.url,
                    title = title,
                    instructions = challenge.instructions,
                    acceptsPaste = pending.expectsAnswer,
                    finishesOnCollector = challenge.via == "loopback",
                    signInPage = challenge.page.takeIf { challenge.catchable && challenge.via == "page" && pending.expectsAnswer },
                    finishesOnGateway = challenge.catchable && challenge.via == "gateway" &&
                        (hasStartedOver || challenge.otherWay != null),
                    otherWay = challenge.otherWay,
                    ways = challenge.ways,
                    catchable = challenge.catchable,
                )
                challenge.kind == "qr" && challenge.data != null -> Scan(challenge.data, title, challenge.instructions)
                challenge.kind == "code" -> Code(pending.id, challenge)
                challenge.kind == "fields" -> Fields(pending.id, challenge)
                challenge.kind == "widget" && challenge.renderer != null ->
                    Widget(challenge.renderer, challenge.payload, title, challenge.instructions)
                challenge.kind == "wait" -> Waiting(title)
                else -> Unsupported(challenge.title, challenge.instructions)
            }
        }
    }
}
