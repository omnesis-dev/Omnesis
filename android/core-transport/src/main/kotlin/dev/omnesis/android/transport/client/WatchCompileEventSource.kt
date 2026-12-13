// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.WatchCompileDocumentDto
import dev.omnesis.android.transport.dto.WatchCompileDoneDto
import dev.omnesis.android.transport.dto.WatchCompileEntryDto
import dev.omnesis.android.transport.dto.WatchCompileQueueDto
import dev.omnesis.android.transport.sse.SSEFrame
import dev.omnesis.android.transport.sse.SSEFrameParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

/** One event of a compile's live feed. */
sealed interface WatchCompileEvent {
    /** The transcript so far; always the first event. */
    data class Snapshot(val document: WatchCompileDocumentDto) : WatchCompileEvent

    /** One new or grown entry. */
    data class Entry(val entry: WatchCompileEntryDto) : WatchCompileEvent

    /**
     * The compile's place in the queue moved: how many wait ahead of it, or null once it started.
     */
    data class Queue(val queuedAhead: Int?) : WatchCompileEvent

    /** How the compile ended; the feed closes after it. */
    data class Done(val done: WatchCompileDoneDto) : WatchCompileEvent
}

/** The event a frame carries, or null for a heartbeat or a frame this build cannot read. */
internal fun watchCompileEventOf(frame: SSEFrame): WatchCompileEvent? = runCatching {
    when (frame.event) {
        "snapshot" -> WatchCompileEvent.Snapshot(
            OmnesisJson.decodeFromString(WatchCompileDocumentDto.serializer(), frame.data),
        )
        "entry" -> WatchCompileEvent.Entry(OmnesisJson.decodeFromString(WatchCompileEntryDto.serializer(), frame.data))
        "queue" -> WatchCompileEvent.Queue(
            OmnesisJson.decodeFromString(WatchCompileQueueDto.serializer(), frame.data).queuedAhead,
        )
        "done" -> WatchCompileEvent.Done(OmnesisJson.decodeFromString(WatchCompileDoneDto.serializer(), frame.data))
        else -> null
    }
}.getOrNull()

/**
 * `GET /admin/watch/watches/:id/compile/events` — a compile followed as it happens, on the pairing's
 * pinned streaming client. The flow fails with [GatewayException.NotFound] once the gateway holds
 * nothing for the watch, and with a server error when it has no room for another feed; the caller
 * then re-reads the transcript instead.
 */
class WatchCompileEventSource(client: OkHttpClient, private val gatewayUrl: String, private val token: String) {
    // The server beats every 25 seconds; a missing beat must not leave a half-open feed.
    private val client = client.newBuilder().readTimeout(45, TimeUnit.SECONDS).build()

    fun follow(watchId: String): Flow<WatchCompileEvent> = callbackFlow {
        val url = gatewayUrl.toHttpUrl().newBuilder()
            .addPathSegments("admin/watch/watches")
            .addPathSegment(watchId)
            .addPathSegments("compile/events")
            .build()
        val call = client.newCall(
            Request.Builder().url(url)
                .header("Authorization", "Bearer $token")
                .header("Accept", "text/event-stream")
                .header("Cache-Control", "no-cache")
                .header("Accept-Encoding", "identity")
                .build(),
        )
        val reader = launch(Dispatchers.IO) {
            try {
                call.execute().use { response ->
                    if (response.code == 404) throw GatewayException.NotFound()
                    if (!response.isSuccessful) throw GatewayException.ServerError(response.code, null)
                    val source = response.body?.source()
                        ?: throw GatewayException.InvalidResponse("compile SSE has no body")
                    val parser = SSEFrameParser()
                    while (isActive && !source.exhausted()) {
                        val frame = parser.consume(source.readByte().toInt() and 0xff) ?: continue
                        val event = watchCompileEventOf(frame) ?: continue
                        send(event)
                        if (event is WatchCompileEvent.Done) break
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
