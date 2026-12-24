// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.HistoryImportEvent
import dev.omnesis.android.transport.client.cancelHistoryImport
import dev.omnesis.android.transport.client.startHistoryImport
import dev.omnesis.android.transport.dto.HistoryImportStarted
import dev.omnesis.android.ui.common.gatewayActionError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/** Where a source's one-time history import stands. */
sealed interface HistoryImportPhase {
    data object Form : HistoryImportPhase

    data class Running(val progress: HistoryImportEvent.Progress? = null, val cancelling: Boolean = false) : HistoryImportPhase

    data class Done(val imported: Int, val merged: Int, val skipped: Int) : HistoryImportPhase

    data class Failed(val reason: Reason) : HistoryImportPhase

    sealed interface Reason {
        data object Cancelled : Reason

        /** The gateway no longer knows the import, so what it did is not known either. */
        data object Unknown : Reason

        /** What the gateway or the computer said; null when it said nothing. */
        data class Said(val message: String?) : Reason
    }
}

/** What an import needs from the paired gateway. */
interface HistoryImportGateway {
    suspend fun start(sourceId: String, values: Map<String, String>): HistoryImportStarted
    fun follow(sourceId: String, flowId: String): Flow<HistoryImportEvent>
    suspend fun cancel(sourceId: String, flowId: String)
}

class SessionHistoryImportGateway @Inject constructor(private val session: SessionManager) : HistoryImportGateway {
    override suspend fun start(sourceId: String, values: Map<String, String>) =
        session.requireSession().admin.startHistoryImport(sourceId, values)

    override fun follow(sourceId: String, flowId: String) = session.requireSession().historyImportEvents.follow(sourceId, flowId)

    override suspend fun cancel(sourceId: String, flowId: String) =
        session.requireSession().admin.cancelHistoryImport(sourceId, flowId)
}

/**
 * Starts a source's history import and follows it. The import runs on the computer that hosts the
 * source, so closing the sheet or losing the connection does not stop it: the started import is
 * remembered with the screen and followed again when the screen comes back.
 */
@HiltViewModel
class HistoryImportViewModel internal constructor(
    private val gateway: HistoryImportGateway,
    private val saved: SavedStateHandle,
) : ViewModel() {
    @Inject constructor(gateway: SessionHistoryImportGateway, saved: SavedStateHandle) : this(gateway as HistoryImportGateway, saved)

    private val sourceId: String = checkNotNull(saved["id"]) { "missing source id" }
    private val _phase = MutableStateFlow<HistoryImportPhase>(HistoryImportPhase.Form)
    val phase = _phase.asStateFlow()
    private var following: Job? = null

    init {
        saved.get<String>(FLOW)?.let { flowId ->
            _phase.value = HistoryImportPhase.Running()
            follow(flowId)
        }
    }

    fun start(values: Map<String, String>) {
        if (_phase.value is HistoryImportPhase.Running) return
        _phase.value = HistoryImportPhase.Running()
        viewModelScope.launch {
            runCatching { gateway.start(sourceId, values) }.fold(
                onSuccess = {
                    saved[FLOW] = it.flowId
                    follow(it.flowId)
                },
                onFailure = { finish(HistoryImportPhase.Failed(said(it))) },
            )
        }
    }

    /** Ask the computer to stop. What it already imported stays. */
    fun cancel() {
        val flowId = saved.get<String>(FLOW) ?: return
        val running = _phase.value as? HistoryImportPhase.Running ?: return
        if (running.cancelling) return
        _phase.value = running.copy(cancelling = true)
        viewModelScope.launch {
            runCatching { gateway.cancel(sourceId, flowId) }.fold(
                onSuccess = {
                    following?.cancel()
                    finish(HistoryImportPhase.Failed(HistoryImportPhase.Reason.Cancelled))
                },
                // Still running as far as anyone knows, so the button comes back.
                onFailure = { _phase.value = (_phase.value as? HistoryImportPhase.Running)?.copy(cancelling = false) ?: _phase.value },
            )
        }
    }

    /** Back to the form, once an import ended. */
    fun reset() {
        if (_phase.value !is HistoryImportPhase.Running) _phase.value = HistoryImportPhase.Form
    }

    private fun follow(flowId: String) {
        following = viewModelScope.launch {
            try {
                gateway.follow(sourceId, flowId).collect { event ->
                    when (event) {
                        is HistoryImportEvent.Progress -> {
                            val cancelling = (_phase.value as? HistoryImportPhase.Running)?.cancelling ?: false
                            _phase.value = HistoryImportPhase.Running(event, cancelling)
                        }
                        is HistoryImportEvent.Finished -> finish(
                            if (event.ok) {
                                HistoryImportPhase.Done(event.imported, event.merged, event.skipped)
                            } else {
                                HistoryImportPhase.Failed(HistoryImportPhase.Reason.Said(event.error))
                            },
                        )
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: GatewayException.NotFound) {
                finish(HistoryImportPhase.Failed(HistoryImportPhase.Reason.Unknown))
            } catch (error: Exception) {
                finish(HistoryImportPhase.Failed(said(error)))
            }
        }
    }

    private fun finish(phase: HistoryImportPhase) {
        saved.remove<String>(FLOW)
        _phase.value = phase
    }

    private fun said(error: Throwable) = HistoryImportPhase.Reason.Said(gatewayActionError(error))

    private companion object {
        const val FLOW = "historyImportFlow"
    }
}
