// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.WatchesClient
import dev.omnesis.android.transport.dto.PrivacyWatchInstructions
import dev.omnesis.android.transport.dto.SubscriptionFiringDetail
import dev.omnesis.android.transport.dto.WatchAgentActivity
import dev.omnesis.android.transport.dto.WatchCompileEntryDto
import dev.omnesis.android.transport.dto.WatchCompileRecord
import dev.omnesis.android.ui.common.Loadable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class WatchHistoryUi(
    /** Null on a watch no connected app keeps; the approved record still names what was asked. */
    val instructions: PrivacyWatchInstructions? = null,
    val activity: Loadable<List<WatchAgentActivity>> = Loadable.Loading,
)

data class WatchCompileUi(
    val record: Loadable<WatchCompileRecord> = Loadable.Loading,
    /** The attempt whose transcript is shown, by its file. */
    val attempt: String? = null,
    val entries: Loadable<List<WatchCompileEntryDto>> = Loadable.Loading,
)

/** One firing's full record, for the ledger line [rowId]. */
data class WatchFiringUi(
    val rowId: String? = null,
    /** Null while it is read, and for a firing whose record is gone. */
    val detail: SubscriptionFiringDetail? = null,
    val loading: Boolean = false,
    val error: Throwable? = null,
)

/** Reads the records a watch's page opens: its history, how it was compiled, one firing in full. */
@HiltViewModel
class WatchRecordsViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val session: SessionManager,
    val catalog: SourceCatalog,
) : ViewModel() {
    init {
        // The icons of what the firings were about, which stand beside them only where documents show
        // their pictures. Without the catalog they fall back to a plain one.
        viewModelScope.launch {
            session.lab.first { it.imageUnderstanding }
            session.session?.admin?.let { catalog.ensureLoaded(it) }
        }
    }

    private val watchId: String = checkNotNull(savedStateHandle["watchId"])
    private val _history = MutableStateFlow(WatchHistoryUi())
    val history = _history.asStateFlow()
    private val _compile = MutableStateFlow(WatchCompileUi())
    val compile = _compile.asStateFlow()
    private val _firing = MutableStateFlow(WatchFiringUi())
    val firing = _firing.asStateFlow()
    private var transcriptRead: Job? = null
    private var firingRead: Job? = null

    fun loadHistory() {
        viewModelScope.launch {
            // Absent (404) on the owner's own watch.
            read { it.instructions(watchId).current }.onSuccess { current -> _history.update { it.copy(instructions = current) } }
            val activity = read { it.agentActivity(limit = ACTIVITY_LIMIT, watchId = watchId).items }.fold(
                onSuccess = { Loadable.Content(it) },
                onFailure = { if (it is GatewayException.NotFound) Loadable.Content(emptyList()) else Loadable.Error(it) },
            )
            _history.update { it.copy(activity = activity) }
        }
    }

    fun loadCompile(runId: String) {
        _compile.update { if (it.record is Loadable.Content) it else it.copy(record = Loadable.Loading) }
        viewModelScope.launch {
            read { it.compileRecord(runId) }
                .onSuccess { record ->
                    _compile.update { it.copy(record = Loadable.Content(record)) }
                    // The last attempt is the one that decided it.
                    val attempt = _compile.value.attempt ?: record.attempts.lastOrNull()?.fileName
                    if (attempt != null) openAttempt(runId, attempt)
                }
                .onFailure { error -> _compile.update { it.copy(record = Loadable.Error(error)) } }
        }
    }

    fun openAttempt(runId: String, fileName: String) {
        transcriptRead?.cancel()
        _compile.update { it.copy(attempt = fileName, entries = Loadable.Loading) }
        transcriptRead = viewModelScope.launch {
            val entries = read { it.compileTranscript(runId, fileName) }
                .fold(onSuccess = { Loadable.Content(it) }, onFailure = { Loadable.Error(it) })
            _compile.update { it.copy(entries = entries) }
        }
    }

    /** Reads one firing in full; [subscriptionId] or [firingId] is null for one nothing was sent for. */
    fun loadFiring(rowId: String, subscriptionId: String?, firingId: String?) {
        firingRead?.cancel()
        val known = _firing.value.takeIf { it.rowId == rowId }?.detail
        val readable = subscriptionId != null && firingId != null
        _firing.value = WatchFiringUi(rowId, detail = known, loading = readable && known == null)
        if (subscriptionId == null || firingId == null) return
        firingRead = viewModelScope.launch {
            val result = read { it.firing(subscriptionId, firingId) }
            _firing.value = WatchFiringUi(
                rowId = rowId,
                detail = result.getOrNull() ?: known,
                // A record that is gone leaves the ledger's own half, which still stands.
                error = result.exceptionOrNull()?.takeUnless { it is GatewayException.NotFound },
            )
        }
    }

    private suspend fun <T> read(block: suspend (WatchesClient) -> T): Result<T> = try {
        Result.success(block(session.requireSession().watches))
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        Result.failure(error)
    }

    private companion object {
        /** An older gateway ignores the watch it is asked for, so a full page is read and narrowed. */
        const val ACTIVITY_LIMIT = 200
    }
}
