// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material3.Button
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.PrivacyWatchFiringSample
import dev.omnesis.android.ui.document.CompactRowPicture
import dev.omnesis.android.ui.document.DocumentRowPicture
import dev.omnesis.android.ui.document.PicturesFor
import dev.omnesis.android.ui.document.rowPicture
import dev.omnesis.android.ui.document.showsDocumentPictures
import dev.omnesis.android.ui.watches.WatchSignalBus
import androidx.annotation.StringRes
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.SessionManager.GatewaySession
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalDetail
import dev.omnesis.android.transport.http.GatewayStepUpException
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.StepUpRefusal
import dev.omnesis.android.ui.common.stepUpRefusal
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.watches.watchPortalUrl
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class PrivacySubscriptionApprovalUiState(
    val loading: Boolean = true,
    val resolving: Boolean = false,
    val resolved: Boolean = false,
    val detail: PrivacySubscriptionApprovalDetail? = null,
    val error: Throwable? = null,
    /** The gateway's status says it takes this app's answer to a task waiting on an approved watch. */
    val watchTaskConfirm: Boolean = false,
    /** The answer to the request's Claude task on its way to the gateway. */
    val taskAnswering: WatchTaskAnswer? = null,
    /** Why the last answer to the task did not go through. */
    val taskFailure: WatchTaskFailure? = null,
    /** The owner removed the request's Claude task here. */
    val taskRemoved: Boolean = false,
    val taskChoice: WatchTaskChoice = WatchTaskChoice(),
    /** The watch's page in the gateway's portal, for a gateway that confirms the task only there. */
    val watchPortalUrl: String? = null,
) {
    /** The task's own buttons, where the owner answers it apart from the approval. */
    val taskActions: WatchTaskActionsUi?
        get() = if (detail?.taskAwaitsOwnAnswer(watchTaskConfirm) == true) {
            WatchTaskActionsUi(answering = taskAnswering, failure = taskFailure, portalUrl = watchPortalUrl)
        } else {
            null
        }
}

internal sealed interface PrivacySubscriptionResolutionOutcome {
    data object Accepted : PrivacySubscriptionResolutionOutcome

    data class Reconciled(
        val detail: PrivacySubscriptionApprovalDetail,
    ) : PrivacySubscriptionResolutionOutcome

    data class Failed(
        val error: Throwable,
        val latest: PrivacySubscriptionApprovalDetail?,
    ) : PrivacySubscriptionResolutionOutcome
}

/**
 * A lost HTTP response does not prove that the gateway rejected the decision. Re-read the
 * approval before offering another attempt so an already-committed decision is never presented
 * as pending.
 */
internal suspend fun resolveSubscriptionApprovalAndReconcile(
    resolve: suspend () -> Unit,
    reload: suspend () -> PrivacySubscriptionApprovalDetail,
): PrivacySubscriptionResolutionOutcome {
    try {
        resolve()
        return PrivacySubscriptionResolutionOutcome.Accepted
    } catch (error: CancellationException) {
        throw error
    } catch (error: Throwable) {
        val latest = try {
            reload()
        } catch (reloadCancellation: CancellationException) {
            throw reloadCancellation
        } catch (_: Throwable) {
            null
        }
        return if (latest != null && latest.status != "pending") {
            PrivacySubscriptionResolutionOutcome.Reconciled(latest)
        } else {
            PrivacySubscriptionResolutionOutcome.Failed(error, latest)
        }
    }
}

@HiltViewModel
class PrivacySubscriptionApprovalViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val session: SessionManager,
    private val resolutionBus: PrivacySubscriptionResolutionBus,
    private val stepUpBrowser: StepUpBrowser,
    watchSignals: WatchSignalBus,
) : ViewModel() {
    private val approvalId: String = checkNotNull(savedStateHandle["subscriptionApprovalId"])
    private val _state = MutableStateFlow(PrivacySubscriptionApprovalUiState())

    /** The screen as shown: a status read after the page opened updates the task's buttons. */
    val state: StateFlow<PrivacySubscriptionApprovalUiState> =
        combine(_state, session.watchTaskConfirm) { ui, capability -> ui.copy(watchTaskConfirm = capability) }
            .stateIn(viewModelScope, SharingStarted.Eagerly, _state.value.copy(watchTaskConfirm = session.watchTaskConfirm.value))
    private val requestGate = PrivacyApprovalRequestGate()
    private var loadedSession: GatewaySession? = null
    private var observedSession = session.session

    init {
        load()
        // Decided on another device or by the policy while open: the page says so at once.
        viewModelScope.launch { watchSignals.changed.collect { load() } }
        viewModelScope.launch {
            session.state.collect {
                val current = session.session
                if (current !== observedSession) {
                    observedSession = current
                    requestGate.begin()
                    loadedSession = null
                    _state.value = PrivacySubscriptionApprovalUiState()
                    load()
                }
            }
        }
    }

    fun load() {
        if (_state.value.resolving || _state.value.resolved || _state.value.taskAnswering != null) return
        val request = requestGate.begin()
        val captured = session.session
        _state.value = _state.value.copy(loading = true, error = null)
        viewModelScope.launch {
            runCatching {
                checkNotNull(captured).admin.privacySubscriptionApproval(
                    approvalId,
                    appStepUp = session.watchApprovalStepUp.value,
                )
            }
                .fold(
                    onSuccess = {
                        val task = it.deliverTo?.takeIf { destination ->
                            destination.awaitingOwner && (it.status == "pending" || it.status == "approved")
                        }
                        val options = if (task != null && task.hookId != null) {
                            try {
                                captured?.watches?.hook(task.watchId)?.choiceFor(task)
                            } catch (cancelled: CancellationException) {
                                throw cancelled
                            } catch (_: Exception) {
                                // Older gateways can confirm using the connection on the request.
                                null
                            }
                        } else null
                        if (requestGate.owns(request) && session.session === captured) {
                            loadedSession = captured
                            val selected = _state.value.taskChoice.selectedId.takeIf { _state.value.detail?.deliverTo == task }
                            _state.value = PrivacySubscriptionApprovalUiState(
                                loading = false,
                                detail = it,
                                taskChoice = options?.select(selected) ?: WatchTaskChoice(),
                                watchPortalUrl = it.deliverTo?.watchId?.let { watchId ->
                                    captured?.let { s -> watchPortalUrl(s.pairing.url, watchId) }
                                },
                            )
                        }
                    },
                    onFailure = {
                        if (requestGate.owns(request) && session.session === captured) {
                            _state.value = _state.value.copy(loading = false, error = it)
                        }
                    },
                )
        }
    }

    fun chooseConnection(id: String?) {
        val ui = _state.value
        if (!ui.resolving && ui.taskAnswering == null) _state.value = ui.copy(taskChoice = ui.taskChoice.select(id))
    }

    fun resolve(approve: Boolean) {
        if (_state.value.resolving || _state.value.detail?.status != "pending") return
        val captured = session.session ?: return
        if (loadedSession !== captured) {
            load()
            return
        }
        val request = requestGate.begin()
        // A request showing a task waiting for the owner approves the watch and the task together.
        val choice = _state.value.taskChoice
        val confirmTask = approve && _state.value.detail?.approvesTask() == true
        // Where the gateway guards watch approvals for apps that can confirm, this app says so and
        // answers its passkey request on the gateway's page. Elsewhere it sends what an older app
        // sends, and any refusal reaches the screen, which says where to confirm instead.
        val confirm = if (approve && session.watchApprovalStepUp.value) stepUpBrowser::confirm else null
        _state.value = _state.value.copy(resolving = true, error = null)
        viewModelScope.launch {
            val outcome = resolveSubscriptionApprovalAndReconcile(
                resolve = {
                    val admin = captured.admin
                    if (approve) {
                        admin.approvePrivacySubscription(
                            approvalId, confirmTask = confirmTask, askGrantId = choice.selectedId, confirm = confirm,
                        )
                    } else {
                        admin.denyPrivacySubscription(approvalId)
                    }
                },
                reload = {
                    captured.admin.privacySubscriptionApproval(
                        approvalId,
                        appStepUp = session.watchApprovalStepUp.value,
                    )
                },
            )
            if (!requestGate.owns(request) || session.session !== captured) return@launch
            when (outcome) {
                PrivacySubscriptionResolutionOutcome.Accepted -> {
                    resolutionBus.notifyChanged()
                    _state.value = _state.value.copy(resolving = false, resolved = true)
                }

                is PrivacySubscriptionResolutionOutcome.Reconciled -> {
                    resolutionBus.notifyChanged()
                    _state.value = _state.value.copy(
                        resolving = false,
                        resolved = true,
                        detail = outcome.detail,
                    )
                }

                is PrivacySubscriptionResolutionOutcome.Failed -> {
                    _state.value = _state.value.copy(
                        resolving = false,
                        detail = outcome.latest ?: _state.value.detail,
                        taskChoice = if (outcome.latest != null && outcome.latest.deliverTo != _state.value.detail?.deliverTo) {
                            WatchTaskChoice()
                        } else _state.value.taskChoice,
                        error = outcome.error,
                    )
                }
            }
        }
    }

    /**
     * Confirm or remove the Claude task waiting on an approved watch, then show the request as it
     * stands. Confirming may ask for the owner's passkey on the gateway's page.
     */
    fun answerTask(answer: WatchTaskAnswer) {
        val current = state.value
        if (current.taskActions == null || current.taskAnswering != null || current.resolving) return
        val waiting = current.detail?.deliverTo ?: return
        val watchId = waiting.watchId
        val captured = session.session ?: return
        if (loadedSession !== captured) {
            load()
            return
        }
        val request = requestGate.begin()
        _state.value = _state.value.copy(taskAnswering = answer, taskFailure = null, taskRemoved = false)
        viewModelScope.launch {
            val outcome = answerWatchTaskAndReconcile(
                answer = {
                    when (answer) {
                        WatchTaskAnswer.CONFIRM -> captured.watches.confirmTask(watchId, stepUpBrowser::confirm, current.taskChoice.selectedId)
                        WatchTaskAnswer.REMOVE -> captured.watches.removeTask(watchId, waiting.hookId)
                    }
                },
                reload = {
                    captured.admin.privacySubscriptionApproval(
                        approvalId,
                        appStepUp = session.watchApprovalStepUp.value,
                    )
                },
            )
            if (!requestGate.owns(request) || session.session !== captured) return@launch
            val ui = _state.value
            _state.value = when (outcome) {
                is WatchTaskOutcome.Settled -> {
                    resolutionBus.notifyChanged()
                    val detail = outcome.latest
                        ?: ui.detail?.takeIf { outcome.taken }?.afterTaskAnswer(answer)
                        ?: ui.detail
                    ui.copy(
                        detail = detail,
                        taskAnswering = null,
                        taskRemoved = answer == WatchTaskAnswer.REMOVE && detail?.deliverTo == null,
                    )
                }
                is WatchTaskOutcome.Failed -> ui.copy(
                    detail = outcome.latest ?: ui.detail,
                    taskAnswering = null,
                    taskFailure = watchTaskFailure(outcome.error),
                )
            }
        }
    }
}

@Composable
fun PrivacySubscriptionApprovalScreen(
    onBack: () -> Unit,
    onOpenSettings: () -> Unit = {},
    onOpenPolicy: PrivacyPolicyOpener? = null,
    vm: PrivacySubscriptionApprovalViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(vm, lifecycleOwner) {
        var firstStart = true
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            if (!firstStart) vm.load()
            firstStart = false
            kotlinx.coroutines.awaitCancellation()
        }
    }
    LaunchedEffect(state.resolved) {
        if (state.resolved) onBack()
    }
    PrivacySubscriptionApprovalContent(
        state = state,
        onBack = onBack,
        onRetry = vm::load,
        onApprove = { vm.resolve(true) },
        onDeny = { vm.resolve(false) },
        onAnswerTask = vm::answerTask,
        onChoose = vm::chooseConnection,
        onOpenSettings = onOpenSettings,
        onOpenPolicy = onOpenPolicy,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PrivacySubscriptionApprovalContent(
    state: PrivacySubscriptionApprovalUiState,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onApprove: () -> Unit,
    onDeny: () -> Unit,
    onAnswerTask: (WatchTaskAnswer) -> Unit = {},
    onChoose: (String?) -> Unit = {},
    onOpenSettings: () -> Unit = {},
    onOpenPolicy: PrivacyPolicyOpener? = null,
) {
    Scaffold(
        containerColor = OmTheme.colors.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back")
                    }
                },
                title = {
                    Text(
                        if ((state.detail?.revision ?: 1) > 1) {
                            "Watch revision ${state.detail?.revision}"
                        } else {
                            "Watch request"
                        },
                    )
                },
            )
        },
    ) { padding ->
        // The request stays on screen while it is read again — on returning to the app, after a
        // reconnect, or when the gateway says it changed. Only the first read shows a spinner.
        when {
            state.detail == null && state.loading ->
                LoadingView(Modifier.padding(padding).background(OmTheme.colors.bgPrimary), style = LoadingStyle.Detail)
            state.error != null && state.detail == null -> GatewayErrorView(
                context = "load the watch request",
                error = state.error,
                onRetry = onRetry,
                onOpenSettings = onOpenSettings,
                modifier = Modifier.padding(padding),
            )
            state.detail != null -> SubscriptionApprovalBody(
                detail = state.detail,
                resolving = state.resolving,
                error = state.error,
                taskActions = state.taskActions,
                choice = state.taskChoice,
                onChoose = onChoose,
                taskRemoved = state.taskRemoved,
                onApprove = onApprove,
                onDeny = onDeny,
                onAnswerTask = onAnswerTask,
                onOpenPolicy = onOpenPolicy,
                modifier = Modifier.padding(padding),
            )
        }
    }
}

@Composable
private fun SubscriptionApprovalBody(
    detail: PrivacySubscriptionApprovalDetail,
    resolving: Boolean,
    error: Throwable?,
    taskActions: WatchTaskActionsUi?,
    choice: WatchTaskChoice,
    onChoose: (String?) -> Unit,
    taskRemoved: Boolean,
    onApprove: () -> Unit,
    onDeny: () -> Unit,
    onAnswerTask: (WatchTaskAnswer) -> Unit,
    onOpenPolicy: PrivacyPolicyOpener?,
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    LazyColumn(
        modifier.fillMaxSize().background(c.bgPrimary),
        contentPadding = PaddingValues(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        item { PrivacyWatchRequestHead(detail) }
        watchRequestDecidedLine(detail)?.let { line ->
            item {
                Text(
                    stringResource(line),
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textPrimary,
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
                        .padding(OmSpacing.md),
                )
            }
        }
        if (detail.status == "pending") {
            item {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .background(c.warning.copy(alpha = 0.12f), RoundedCornerShape(OmRadius.medium))
                        .padding(OmSpacing.md),
                    horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
                ) {
                    Icon(Icons.Outlined.Shield, contentDescription = null, tint = c.warning)
                    Text(
                        "This integration can learn that the condition occurred only once you approve. " +
                            "Documents, titles, people, content, and private evidence stay inside Omnesis.",
                        style = MaterialTheme.typography.bodySmall,
                        color = c.textPrimary,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
        val task = detail.deliverTo
        if (task != null) {
            item { PrivacyWatchTaskCard(task, taskActions, onAnswerTask, choice, onChoose, enabled = !resolving) }
        } else if (taskRemoved) {
            item { PrivacyWatchTaskRemovedLine() }
        }
        detail.firingEstimate?.let { estimate ->
            item { TrustedTextCard("Expected activity", estimate.explanation) }
            val samples = estimate.samples.filter { it.title != null }
            if (samples.isNotEmpty()) {
                item {
                    if (showsDocumentPictures) WatchSamplesCard(samples)
                    else TrustedTextCard("Examples from replay", samples.joinToString("\n") { it.title.orEmpty() })
                }
            }
        }
        item { TrustedTextCard("What to watch for", detail.condition.description) }
        detail.workflow.purpose.trim().takeIf { it.isNotEmpty() }?.let { purpose ->
            item { TrustedTextCard("What the agent says it is for", purpose) }
        }
        detail.instructions?.let { instructions ->
            item {
                TrustedTextCard(
                    "What the agent will do when it fires",
                    instructions.instructions ?: "No instructions.",
                    listOfNotNull(
                        instructions.prefer?.text,
                        "The agent's own words. It reads them only by asking Omnesis about a firing, " +
                            "and changing them asks you again.",
                    ).joinToString(" "),
                )
            }
        }
        detail.privacyReview?.let { review ->
            item { PrivacyWatchCheckCard(review, onOpenPolicy) }
        }
        item {
            TrustedTextCard(
                "What the agent says it will do",
                detail.reaction.instruction,
                "Exact subscriber-authored text. Omnesis never adds private data to this instruction.",
            )
        }
        item {
            TrustedTextCard(
                "Private data categories",
                detail.categories.joinToString(", ", transform = ::privacyCategoryLabel),
                "The firing reveals only that a match exists in these categories.",
            )
        }
        item {
            MetadataCard(
                listOfNotNull(
                    "Owner" to detail.integration.displayName,
                    subscriptionApprovalOwnerRow(detail),
                    "Workflow" to detail.workflow.name,
                    "Workflow handle" to shortSubscriptionId(detail.workflowHandle),
                    "Disclosure" to subscriptionDisclosureLabel(detail.interpretedCondition.pushDetail),
                    "Expires" to if (detail.expiresAt > 0) TimeFormat.dateTime(detail.expiresAt) else "Never",
                    "Revision" to detail.revision.toString(),
                    "Policy" to shortSubscriptionId(detail.policyRevision),
                ),
            )
        }
        error?.let(::watchApprovalErrorMessage)?.let { message ->
            item {
                Text(
                    message,
                    color = c.warning,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
        if (detail.status == "pending") {
            if (detail.stepUpRequired == true) {
                item {
                    Text(
                        "Approving opens your gateway's own page, where your passkey confirms it.",
                        color = c.textSecondary,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
            item {
                Button(
                    onClick = onApprove,
                    enabled = !resolving,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    if (resolving) OmSpinner()
                    Text(watchApprovalLabel(detail))
                }
            }
            item {
                OutlinedButton(
                    onClick = onDeny,
                    enabled = !resolving,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Don’t allow")
                }
            }
        }
    }
}

/**
 * What a request that no longer waits says at its top, so a notification opened after the
 * decision — here, on another device, or by the privacy policy — shows what was decided rather
 * than buttons that can no longer act. Null while it waits and for a status this build cannot read.
 */
@StringRes
internal fun watchRequestDecidedLine(detail: PrivacySubscriptionApprovalDetail): Int? =
    when (privacyWatchDecision(detail)) {
        PrivacyWatchDecision.OWNER_APPROVED -> R.string.watch_request_you_approved
        PrivacyWatchDecision.OWNER_DECLINED -> R.string.watch_request_you_denied
        PrivacyWatchDecision.POLICY_ALLOWED -> R.string.watch_request_policy_approved
        PrivacyWatchDecision.POLICY_REFUSED -> R.string.watch_request_policy_denied
        PrivacyWatchDecision.HOOK_APPROVED -> R.string.watch_request_hook_approved
        PrivacyWatchDecision.HOOK_DECLINED -> R.string.watch_request_hook_denied
        PrivacyWatchDecision.EXPIRED -> R.string.watch_request_expired
        // A decision with no recorded decider names nobody; the outcome chip above says what it was.
        PrivacyWatchDecision.APPROVED, PrivacyWatchDecision.NOT_ALLOWED,
        PrivacyWatchDecision.POLICY_ASKED, PrivacyWatchDecision.WAITING, PrivacyWatchDecision.UNKNOWN,
        -> null
    }

@Composable
private fun TrustedTextCard(title: String, text: String, footnote: String? = null) {
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Text(title, style = MaterialTheme.typography.titleSmall, color = c.textPrimary)
        Text(
            text,
            style = MaterialTheme.typography.bodyMedium,
            color = c.textPrimary,
            modifier = Modifier
                .fillMaxWidth()
                .background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
                .padding(OmSpacing.md),
        )
        footnote?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
        }
    }
}

/** What the condition would have matched: each document's title, after its picture or an icon. */
@Composable
private fun WatchSamplesCard(samples: List<PrivacyWatchFiringSample>) {
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Text(stringResource(R.string.privacy_watch_samples), style = MaterialTheme.typography.titleSmall, color = c.textPrimary)
        PicturesFor(samples.mapNotNullTo(mutableSetOf()) { it.docId }) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
                    .padding(OmSpacing.md),
                verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
            ) {
                samples.forEach { sample ->
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                        DocumentRowPicture(rowPicture(sample.docId), CompactRowPicture)
                        Text(sample.title.orEmpty(), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
                    }
                }
            }
        }
    }
}

@Composable
private fun MetadataCard(rows: List<Pair<String, String>>) {
    val c = OmTheme.colors
    Column(
        Modifier
            .fillMaxWidth()
            .background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
            .padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        rows.forEach { (label, value) ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(label, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
                Text(
                    value,
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textPrimary,
                    modifier = Modifier.padding(start = OmSpacing.md),
                )
            }
        }
    }
}

private fun shortSubscriptionId(value: String): String =
    if (value.length <= 18) value else "${value.take(8)}…${value.takeLast(6)}"

/**
 * The approval's owner row: the paired agent device that owns it, or the
 * connected app (an MCP access grant) when no device does.
 */
internal fun subscriptionApprovalOwnerRow(detail: PrivacySubscriptionApprovalDetail): Pair<String, String>? {
    detail.integrationDevice?.let { return "Owner device" to it.name }
    detail.connection?.let { return "Connected app" to it.name }
    return null
}

/** The approve button: a gateway that will ask for a passkey says so before it is pressed. */
internal fun watchApprovalLabel(detail: PrivacySubscriptionApprovalDetail): String = when {
    detail.stepUpRequired == true -> "Approve with passkey"
    detail.approvesTask() -> "Approve watch and task"
    else -> "Approve watch"
}

/**
 * What a failed decision says, or null when there is nothing to say: closing the passkey page is
 * the owner changing their mind, not an error.
 */
internal fun watchApprovalErrorMessage(error: Throwable): String? {
    if (error is GatewayStepUpException) {
        return when (error.reason) {
            GatewayStepUpException.Reason.CANCELLED -> null
            GatewayStepUpException.Reason.NOT_CONFIRMED ->
                "Your passkey didn't confirm this change. Try again."
            GatewayStepUpException.Reason.UNAVAILABLE ->
                "${StepUpRefusal.UNAVAILABLE.title}. ${StepUpRefusal.UNAVAILABLE.message}"
            GatewayStepUpException.Reason.UNEXPECTED ->
                "Your gateway's confirmation page answered unexpectedly. Try again."
        }
    }
    return stepUpRefusal(error)?.let { "${it.title}. ${it.message}" }
        ?: "The request could not be resolved. Refresh and try again."
}
