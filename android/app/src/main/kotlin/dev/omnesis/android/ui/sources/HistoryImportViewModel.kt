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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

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
 * A source's history import, started and followed. It runs on the computer that hosts the source, so closing the sheet
 * or leaving the source does not stop it: coming back shows it as it stands.
 */
class HistoryImport internal constructor(
    private val sourceId: String,
    private val gateway: HistoryImportGateway,
    private val scope: CoroutineScope,
) {
    private val _phase = MutableStateFlow<HistoryImportPhase>(HistoryImportPhase.Form)
    val phase = _phase.asStateFlow()
    private val _flowId = MutableStateFlow<String?>(null)

    /** What the gateway calls the import that runs, for following it again after the app was closed. */
    val flowId = _flowId.asStateFlow()
    private var following: Job? = null

    fun start(values: Map<String, String>) {
        if (_phase.value is HistoryImportPhase.Running) return
        _phase.value = HistoryImportPhase.Running()
        scope.launch {
            runCatching { gateway.start(sourceId, values) }.fold(
                onSuccess = { follow(it.flowId) },
                onFailure = { finish(HistoryImportPhase.Failed(said(it))) },
            )
        }
    }

    /** Follows an import started before the app was closed. */
    fun resume(flowId: String) {
        if (_phase.value != HistoryImportPhase.Form) return
        _phase.value = HistoryImportPhase.Running()
        follow(flowId)
    }

    /** Ask the computer to stop. What it already imported stays. */
    fun cancel() {
        val flowId = _flowId.value ?: return
        val running = _phase.value as? HistoryImportPhase.Running ?: return
        if (running.cancelling) return
        _phase.value = running.copy(cancelling = true)
        scope.launch {
            runCatching { gateway.cancel(sourceId, flowId) }.fold(
                onSuccess = {
                    following?.cancel()
                    if (_phase.value is HistoryImportPhase.Running) finish(HistoryImportPhase.Failed(HistoryImportPhase.Reason.Cancelled))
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
        _flowId.value = flowId
        following = scope.launch {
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
        _flowId.value = null
        _phase.value = phase
    }

    private fun said(error: Throwable) = HistoryImportPhase.Reason.Said(gatewayActionError(error))
}

/** The history imports of the paired gateway's sources, kept while the app runs so that leaving a source's page never loses one. */
@Singleton
class HistoryImports internal constructor(
    private val gateway: HistoryImportGateway,
    /** The pairing the imports belong to. */
    private val pairedDevice: () -> String?,
) {
    @Inject constructor(gateway: SessionHistoryImportGateway, session: SessionManager) :
        this(gateway as HistoryImportGateway, { session.session?.pairing?.deviceId })

    private val imports = mutableMapOf<String, HistoryImport>()
    private var owner: String? = null
    private var scope: CoroutineScope? = null

    /** The import of [sourceId]. Those of an earlier pairing are no longer followed. */
    @Synchronized
    fun of(sourceId: String): HistoryImport {
        val device = pairedDevice()
        if (device != owner) {
            scope?.cancel()
            scope = null
            imports.clear()
            owner = device
        }
        val following = scope ?: CoroutineScope(SupervisorJob() + Dispatchers.Main).also { scope = it }
        return imports.getOrPut(sourceId) { HistoryImport(sourceId, gateway, following) }
    }
}

/** The import of the source on screen. */
@HiltViewModel
class HistoryImportViewModel @Inject constructor(imports: HistoryImports, saved: SavedStateHandle) : ViewModel() {
    private val import = imports.of(checkNotNull(saved["id"]) { "missing source id" })
    val phase = import.phase

    init {
        saved.get<String>(FLOW)?.let(import::resume)
        viewModelScope.launch { import.flowId.collect { saved[FLOW] = it } }
    }

    fun start(values: Map<String, String>) = import.start(values)
    fun cancel() = import.cancel()
    fun reset() = import.reset()

    private companion object {
        const val FLOW = "historyImportFlow"
    }
}
