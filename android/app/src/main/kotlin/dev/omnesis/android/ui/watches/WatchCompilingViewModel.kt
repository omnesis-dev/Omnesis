// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.WatchCompileEvent
import dev.omnesis.android.transport.dto.WatchAgentRequestDto
import dev.omnesis.android.transport.dto.WatchCompileDocumentDto
import dev.omnesis.android.transport.dto.WatchCompileDoneDto
import dev.omnesis.android.transport.dto.WatchCompileEntryDto
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** How the page follows the compiler's transcript. */
enum class CompileTranscriptMode {
    /** Asking whether there is a transcript to follow. */
    CONNECTING,

    /** On the gateway's live feed. */
    LIVE,

    /** Re-reading the transcript, because the feed could not be opened or was dropped. */
    POLLING,

    /** The gateway holds no transcript for this request, or does not serve one. */
    UNAVAILABLE,
}

data class WatchCompilingUiState(
    /** The request as the Watches list named it; null once it has left that list. */
    val request: WatchAgentRequestDto? = null,
    val entries: List<WatchCompileEntryDto> = emptyList(),
    val truncated: Boolean = false,
    val mode: CompileTranscriptMode = CompileTranscriptMode.CONNECTING,
    /** How the compile ended, once the feed or the transcript said so. */
    val done: WatchCompileDoneDto? = null,
    /** It ended without a watch this page can open: refused, failed, or gone. */
    val ended: Boolean = false,
    /** Where the page goes now that the compile settled; the screen navigates once. */
    val settled: CompileSettlement? = null,
    /**
     * While the compile waits for a free slot: how many wait ahead of it. Whichever of the request
     * row, the transcript and the feed spoke last; null once it runs or on a gateway that queues
     * nothing.
     */
    val queuedAhead: Int? = null,
    /** The `backend/model` running the compile, once the gateway names it. */
    val model: String? = null,
) {
    /** The request ended without a watch: the page says why instead of showing a transcript. */
    val notCompiled: Boolean get() = request?.notCompiled == true

    /** The queue position to show: only while nothing has been written and nothing has ended. */
    val queuePosition: Int? get() = queuedAhead?.takeIf { entries.isEmpty() && done == null && !ended }

    /** What the request is called: its label or condition, else what the transcript says was asked. */
    val title: String
        get() = request?.title?.takeIf { it.isNotBlank() }
            ?: entries.firstOrNull { it.kind == "request" }?.text?.lineSequence()?.firstOrNull().orEmpty()

    val refused: Boolean get() = ended || (done != null && done.outcome != "compiled")
}

/**
 * A connected app's watch request while it compiles: who asked, what was asked, and the compiler at
 * work as it happens. When the compile ends the page hands over to what it became — the watch, or
 * the request waiting for the owner — so the reader never has to come back to the list for it.
 *
 * The transcript is the gateway's live feed where it serves one (`watchCompileTranscript` on
 * `/status`). A gateway without it, or one that no longer holds the transcript, still opens this
 * page: it shows the request and re-reads where the request stands until it settles.
 */
@HiltViewModel
class WatchCompilingViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val session: SessionManager,
    private val watchSignals: WatchSignalBus,
    private val dismissedRequests: DismissedWatchRequests,
) : ViewModel() {
    /** The id the watch will keep, or — from an older gateway — the request's own id. */
    private val watchId: String = checkNotNull(savedStateHandle["watchId"])
    private val _state = MutableStateFlow(WatchCompilingUiState())
    val state = _state.asStateFlow()

    /** Put away a request that ended without a watch, so the Watches list stops showing it. */
    fun dismissRequest() {
        _state.value.request?.let { dismissedRequests.add(it.id) }
    }

    /**
     * Follow the compile while the page is in front. Cancelled when it is not, and started again
     * when it returns, so a phone in a pocket holds no feed open.
     */
    suspend fun follow() = coroutineScope {
        if (_state.value.settled != null) return@coroutineScope
        launch { watchSignals.changed.collect { checkSettlement() } }
        val gateway = session.requireSession()
        optional { gateway.watches.agentRequests() }
            ?.firstOrNull { it.watchId == watchId || it.id == watchId }
            ?.let { request -> _state.value = _state.value.copy(request = request, queuedAhead = request.queuedAhead) }
        if (_state.value.notCompiled) {
            // A request that ended without a watch has no transcript to follow; its reasons are all.
            _state.value = _state.value.copy(ended = true, mode = CompileTranscriptMode.UNAVAILABLE)
            return@coroutineScope
        }
        if (session.watchCompileTranscript.value != false) {
            val document = optional { gateway.watches.compile(watchId) }
            if (document != null) {
                take(document)
                if (document.done == null) followFeed()
                if (_state.value.done != null) checkSettlement()
            }
        }
        if (_state.value.done == null && _state.value.mode != CompileTranscriptMode.POLLING) {
            _state.value = _state.value.copy(mode = CompileTranscriptMode.UNAVAILABLE)
        }
        // Without a transcript nothing announces the end, and a feed that ended while the watch
        // still read as compiling has not reached it either: read where the request stands until
        // it settles.
        while (_state.value.settled == null && !_state.value.ended) {
            checkSettlement()
            if (_state.value.settled != null || _state.value.ended) break
            delay(POLL_MS)
        }
    }

    /** The live feed, falling back to re-reading the transcript when it cannot be held open. */
    private suspend fun followFeed() {
        val gateway = session.requireSession()
        try {
            gateway.watchCompileEvents.follow(watchId).collect { event ->
                when (event) {
                    is WatchCompileEvent.Snapshot -> take(event.document, CompileTranscriptMode.LIVE)
                    is WatchCompileEvent.Entry -> _state.value = _state.value.let { current ->
                        val entries = upsertCompileEntry(current.entries, event.entry)
                        // An entry that grew the transcript yet left it no longer dropped one.
                        val dropped = entries.size == current.entries.size &&
                            current.entries.none { it.seq == event.entry.seq }
                        current.copy(
                            entries = entries,
                            truncated = current.truncated || dropped,
                            mode = CompileTranscriptMode.LIVE,
                        )
                    }
                    is WatchCompileEvent.Queue -> {
                        _state.value = _state.value.copy(queuedAhead = event.queuedAhead)
                        // The compile started: the transcript now names the model running it.
                        if (event.queuedAhead == null) {
                            optional { gateway.watches.compile(watchId) }
                                ?.let { take(it, CompileTranscriptMode.LIVE) }
                        }
                    }
                    is WatchCompileEvent.Done -> _state.value = _state.value.copy(done = event.done)
                }
            }
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Throwable) {
            // A feed the gateway refused (no room) or dropped: the transcript is re-read instead.
            while (_state.value.done == null) {
                val document = optional { gateway.watches.compile(watchId) } ?: break
                take(document, CompileTranscriptMode.POLLING)
                if (document.done != null) break
                delay(POLL_MS)
            }
        }
    }

    private fun take(document: WatchCompileDocumentDto, mode: CompileTranscriptMode? = null) {
        _state.value = _state.value.copy(
            entries = document.entries.sortedBy { it.seq },
            truncated = document.truncated,
            done = document.done ?: _state.value.done,
            queuedAhead = document.queuedAhead,
            model = document.model ?: _state.value.model,
            mode = mode ?: if (document.done != null) CompileTranscriptMode.POLLING else CompileTranscriptMode.CONNECTING,
        )
    }

    /** Read the lists once and move the page on if the request settled. */
    private suspend fun checkSettlement() {
        if (_state.value.settled != null) return
        val gateway = session.session ?: return
        val watches = optional { gateway.watches.list() } ?: return
        val approvals = optional {
            gateway.admin.privacySubscriptionApprovals(status = "pending", limit = 50).approvals
        }.orEmpty()
        val requests = optional { gateway.watches.agentRequests() }.orEmpty()
        when (val settlement = compileSettlement(watchId, watches, approvals, requests)) {
            CompileSettlement.Compiling -> requests
                .firstOrNull { it.watchId == watchId || it.id == watchId }
                ?.let { _state.value = _state.value.copy(request = it, queuedAhead = it.queuedAhead) }
            CompileSettlement.Ended -> _state.value = _state.value.copy(ended = true)
            is CompileSettlement.Approval, is CompileSettlement.Watch ->
                _state.value = _state.value.copy(settled = settlement)
        }
    }

    private companion object {
        /** How often the page re-reads a compile it cannot follow live. */
        const val POLL_MS = 3_000L
    }
}

/** A read the page can live without, keeping cancellation fatal. */
private suspend fun <T> optional(read: suspend () -> T): T? = try {
    read()
} catch (cancellation: CancellationException) {
    throw cancellation
} catch (_: Throwable) {
    null
}
