// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerBegin
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerDone
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerMessages
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerTranscript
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

/** One event of a running answer's live transcript feed. */
sealed interface PrivacyLiveAnswerEvent {
    /** The transcript so far; always the first event of a feed the gateway holds. */
    data class Snapshot(val transcript: PrivacyLiveAnswerTranscript) : PrivacyLiveAnswerEvent

    /** The turn reached its model. */
    data class Begin(val begin: PrivacyLiveAnswerBegin) : PrivacyLiveAnswerEvent

    /** The transcript's tail changed. */
    data class Messages(val change: PrivacyLiveAnswerMessages) : PrivacyLiveAnswerEvent

    /** The turn is over; the feed closes after it and the exchange carries the stored trace. */
    data class Done(val done: PrivacyLiveAnswerDone) : PrivacyLiveAnswerEvent

    /**
     * The gateway has no live transcript to offer for the task: the turn already ended, the
     * gateway restarted or predates live transcripts, or it has no room for another feed. Not an
     * error; the feed closes after it and the exchange itself is the one to read.
     */
    data object Unavailable : PrivacyLiveAnswerEvent
}

/** The event a frame carries, or null for a heartbeat or a frame this build cannot read. */
internal fun privacyLiveAnswerEventOf(frame: SSEFrame): PrivacyLiveAnswerEvent? = runCatching {
    when (frame.event) {
        "snapshot" -> PrivacyLiveAnswerEvent.Snapshot(
            OmnesisJson.decodeFromString(PrivacyLiveAnswerTranscript.serializer(), frame.data),
        )
        "begin" -> PrivacyLiveAnswerEvent.Begin(
            OmnesisJson.decodeFromString(PrivacyLiveAnswerBegin.serializer(), frame.data),
        )
        "messages" -> PrivacyLiveAnswerEvent.Messages(
            OmnesisJson.decodeFromString(PrivacyLiveAnswerMessages.serializer(), frame.data),
        )
        "done" -> PrivacyLiveAnswerEvent.Done(
            OmnesisJson.decodeFromString(PrivacyLiveAnswerDone.serializer(), frame.data),
        )
        else -> null
    }
}.getOrNull()

/**
 * The transcript after [event], or null when nothing is held to show.
 *
 * A snapshot replaces whatever was there. A change that arrives with no snapshot before it has
 * nothing to apply to and is dropped. `messages` keeps the first `from` messages and appends the
 * event's, so the list may shrink or grow.
 */
fun reducePrivacyLiveAnswer(
    current: PrivacyLiveAnswerTranscript?,
    event: PrivacyLiveAnswerEvent,
): PrivacyLiveAnswerTranscript? = when (event) {
    is PrivacyLiveAnswerEvent.Snapshot -> event.transcript
    is PrivacyLiveAnswerEvent.Begin -> current?.copy(provider = event.begin.provider, model = event.begin.model)
    is PrivacyLiveAnswerEvent.Messages -> current?.copy(
        messages = current.messages.take(event.change.from.coerceAtLeast(0)) + event.change.messages,
        omittedParts = event.change.omittedParts,
    )
    is PrivacyLiveAnswerEvent.Done -> current?.copy(state = "done", finishedAt = event.done.finishedAt)
    PrivacyLiveAnswerEvent.Unavailable -> null
}

/**
 * `GET /admin/privacy/answers/:taskId/live/events` — a running answer's agent transcript followed
 * as it grows, on the pairing's pinned streaming client. A gateway that holds nothing for the task
 * (404) or has no room for another feed (503) yields [PrivacyLiveAnswerEvent.Unavailable] and
 * closes; any other failure fails the flow.
 */
class PrivacyLiveAnswerEventSource(client: OkHttpClient, private val gatewayUrl: String, private val token: String) {
    // The server beats every 25 seconds; a missing beat must not leave a half-open feed.
    private val client = client.newBuilder().readTimeout(45, TimeUnit.SECONDS).build()

    fun follow(taskId: String): Flow<PrivacyLiveAnswerEvent> = callbackFlow {
        val url = gatewayUrl.toHttpUrl().newBuilder()
            .addPathSegments("admin/privacy/answers")
            .addPathSegment(taskId)
            .addPathSegments("live/events")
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
                    if (response.code == 404 || response.code == 503) {
                        send(PrivacyLiveAnswerEvent.Unavailable)
                        close()
                        return@use
                    }
                    if (!response.isSuccessful) throw GatewayException.ServerError(response.code, null)
                    val source = response.body?.source()
                        ?: throw GatewayException.InvalidResponse("live answer SSE has no body")
                    val parser = SSEFrameParser()
                    while (isActive && !source.exhausted()) {
                        val frame = parser.consume(source.readByte().toInt() and 0xff) ?: continue
                        val event = privacyLiveAnswerEventOf(frame) ?: continue
                        send(event)
                        if (event is PrivacyLiveAnswerEvent.Done) break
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
