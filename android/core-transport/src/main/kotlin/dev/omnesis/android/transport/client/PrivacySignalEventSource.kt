// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.sse.SSEFrame
import dev.omnesis.android.transport.sse.SSEFrameParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

/** Content-free invalidations: ready closes the initial read/subscribe race on every reconnect. */
internal fun privacySignalRequiresRefresh(frame: SSEFrame): Boolean = when (frame.event) {
    "ready" -> true
    "changed" -> runCatching {
        val payload = OmnesisJson.parseToJsonElement(frame.data) as? JsonObject
        payload?.get("topic")?.jsonPrimitive?.content == "answers"
    }.getOrDefault(false)
    else -> false
}

/** One foreground-owned, cancellable connection, using the pairing's pinned streaming client. */
class PrivacySignalEventSource(client: OkHttpClient, private val gatewayUrl: String, private val token: String) {
    // The server sends a heartbeat every 25 seconds; a missing heartbeat must not leave a
    // half-open connection silently preventing approval discovery after a network handoff.
    private val client = client.newBuilder().readTimeout(45, TimeUnit.SECONDS).build()

    fun changes(): Flow<Unit> = callbackFlow {
        val url = gatewayUrl.toHttpUrl().newBuilder().addPathSegments("portal/api/signals").build()
        val call = client.newCall(Request.Builder().url(url)
            .header("Authorization", "Bearer $token")
            .header("Accept", "text/event-stream")
            .header("Cache-Control", "no-cache")
            .header("Accept-Encoding", "identity")
            .build())
        val reader = launch(Dispatchers.IO) {
            try {
                call.execute().use { response ->
                    if (!response.isSuccessful) throw GatewayException.ServerError(response.code, null)
                    val source = response.body?.source() ?: throw GatewayException.InvalidResponse("signals SSE has no body")
                    val parser = SSEFrameParser()
                    while (isActive && !source.exhausted()) {
                        val frame = parser.consume(source.readByte().toInt() and 0xff)
                        if (frame != null && privacySignalRequiresRefresh(frame)) send(Unit)
                    }
                    close()
                }
            } catch (error: Throwable) {
                close(error)
            }
        }
        awaitClose { call.cancel(); reader.cancel() }
    }
}
