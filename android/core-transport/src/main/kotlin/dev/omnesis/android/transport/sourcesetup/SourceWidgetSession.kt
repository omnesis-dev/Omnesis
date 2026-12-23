// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import dev.omnesis.android.transport.dto.OmnesisJson
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.security.SecureRandom

/**
 * What a provider's own sign-in window is opened with, and what may come back from it. The window
 * shows one page of the paired gateway, which loads the provider's script into a frame of its own.
 */
class SourceWidgetSession private constructor(
    /** The gateway's page. */
    val page: HttpUrl,
    val nonce: String,
    /** The call that starts the provider's window once the page has loaded. */
    val script: String,
    private val frames: List<String>,
) {
    sealed interface Report {
        data class Result(val token: String, val metadata: JsonObject) : Report

        data object Left : Report

        data object Failed : Report
    }

    /** The report in a message from the page, or null when it is not one this window was opened to receive. */
    fun report(message: String): Report? {
        if (message.toByteArray().size > MESSAGE_LIMIT) return null
        val json = runCatching { OmnesisJson.parseToJsonElement(message) as? JsonObject }.getOrNull() ?: return null
        if (json.text("nonce") != nonce) return null
        return when (json.text("type")) {
            "exit" -> Report.Left
            "error" -> Report.Failed
            "result" -> {
                val token = json.text("token")?.takeIf { it.isNotEmpty() && it.toByteArray().size <= TOKEN_LIMIT } ?: return null
                val metadata = json.child("metadata")?.takeIf { it.toString().toByteArray().size <= METADATA_LIMIT } ?: return null
                Report.Result(token, metadata)
            }
            else -> null
        }
    }

    /** Whether [url] is served by the gateway itself. */
    fun isGateway(url: String): Boolean = url.toHttpUrlOrNull()?.let {
        it.scheme == page.scheme && it.host == page.host && it.port == page.port
    } == true

    /** Whether a frame inside the page may show [url]. */
    fun allowsFrame(url: String): Boolean {
        if (url == "about:blank" || url == "about:srcdoc") return true
        val target = url.toHttpUrlOrNull()?.takeIf { it.isHttps && it.username.isEmpty() && it.password.isEmpty() } ?: return false
        return frames.any { origin ->
            val isWildcard = origin.startsWith("https://*.")
            val allowed = (if (isWildcard) origin.replaceFirst("https://*.", "https://") else origin).toHttpUrlOrNull()
            when {
                allowed == null || !allowed.isHttps || allowed.port != target.port || allowed.encodedPath != "/" ||
                    allowed.query != null || allowed.fragment != null || allowed.username.isNotEmpty() -> false
                isWildcard -> target.host.endsWith(".${allowed.host}")
                else -> target.host == allowed.host
            }
        }
    }

    companion object {
        const val MESSAGE_LIMIT = 98_304
        const val TOKEN_LIMIT = 16_384
        const val METADATA_LIMIT = 65_536
        private const val START_LIMIT = 262_144

        /** Null when what the provider sent cannot be opened safely. */
        fun open(gateway: HttpUrl, widget: SignInStep.Widget, origins: WidgetOrigins, nonce: String = newNonce()): SourceWidgetSession? {
            if (!gateway.isHttps) return null
            val page = gateway.newBuilder().encodedPath("/portal/native-widget.html").query(null).fragment(null).build()
            fun list(values: List<String>) = JsonArray(values.map(::JsonPrimitive))
            val start = buildJsonObject {
                put("nonce", JsonPrimitive(nonce))
                put("kind", JsonPrimitive(widget.kind))
                put("payload", JsonObject(widget.payload.mapValues { JsonPrimitive(it.value) }))
                put(
                    "origins",
                    buildJsonObject {
                        put("script", list(origins.script))
                        put("frame", list(origins.frame))
                        put("connect", list(origins.connect))
                    },
                )
            }.toString()
            if (start.toByteArray().size > START_LIMIT) return null
            return SourceWidgetSession(page, nonce, "void window.omnesisWidgetHost.start($start)", origins.frame)
        }

        private fun newNonce(): String =
            ByteArray(32).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) }
    }
}
