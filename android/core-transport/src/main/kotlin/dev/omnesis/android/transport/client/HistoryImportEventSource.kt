// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.HistoryImportSnapshot
import dev.omnesis.android.transport.dto.HistoryImportUpdate
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.sse.SSEFrame
import dev.omnesis.android.transport.sse.SSEFrameParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.util.concurrent.TimeUnit

/** One event of a history import's feed. */
sealed interface HistoryImportEvent {
    data class Progress(
        val phase: String? = null,
        val processed: Int? = null,
        val total: Int? = null,
        val detail: String? = null,
    ) : HistoryImportEvent

    /** The import ended; [error] says why when it did not succeed. */
    data class Finished(val ok: Boolean, val imported: Int, val merged: Int, val skipped: Int, val error: String?) :
        HistoryImportEvent
}

/** The event a frame carries, or null for a heartbeat or a frame this build cannot read. */
internal fun historyImportEventOf(frame: SSEFrame): HistoryImportEvent? = runCatching {
    when (frame.event) {
        "snapshot" -> OmnesisJson.decodeFromString(HistoryImportSnapshot.serializer(), frame.data).run {
            if (state == "completed" || state == "error") {
                HistoryImportEvent.Finished(state == "completed", imported, merged, skipped, errorMessage)
            } else {
                HistoryImportEvent.Progress(phase, processed, total, detail)
            }
        }
        "import" -> OmnesisJson.decodeFromString(HistoryImportUpdate.serializer(), frame.data).run {
            when (type) {
                "progress" -> HistoryImportEvent.Progress(phase, processed, total, detail)
                "complete" -> HistoryImportEvent.Finished(ok, imported, merged, skipped, error)
                else -> null
            }
        }
        else -> null
    }
}.getOrNull()

/**
 * `GET /admin/sources/:id/import-history/events` — an import followed as it happens, on the
 * pairing's pinned streaming client. The feed sends nothing while a step takes its time and a
 * phone loses connections, so a quiet or broken one is opened again: each opening starts with the
 * import as it stands. The flow ends after [HistoryImportEvent.Finished] and fails with
 * [GatewayException.NotFound] once the gateway no longer knows the import.
 */
class HistoryImportEventSource(
    client: OkHttpClient,
    private val gatewayUrl: String,
    private val token: String,
    quietMs: Long = 45_000,
    private val retryDelayMs: Long = 2_000,
) {
    private val client = client.newBuilder().readTimeout(quietMs, TimeUnit.MILLISECONDS).build()

    fun follow(sourceId: String, flowId: String): Flow<HistoryImportEvent> = flow {
        var failures = 0
        while (true) {
            var finished = false
            try {
                connect(sourceId, flowId).collect { event ->
                    failures = 0
                    finished = event is HistoryImportEvent.Finished
                    emit(event)
                }
            } catch (error: IOException) {
                failures += 1
                if (failures > MAX_FAILURES) throw error
            }
            if (finished) return@flow
            delay(retryDelayMs)
        }
    }

    private fun connect(sourceId: String, flowId: String): Flow<HistoryImportEvent> = callbackFlow {
        val url = gatewayUrl.toHttpUrl().newBuilder()
            .addPathSegments("admin/sources")
            .addPathSegment(sourceId)
            .addPathSegments("import-history/events")
            .addQueryParameter("flowId", flowId)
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
                        ?: throw GatewayException.InvalidResponse("import SSE has no body")
                    val parser = SSEFrameParser()
                    while (isActive && !source.exhausted()) {
                        val frame = parser.consume(source.readByte().toInt() and 0xff) ?: continue
                        val event = historyImportEventOf(frame) ?: continue
                        send(event)
                        if (event is HistoryImportEvent.Finished) break
                    }
                    close()
                }
            } catch (error: Throwable) {
                close(error)
            }
        }
        awaitClose { call.cancel(); reader.cancel() }
    }

    private companion object {
        const val MAX_FAILURES = 5
    }
}
