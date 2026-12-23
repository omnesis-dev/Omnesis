// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.dto.PrivacyWatchTaskDestination
import dev.omnesis.android.ui.privacy.WatchTaskActionsUi
import dev.omnesis.android.ui.privacy.WatchTaskAnswer
import dev.omnesis.android.ui.privacy.WatchTaskChoice
import dev.omnesis.android.ui.privacy.choiceFor
import dev.omnesis.android.ui.privacy.watchTaskFailure
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.PrivacySubscriptionFiring
import dev.omnesis.android.transport.dto.WatchAgentRequestDto
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchFiringDto
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.ui.privacy.PrivacySubscriptionResolutionBus
import dev.omnesis.android.ui.privacy.PrivacySubscriptionRevokeOutcome
import dev.omnesis.android.ui.privacy.revokeSubscriptionAndReconcile
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.dto.WatchRestampReport
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

data class WatchesUiState(
    val loading: Boolean = true,
    val watches: List<WatchRecordDto> = emptyList(),
    /** Watch requests waiting for the owner; empty where the gateway does not list them. */
    val pendingApprovals: List<PrivacySubscriptionApprovalSummary> = emptyList(),
    /** Connected apps' requests not yet a watch; empty where the gateway does not list them. */
    val requests: List<WatchAgentRequestDto> = emptyList(),
    val error: Throwable? = null,
    /** The ended requests the owner put away on this phone. */
    val dismissedRequests: Set<String> = emptySet(),
    val restamp: WatchesRestampUi = WatchesRestampUi(),
    /** No model is assigned to turn requests into watches. */
    val compilerMissing: Boolean = false,
) {
    internal val sections: WatchListSections
        get() = watchListSections(watches, pendingApprovals, requests, dismissedRequests)
}

/** How re-stamping every stopped watch is going, or how it went. */
data class WatchesRestampUi(
    val running: Boolean = false,
    val report: WatchRestampReport? = null,
    val error: Throwable? = null,
)

@HiltViewModel
class WatchesViewModel @Inject constructor(
    private val session: SessionManager,
    watchSignals: WatchSignalBus,
    subscriptionResolutions: PrivacySubscriptionResolutionBus,
    private val dismissedRequests: DismissedWatchRequests,
) : ViewModel() {
    private val _state = MutableStateFlow(WatchesUiState(dismissedRequests = dismissedRequests.ids()))
    val state = _state.asStateFlow()
    private var generation = 0L

    init {
        reload()
        // A request arriving or decided anywhere, or a compile ending, moves the list at once.
        viewModelScope.launch { watchSignals.changed.collect { refresh() } }
        viewModelScope.launch { subscriptionResolutions.changed.collect { refresh() } }
        viewModelScope.launch {
            session.watchCompilerMissing.collect { missing -> _state.value = _state.value.copy(compilerMissing = missing) }
        }
    }

    /** Put away a request that ended without a watch. */
    fun dismissRequest(id: String) {
        _state.value = _state.value.copy(dismissedRequests = dismissedRequests.add(id))
    }

    /** Accept what changed under every watch Omnesis stopped, and resume them. */
    fun restampAll() {
        if (_state.value.restamp.running) return
        _state.value = _state.value.copy(restamp = WatchesRestampUi(running = true))
        viewModelScope.launch {
            val restamp = try {
                WatchesRestampUi(report = session.requireSession().watches.restampAll())
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                WatchesRestampUi(error = error)
            }
            _state.value = _state.value.copy(restamp = restamp)
            refresh()
        }
    }

    /**
     * While the list is on screen, reads it again every few seconds as long as a request is
     * compiling, so its row turns into the watch or its approval without waiting for a signal.
     */
    suspend fun pollWhileCompiling() {
        while (true) {
            delay(COMPILING_POLL_MS)
            if (_state.value.sections.compiling.isNotEmpty()) refresh()
        }
    }

    /** Read again with the spinner: the first read, and a retry after a failure. */
    fun reload() = read(showSpinner = true)

    /** Read again behind what is on screen, which stays until the answer replaces it. */
    fun refresh() = read(showSpinner = _state.value.loading || _state.value.error != null)

    private fun read(showSpinner: Boolean) {
        val read = ++generation
        if (showSpinner) _state.value = _state.value.copy(loading = true, error = null)
        viewModelScope.launch {
            try {
                val gateway = session.requireSession()
                val watches = gateway.watches.list()
                // Both are additions a gateway may lack (404) or fail to read; the watches still
                // show, and a watch whose request waits still says so from its own record.
                val approvals = optional {
                    gateway.admin.privacySubscriptionApprovals(status = "pending", limit = 50).approvals
                }
                val requests = optional { gateway.watches.agentRequests() }
                if (read != generation) return@launch
                _state.value = _state.value.copy(
                    loading = false,
                    error = null,
                    watches = watches,
                    pendingApprovals = approvals.orEmpty(),
                    requests = requests.orEmpty(),
                )
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                if (read != generation) return@launch
                // A failed background refresh keeps the list the owner is reading.
                if (_state.value.loading || _state.value.error != null) {
                    _state.value = _state.value.copy(loading = false, watches = emptyList(), error = error)
                }
            }
        }
    }
}

data class WatchDetailUiState(
    val loading: Boolean = true,
    val watch: WatchRecordDto? = null,
    val firings: List<WatchFiringDto> = emptyList(),
    val error: Throwable? = null,
    /** The watch as its own page reads it. Null on a gateway that could not answer it. */
    val page: WatchPage? = null,
    /** Journal sequence named by a notification deep link, when it belongs to this watch. */
    val targetFiringSeq: Int? = null,
    /** What this watch may tell an integration. Null when it tells nobody anything. */
    val disclosure: WatchDisclosureDto? = null,
    /**
     * The egress ledger's own record of this watch's firings — what actually left. Read
     * separately from the runtime's and folded in beside it, because the two disagreeing is
     * itself worth seeing.
     */
    val sentFirings: List<PrivacySubscriptionFiring> = emptyList(),
    /**
     * The egress ledger could not be read. Said out loud rather than folded into an empty list:
     * on a screen that accounts for what left the machine, "we could not check" and "nothing
     * left" must not look the same.
     */
    val egressUnavailable: Boolean = false,
    val revoking: Boolean = false,
    val actionError: Throwable? = null,
    /** The watch request that waits for the owner before this watch runs, when one does. */
    val pendingApprovalId: String? = null,
    val task: PrivacyWatchTaskDestination? = null,
    val taskChoice: WatchTaskChoice = WatchTaskChoice(),
    val taskActions: WatchTaskActionsUi = WatchTaskActionsUi(),
)

/**
 * Orders the detail's reads so a slower one cannot land on top of a newer one.
 *
 * The screen can have two reloads in flight at once — a revoke finishes and reloads while the
 * reader has already pulled to retry — and each read is several sequential requests long, so
 * "whichever finishes last wins" is not the same as "the newest wins". A revoke also
 * invalidates whatever is already in flight, because its result is what the screen must show.
 */
/**
 * Runs a read whose failure the screen can live without, keeping cancellation fatal.
 *
 * `runCatching` would swallow a `CancellationException` too, letting a coroutine that has been
 * told to stop carry on and publish a state.
 */
private suspend fun <T> optional(read: suspend () -> T): T? = try {
    read()
} catch (cancellation: CancellationException) {
    throw cancellation
} catch (_: Throwable) {
    null
}

internal class WatchDetailRequestGate {
    private var load = 0L

    fun beginLoad(): Long = ++load
    fun invalidate(): Long = ++load
    fun ownsLoad(generation: Long): Boolean = generation == load
}

@HiltViewModel
class WatchDetailViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val session: SessionManager,
    watchSignals: WatchSignalBus,
    private val subscriptionResolutions: PrivacySubscriptionResolutionBus,
    private val stepUpBrowser: StepUpBrowser,
) : ViewModel() {
    private var loadedSession: SessionManager.GatewaySession? = null
    private val watchId: String = checkNotNull(savedStateHandle["watchId"])
    private val targetFiringSeq = watchFiringSequence(
        watchId = watchId,
        firingKey = savedStateHandle["firingKey"],
    )
    private val _state = MutableStateFlow(WatchDetailUiState())
    val state = _state.asStateFlow()
    private val gate = WatchDetailRequestGate()

    init {
        reload()
        // The request being decided, or the watch changing, re-reads behind what is on screen.
        viewModelScope.launch { watchSignals.changed.collect { refresh() } }
        viewModelScope.launch { subscriptionResolutions.changed.collect { refresh() } }
        viewModelScope.launch {
            session.watchTaskConfirm.collect { available ->
                if (available && _state.value.watch?.awaitingTaskConfirmation == true && _state.value.task == null) refresh()
            }
        }
    }

    fun chooseConnection(id: String?) {
        val ui = _state.value
        if (ui.taskActions.answering == null) _state.value = ui.copy(taskChoice = ui.taskChoice.select(id))
    }

    fun answerTask(answer: WatchTaskAnswer) {
        val ui = _state.value
        val task = ui.task ?: return
        if (ui.revoking || ui.loading || ui.taskActions.answering != null) return
        val gateway = session.session ?: return
        if (gateway !== loadedSession || !session.watchTaskConfirm.value) return reload()
        gate.invalidate()
        _state.value = ui.copy(taskActions = ui.taskActions.copy(answering = answer, failure = null))
        viewModelScope.launch {
            try {
                when (answer) {
                    WatchTaskAnswer.CONFIRM -> gateway.watches.confirmTask(watchId, stepUpBrowser::confirm, ui.taskChoice.selectedId)
                    WatchTaskAnswer.REMOVE -> gateway.watches.removeTask(watchId, task.hookId)
                }
                if (session.session !== gateway) return@launch
                _state.value = _state.value.copy(
                    task = null,
                    watch = ui.watch?.copy(awaitingTaskConfirmation = false),
                    taskActions = WatchTaskActionsUi(),
                )
                subscriptionResolutions.notifyChanged()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                if (session.session !== gateway) return@launch
                _state.value = _state.value.copy(taskActions = ui.taskActions.copy(failure = watchTaskFailure(error)))
                // A lost response may have followed a committed decision.
                refresh()
            }
        }
    }

    fun reload() = read(showSpinner = true)

    private fun refresh() {
        if (_state.value.revoking) return
        read(showSpinner = _state.value.watch == null)
    }

    private fun read(showSpinner: Boolean) {
        if (_state.value.taskActions.answering != null) return
        val generation = gate.beginLoad()
        viewModelScope.launch {
            if (showSpinner) _state.value = _state.value.copy(loading = true, error = null)
            try {
                val gateway = session.requireSession()
                val client = gateway.watches
                // The list read is what names the watch: the firings route
                // carries the name but not the status, the note, or how many
                // times it has fired in total.
                val watch = client.list().firstOrNull { it.id == watchId }
                val firings = client.firings(watchId).firings
                // The page carries what the row does not: the full record, where firings go, why
                // it stopped, its definition. A gateway that cannot answer it leaves the row's own
                // summary, which still says whether the watch tells anybody anything.
                val page = optional { client.page(watchId) }
                val disclosure = page?.disclosure ?: watch?.disclosure
                val subscriptionId = disclosure?.subscriptionId?.takeIf { it.isNotBlank() }
                val sent = subscriptionId?.let { id ->
                    optional { gateway.admin.privacySubscriptionFirings(id).firings }
                        // The ledger is read per subscription, and a subscription belongs to one
                        // watch — but the rows carry the watch they came from, so a gateway that
                        // ever widened that read cannot leak another watch's disclosures here.
                        ?.filter { it.watchId == null || it.watchId == watchId }
                }
                // Only a watch whose request still waits has one to open; the request is found
                // by the subscription it was asked under.
                val pendingApprovalId = if (watch != null && (watchAwaitsApproval(watch) ||
                        disclosure?.status == WATCH_PENDING_APPROVAL)
                ) {
                    optional {
                        gateway.admin.privacySubscriptionApprovals(status = "pending", limit = 50).approvals
                    }?.let { approvals -> pendingApprovalIdFor(watch.copy(disclosure = disclosure ?: watch.disclosure), approvals) }
                } else {
                    null
                }
                val hook = if (watch?.awaitingTaskConfirmation == true && !watchAwaitsApproval(watch) &&
                    disclosure?.status != WATCH_PENDING_APPROVAL && session.watchTaskConfirm.value
                ) optional { client.hook(watchId) } else null
                val task = hook?.pendingTask(watchId)
                if (!gate.ownsLoad(generation) || gateway !== session.session) return@launch
                val previous = _state.value
                val sameTask = task != null && previous.task == task && gateway === loadedSession
                loadedSession = gateway
                _state.value = WatchDetailUiState(
                    loading = false,
                    pendingApprovalId = pendingApprovalId,
                    task = task,
                    taskChoice = task?.let { hook.choiceFor(it).select(previous.taskChoice.selectedId.takeIf { sameTask }) }
                        ?: WatchTaskChoice(),
                    taskActions = if (sameTask) previous.taskActions else WatchTaskActionsUi(
                        portalUrl = watchPortalUrl(gateway.pairing.url, watchId),
                    ),
                    page = page,
                    watch = watch,
                    firings = firings,
                    disclosure = disclosure,
                    sentFirings = sent.orEmpty(),
                    egressUnavailable = subscriptionId != null && sent == null,
                    targetFiringSeq = targetFiringSeq?.takeIf { seq ->
                        firings.any { it.seq == seq }
                    },
                )
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                if (!gate.ownsLoad(generation)) return@launch
                // A failed background refresh keeps the page the owner is reading.
                if (!showSpinner && _state.value.watch != null) {
                    _state.value = _state.value.copy(loading = false)
                    return@launch
                }
                _state.value = WatchDetailUiState(loading = false, error = error)
            }
        }
    }

    /**
     * Withdraw the integration's access, then re-read.
     *
     * The watch itself stays and simply stops waking anybody. Re-reading rather than patching
     * the state locally keeps the screen showing what the gateway actually recorded, including
     * the egress ledger, which is deliberately not emptied: a ledger with the record removed
     * would describe disclosures nothing accounts for.
     */
    fun revoke() {
        val subscriptionId = _state.value.disclosure?.subscriptionId?.takeIf { it.isNotBlank() } ?: return
        if (_state.value.revoking || _state.value.taskActions.answering != null) return
        val generation = gate.invalidate()
        viewModelScope.launch {
            _state.value = _state.value.copy(revoking = true, actionError = null)
            // Reconciling rather than trusting the call's own result: a revoke that fails
            // because the subscription was already revoked elsewhere has done what was asked,
            // and reporting it as an error would leave the operator pressing a button that can
            // never succeed.
            val outcome = revokeSubscriptionAndReconcile(
                revoke = { session.requireSession().admin.revokePrivacySubscription(subscriptionId) },
                reload = { session.requireSession().admin.privacySubscription(subscriptionId) },
            )
            if (!gate.ownsLoad(generation)) return@launch
            when (outcome) {
                is PrivacySubscriptionRevokeOutcome.Accepted,
                is PrivacySubscriptionRevokeOutcome.Reconciled,
                -> {
                    _state.value = _state.value.copy(revoking = false, actionError = null)
                    reload()
                }
                is PrivacySubscriptionRevokeOutcome.Failed ->
                    _state.value = _state.value.copy(revoking = false, actionError = outcome.error)
            }
        }
    }
}

/** The runtime's opaque firing key is `${watchId}:${journalSequence}`. */
internal fun watchFiringSequence(watchId: String, firingKey: String?): Int? {
    if (firingKey == null || !firingKey.startsWith("$watchId:")) return null
    return firingKey.removePrefix("$watchId:").toIntOrNull()?.takeIf { it >= 0 }
}
