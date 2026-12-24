// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchInstructionsDecision
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.classifyGatewayError
import dev.omnesis.android.ui.privacy.PrivacyWatchTaskCard
import dev.omnesis.android.ui.privacy.WatchTaskAnswer
import dev.omnesis.android.ui.privacy.canRevokePrivacySubscription

/** The pages a watch's own page opens. They share its reads, so they are not routes of their own. */
private enum class WatchSubpage { DELIVERY, HISTORY, COMPILE, FIRING }

/**
 * One watch: what it is, whether it is running, who hears about it, and what it has said. Its
 * delivery, its history and each firing open on top of it.
 */
@Composable
fun WatchDetailScreen(
    onBack: () -> Unit,
    onOpenApproval: (String) -> Unit = {},
    onOpenSettings: () -> Unit = {},
    onAudit: (String, String?) -> Unit = { _, _ -> },
    onOpenDocument: (documentId: String, itemId: String?) -> Unit = { _, _ -> },
    onOpenExchange: (conversationId: String, taskId: String) -> Unit = { _, _ -> },
    vm: WatchDetailViewModel = hiltViewModel(),
    instructionsVm: WatchInstructionChangeViewModel = hiltViewModel(),
    manageVm: WatchManageViewModel = hiltViewModel(),
    recordsVm: WatchRecordsViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val instructionChange by instructionsVm.state.collectAsStateWithLifecycle()
    val manage by manageVm.ui.collectAsStateWithLifecycle()
    var subpage by rememberSaveable { mutableStateOf<WatchSubpage?>(null) }
    var firingRow by rememberSaveable { mutableStateOf<String?>(null) }
    val held = rememberSaveableStateHolder()
    LaunchedEffect(manage.removed) { if (manage.removed) onBack() }

    val page = state.page
    val row = firingRow?.let { id -> mergeWatchFirings(state.firings, state.sentFirings).firstOrNull { it.id == id } }
    // A page whose subject is not read yet, or is gone, shows the watch itself.
    val shown = subpage?.takeIf { if (it == WatchSubpage.FIRING) row != null else page != null }
    val editing = shown == WatchSubpage.DELIVERY && manage.editingHook
    val goBack = {
        when {
            editing -> manageVm.editHook(false)
            shown == null -> onBack()
            else -> subpage = if (shown == WatchSubpage.COMPILE) WatchSubpage.HISTORY else null
        }
    }
    BackHandler(enabled = shown != null, onBack = goBack)
    WatchDetailScaffold(
        title = when {
            editing -> stringResource(R.string.watch_where_firings_go)
            shown == WatchSubpage.DELIVERY -> stringResource(R.string.watch_delivery)
            shown == WatchSubpage.HISTORY -> stringResource(R.string.watch_instructions_approvals)
            shown == WatchSubpage.COMPILE -> stringResource(R.string.watch_transcript_title)
            shown == WatchSubpage.FIRING -> stringResource(R.string.watch_firing)
            else -> stringResource(R.string.watch_title)
        },
        onBack = goBack,
        actions = {
            if (shown == null && page != null) {
                WatchPageMenu(
                    canPurge = canPurgePrivacySubscription(page.disclosure?.status),
                    enabled = manage.busy == null,
                    onRemove = manageVm::remove,
                    onPurge = { page.disclosure?.subscriptionId?.let(manageVm::purge) },
                )
            }
        },
    ) { modifier ->
        when {
            shown == WatchSubpage.DELIVERY && page != null -> {
                LaunchedEffect(Unit) { manageVm.loadHook() }
                if (editing) {
                    WatchHookEditor(
                        app = watchAppName(page.externalAgent, page.disclosure) ?: stringResource(R.string.watch_the_app),
                        hook = manage.hook?.hook,
                        askConnections = manage.hook?.askConnections.orEmpty(),
                        ui = manage,
                        onSave = manageVm::saveHook,
                        onUseApp = manageVm::removeHook,
                        modifier = modifier,
                    )
                } else {
                    WatchDeliveryContent(
                        page = page,
                        ui = manage,
                        actions = WatchDeliveryActions(
                            testRoute = manageVm::testRoute,
                            editHook = { manageVm.editHook(true) },
                            testHook = manageVm::testHook,
                            rotateHook = manageVm::rotateHook,
                            removeHook = manageVm::removeHook,
                            forgetSecret = manageVm::forgetSecret,
                        ),
                        modifier = modifier,
                    )
                }
            }
            shown == WatchSubpage.HISTORY && page != null -> {
                LaunchedEffect(Unit) { recordsVm.loadHistory() }
                val history by recordsVm.history.collectAsStateWithLifecycle()
                WatchHistoryContent(page, history, onOpenCompile = { subpage = WatchSubpage.COMPILE }, modifier = modifier)
            }
            shown == WatchSubpage.COMPILE && page?.compileRunId != null -> {
                val runId = page.compileRunId.orEmpty()
                LaunchedEffect(runId) { recordsVm.loadCompile(runId) }
                val compile by recordsVm.compile.collectAsStateWithLifecycle()
                WatchCompileRecordContent(
                    compile,
                    onRetry = { recordsVm.loadCompile(runId) },
                    onOpenSettings = onOpenSettings,
                    onOpenAttempt = { recordsVm.openAttempt(runId, it) },
                    modifier = modifier,
                )
            }
            shown == WatchSubpage.FIRING && row != null -> {
                val load = {
                    recordsVm.loadFiring(
                        row.id,
                        subscriptionId = row.sent?.subscriptionId?.ifBlank { null } ?: state.disclosure?.subscriptionId,
                        firingId = row.sent?.id?.ifBlank { null },
                    )
                }
                LaunchedEffect(row.id, row.sent?.id) { load() }
                val firing by recordsVm.firing.collectAsStateWithLifecycle()
                WatchFiringContent(
                    row = row,
                    page = page,
                    ui = firing.takeIf { it.rowId == row.id } ?: WatchFiringUi(row.id, loading = row.sent != null),
                    onOpenDocument = onOpenDocument,
                    onOpenExchange = onOpenExchange,
                    onRetry = load,
                    modifier = modifier,
                )
            }
            else -> held.SaveableStateProvider("watch") {
                WatchDetailContent(
                    state = state,
                    onRetry = {
                        vm.reload()
                        instructionsVm.load()
                    },
                    onRevoke = vm::revoke,
                    onAnswerTask = vm::answerTask,
                    onChoose = vm::chooseConnection,
                    onOpenApproval = onOpenApproval,
                    onOpenSettings = onOpenSettings,
                    instructionChange = instructionChange?.takeIf { it.visible },
                    onDecideInstructions = instructionsVm::decide,
                    manage = manage,
                    manageActions = WatchManageActions(
                        setPaused = manageVm::setPaused,
                        restamp = manageVm::restamp,
                        openDelivery = { subpage = WatchSubpage.DELIVERY },
                        openHistory = { subpage = WatchSubpage.HISTORY },
                    ),
                    onAudit = state.watch?.takeIf { state.disclosure != null }?.let { watch ->
                        { onAudit(watch.id, state.disclosure?.subscriptionId) }
                    },
                    onOpenFiring = { id ->
                        firingRow = id
                        subpage = WatchSubpage.FIRING
                    },
                    modifier = modifier,
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WatchDetailScaffold(
    title: String,
    onBack: () -> Unit,
    actions: @Composable RowScope.() -> Unit,
    content: @Composable (Modifier) -> Unit,
) {
    Scaffold(
        containerColor = OmTheme.colors.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text(text = title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = { BackButton(onBack) },
                actions = actions,
            )
        },
    ) { padding -> content(Modifier.padding(padding)) }
}

/**
 * The watch's page, taking its data as arguments so a preview or a screenshot test can render every
 * state without a session or a gateway: what it is and how it is doing, what waits for the owner,
 * what it found, how it is managed, then what ends it.
 */
@Composable
fun WatchDetailContent(
    state: WatchDetailUiState,
    onRetry: () -> Unit,
    onRevoke: () -> Unit = {},
    onAnswerTask: (WatchTaskAnswer) -> Unit = {},
    onChoose: (String?) -> Unit = {},
    onOpenApproval: (String) -> Unit = {},
    onOpenSettings: () -> Unit = {},
    /** A change to the watch's instructions its agent asked for, or the decision just taken. */
    instructionChange: WatchInstructionChangeUi? = null,
    onDecideInstructions: (WatchInstructionsDecision) -> Unit = {},
    manage: WatchManageUi = WatchManageUi(),
    manageActions: WatchManageActions = WatchManageActions(),
    /** Null for a watch that sends nothing to an app. */
    onAudit: (() -> Unit)? = null,
    onOpenFiring: (rowId: String) -> Unit = {},
    /** A screenshot cannot tap, so it says what to render open. */
    technicalOpen: Boolean = false,
    modifier: Modifier = Modifier,
) {
    if (state.loading) {
        LoadingView(modifier.fillMaxSize().background(OmTheme.colors.bgPrimary), style = LoadingStyle.Detail)
        return
    }
    if (state.error != null) {
        GatewayErrorView(
            context = "this watch",
            error = state.error,
            onRetry = onRetry,
            onOpenSettings = onOpenSettings,
            modifier = modifier.fillMaxSize().background(OmTheme.colors.bgPrimary),
        )
        return
    }
    val rows = remember(state.firings, state.sentFirings) { mergeWatchFirings(state.firings, state.sentFirings) }
    val awaitsApproval = state.watch?.let(::watchAwaitsApproval) == true || state.disclosure?.status == WATCH_PENDING_APPROVAL
    GroupedPage(modifier) {
        if (state.watch != null || state.page != null) {
            WatchPageHeader(
                state.watch,
                state.page,
                disclosed = state.disclosure != null || state.watch?.disclosure != null,
                awaitsApproval = awaitsApproval,
                ui = manage,
                onSetPaused = manageActions.setPaused,
            )
        }
        // First of all: the watch reaches nobody until the owner decides its request.
        if (awaitsApproval) WatchAwaitsApprovalCard(state.pendingApprovalId, onOpenApproval)
        if (state.watch?.awaitingTaskConfirmation == true && !awaitsApproval) {
            if (state.task != null) {
                PrivacyWatchTaskCard(state.task, state.taskActions, onAnswerTask, state.taskChoice, onChoose, inGroup = true)
            } else {
                val retry = stringResource(R.string.watch_task_retry)
                RowGroup { action(retry, onClick = onRetry) }
            }
        }
        instructionChange?.let { change ->
            WatchInstructionChangeCard(
                ui = change,
                agentName = watchInstructionsAgentName(state.disclosure ?: state.watch?.disclosure),
                onDecide = onDecideInstructions,
            )
        }
        state.page?.takeIf { watchDrifted(it.status, it.stoppedCause, it.note) }?.let { page ->
            WatchDriftCard(page.drift, manage, manageActions.restamp)
        }
        WatchFiringsSection(
            rows = rows,
            targetSeq = state.targetFiringSeq,
            unreadable = state.egressUnavailable,
            app = watchAppName(state.page?.externalAgent, state.disclosure),
            route = state.page?.delivery?.route,
            onOpen = onOpenFiring,
        )
        WatchManageSection(state.page, state.disclosure, manageActions, onAudit)
        if (state.watch != null || state.page != null) WatchTechnicalDetails(state.watch, state.page, technicalOpen)
        state.disclosure?.takeIf { canRevokePrivacySubscription(it.status) }?.let {
            WatchRevokeGroup(state.revoking, state.actionError, onRevoke)
        }
    }
}

/**
 * The watch's request still waits for the owner. The button opens the same approval screen the list
 * and the notification open; it is absent while the request cannot be found (an older gateway, or a
 * read that failed), and the line still says why the watch reaches nobody.
 */
@Composable
private fun WatchAwaitsApprovalCard(approvalId: String?, onOpenApproval: (String) -> Unit) = RowGroup {
    row {
        GroupedContent {
            Text(
                stringResource(R.string.watch_pending_line),
                style = MaterialTheme.typography.bodyLarge,
                color = OmTheme.colors.textPrimary,
            )
            if (approvalId != null) {
                Button(onClick = { onOpenApproval(approvalId) }, modifier = Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.watch_review_request))
                }
            }
        }
    }
}

/** The way out of what this watch may tell an app, alone at the end of the page. */
@Composable
private fun WatchRevokeGroup(revoking: Boolean, error: Throwable?, onRevoke: () -> Unit) {
    var confirming by remember { mutableStateOf(false) }
    val revoke = stringResource(R.string.watch_revoke)
    val failure = error?.let { stringResource(R.string.watch_revoke_failed, classifyGatewayError(it)) }
    RowGroup {
        action(revoke, danger = true, running = revoking, modifier = Modifier.testTag("watch-revoke")) { confirming = true }
        failure?.let { outcome(it, failed = true) }
    }
    if (confirming) {
        WatchConfirmDialog(
            title = stringResource(R.string.watch_revoke_title),
            message = stringResource(R.string.watch_revoke_message),
            confirm = stringResource(R.string.watch_revoke_confirm),
            onConfirm = { confirming = false; onRevoke() },
            onDismiss = { confirming = false },
        )
    }
}
