// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.Button
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmRadius
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PrivacySubscriptionFiring
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchFiringDocumentDto
import dev.omnesis.android.transport.dto.WatchInstructionsDecision
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.classifyGatewayError
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.privacy.PrivacyWatchTaskCard
import dev.omnesis.android.ui.privacy.WatchTaskAnswer
import dev.omnesis.android.ui.privacy.canRevokePrivacySubscription
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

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
            else -> state.watch?.let(::watchTitle) ?: "Watch"
        },
        onBack = goBack,
        actions = {
            if (shown == null) {
                state.watch?.takeIf { state.disclosure != null }?.let { watch ->
                    TextButton(onClick = { onAudit(watch.id, state.disclosure?.subscriptionId) }) {
                        Text(stringResource(R.string.watch_audit))
                    }
                }
                if (page != null) {
                    WatchPageMenu(
                        canPurge = canPurgePrivacySubscription(page.disclosure?.status),
                        enabled = manage.busy == null,
                        onRemove = manageVm::remove,
                        onPurge = { page.disclosure?.subscriptionId?.let(manageVm::purge) },
                    )
                }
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
 * The detail, taking its data as arguments so a preview or a screenshot test
 * can render every state without a session or a gateway.
 *
 * Paints its own background for the same reason the list does: those callers
 * have no scaffold to inherit one from.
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
    onOpenFiring: (rowId: String) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    val surface = modifier.fillMaxSize().background(c.bgPrimary)
    if (state.loading) {
        LoadingView(surface, style = LoadingStyle.Detail)
        return
    }
    if (state.error != null) {
        GatewayErrorView(
            context = "this watch",
            error = state.error,
            onRetry = onRetry,
            onOpenSettings = onOpenSettings,
            modifier = surface,
        )
        return
    }
    val resources = LocalContext.current.resources
    val rows = remember(state.firings, state.sentFirings) {
        mergeWatchFirings(state.firings, state.sentFirings)
    }
    val targetIndex = state.targetFiringSeq
        ?.let { seq -> rows.indexOfFirst { it.caught?.seq == seq } }
        ?.takeIf { it >= 0 }
    val awaitsApproval = state.watch?.let(::watchAwaitsApproval) == true ||
        state.disclosure?.status == WATCH_PENDING_APPROVAL
    // The request waiting for the owner, the instruction change (when one waits), the summary
    // (when the watch is known), what manages it and its definition (when its page was read), the
    // disclosure section (when it discloses anything), and the section heading all precede the
    // firing rows.
    val showTask = state.watch?.awaitingTaskConfirmation == true && !awaitsApproval
    val leadingItems = listOf(
        showTask,
        awaitsApproval,
        instructionChange != null,
        state.watch != null,
        state.page != null,
        state.disclosure != null,
        state.page?.definition != null,
        true,
        state.egressUnavailable,
    ).count { it }
    val listState = rememberLazyListState(
        initialFirstVisibleItemIndex = targetIndex?.plus(leadingItems) ?: 0,
    )
    LazyColumn(
        modifier = surface,
        state = listState,
        contentPadding = PaddingValues(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        // First: the watch does not run until the owner decides its request.
        if (awaitsApproval) {
            item("awaits-approval") {
                WatchAwaitsApprovalCard(
                    approvalId = state.pendingApprovalId,
                    onOpenApproval = onOpenApproval,
                )
            }
        }
        if (showTask) {
            item("waiting-task") {
                if (state.task != null) {
                    PrivacyWatchTaskCard(state.task, state.taskActions, onAnswerTask, state.taskChoice, onChoose)
                } else {
                    TextButton(onClick = onRetry) { Text(stringResource(R.string.watch_task_retry)) }
                }
            }
        }
        // Next: it waits on the owner, and it is what a notification about the change opens
        // this page for.
        instructionChange?.let { change ->
            item("instruction-change") {
                WatchInstructionChangeCard(
                    ui = change,
                    agentName = watchInstructionsAgentName(state.disclosure ?: state.watch?.disclosure),
                    onDecide = onDecideInstructions,
                )
            }
        }
        state.watch?.let { watch ->
            item("summary") {
                Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                    // The title is the request; the name it was compiled to sits here for the
                    // reader who knows it by that name.
                    if (watchTitle(watch) != watch.name) {
                        Text(
                            text = watch.name,
                            style = monospace(),
                            color = c.textSecondary,
                        )
                    } else {
                        watch.request?.takeIf { it.isNotBlank() }?.let {
                            Text(
                                text = it,
                                style = MaterialTheme.typography.bodyLarge,
                                color = c.textPrimary,
                            )
                        }
                    }
                    // Where a firing goes, unless the disclosure section below is about to say
                    // the same thing at greater length.
                    if (state.disclosure == null) {
                        Text(
                            text = watchDeliverySentence(watch),
                            style = MaterialTheme.typography.labelSmall,
                            color = c.textSecondary,
                        )
                    }
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (awaitsApproval) {
                            WatchChip(stringResource(R.string.watch_status_needs_approval), c.warning)
                        } else {
                            WatchStatusChip(watch.status)
                        }
                        // A paused watch that cannot say why is one the operator has to delete
                        // to recover from, so the reason sits beside the state.
                        (state.page?.let { resources.watchPausedByLabel(it) } ?: watch.note)?.takeIf { it.isNotBlank() }?.let {
                            Text(
                                text = it,
                                style = MaterialTheme.typography.labelSmall,
                                color = c.textSecondary,
                            )
                        }
                    }
                    state.page?.addedAt?.let {
                        Text(
                            text = stringResource(R.string.watch_added, TimeFormat.day(it)),
                            style = MaterialTheme.typography.labelSmall,
                            color = c.textSecondary,
                        )
                    }
                }
            }
        }

        state.page?.let { page ->
            item("manage") { WatchManageSection(page, manage, manageActions) }
        }

        state.disclosure?.let { disclosure ->
            item("disclosure") {
                WatchDisclosureSection(
                    disclosure = disclosure,
                    revoking = state.revoking,
                    actionError = state.actionError,
                    onRevoke = onRevoke,
                )
            }
        }

        state.page?.definition?.let { definition ->
            item("definition") { WatchDefinitionSection(definition) }
        }

        item("firings-head") {
            SectionHeading(
                title = "FIRINGS",
                trailing = rows.size.takeIf { it > 0 }?.toString(),
            )
        }

        if (state.egressUnavailable) {
            item("egress-unreadable") {
                Text(
                    text = "What this watch has sent could not be read, so this list may be " +
                        "missing disclosures.",
                    style = MaterialTheme.typography.labelSmall,
                    color = c.warning,
                )
            }
        }

        if (rows.isEmpty()) {
            item("firings-empty") {
                Text(
                    text = "Nothing yet — this watch has not found anything to tell you about.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textSecondary,
                    modifier = Modifier.fillMaxWidth().padding(vertical = OmSpacing.sm),
                )
            }
        } else {
            items(rows, key = { it.id }) { row ->
                val notified = state.targetFiringSeq != null && row.caught?.seq == state.targetFiringSeq
                WatchFiringRowView(row = row, fromNotification = notified, onClick = { onOpenFiring(row.id) })
                HorizontalDivider(color = c.borderLight)
            }
        }
    }
}

/**
 * The watch's request still waits for the owner: the watch does not run until it is decided. The
 * button opens the same approval screen the list and the notification open; it is absent while the
 * request cannot be found (an older gateway, or a read that failed), and the line still says why
 * the watch is not running.
 */
@Composable
private fun WatchAwaitsApprovalCard(approvalId: String?, onOpenApproval: (String) -> Unit) {
    val c = OmTheme.colors
    Column(
        Modifier
            .fillMaxWidth()
            .background(c.warning.copy(alpha = 0.12f), RoundedCornerShape(OmRadius.medium))
            .padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Text(
            text = stringResource(R.string.watch_pending_line),
            style = MaterialTheme.typography.bodyMedium,
            color = c.textPrimary,
        )
        if (approvalId != null) {
            Button(onClick = { onOpenApproval(approvalId) }, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.watch_review_request))
            }
        }
    }
}

/**
 * What this watch may tell an integration, and the way out of it.
 *
 * The wake sentence is quoted from the record the integration was granted under, so a reader
 * comparing this against what the integration claims is comparing against the same words the
 * gateway enforces.
 */
@Composable
private fun WatchDisclosureSection(
    disclosure: WatchDisclosureDto,
    revoking: Boolean,
    actionError: Throwable?,
    onRevoke: () -> Unit,
) {
    val c = OmTheme.colors
    var confirming by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        SectionHeading("WHAT IT TELLS AN INTEGRATION")
        Text(
            text = watchDisclosureWakeSentence(disclosure),
            style = MaterialTheme.typography.bodyMedium,
            color = c.textPrimary,
        )
        Text(
            text = "A firing discloses only that a matching event exists. Anything more has to " +
                "pass the answer privacy boundary.",
            style = MaterialTheme.typography.labelSmall,
            color = c.textSecondary,
        )
        actionError?.let {
            Row(
                horizontalArrangement = Arrangement.spacedBy(OmSpacing.xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Outlined.WarningAmber,
                    contentDescription = "Warning",
                    tint = c.warning,
                    modifier = Modifier.size(14.dp),
                )
                Text(
                    text = "Revoke failed: ${classifyGatewayError(it)}",
                    style = MaterialTheme.typography.labelSmall,
                    color = c.warning,
                )
            }
        }
        if (canRevokePrivacySubscription(disclosure.status)) {
            TextButton(
                onClick = { confirming = true },
                enabled = !revoking,
                // A text button carries its own tap padding; the offset pulls its label back
                // flush with the section it belongs to.
                modifier = Modifier.offset(x = -OmSpacing.md),
            ) {
                Text("Revoke this watch's access", color = c.danger)
            }
        }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text("Revoke this watch's access?") },
            text = {
                Text(
                    "The watch stays, and stops waking the integration. Everything it has " +
                        "already sent is kept — an egress ledger with the record removed would " +
                        "describe disclosures nothing accounts for.",
                )
            },
            confirmButton = {
                TextButton(onClick = { confirming = false; onRevoke() }) {
                    Text("Revoke", color = c.danger)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirming = false }) { Text("Cancel") }
            },
        )
    }
}

/**
 * The spec the runtime is actually running, behind a disclosure.
 *
 * Behind one because it is the largest thing on the screen and the one nobody
 * opens by default — but reachable, because "what is this watch actually
 * looking for?" has no other answer on a phone.
 */
@Composable
private fun WatchDefinitionSection(definition: JsonElement) {
    val c = OmTheme.colors
    val clipboard = LocalClipboardManager.current
    var expanded by rememberSaveable { mutableStateOf(false) }
    Column {
        TextButton(onClick = { expanded = !expanded }, modifier = Modifier.offset(x = -OmSpacing.md)) {
            Text(if (expanded) "Hide definition" else "Show definition")
        }
        if (!expanded) return@Column
        val text = remember(definition) { PRETTY_JSON.encodeToString(JsonElement.serializer(), definition) }
        Text(
            text = text,
            style = monospace(),
            color = c.textPrimary,
            // Horizontally scrollable rather than wrapped: the DSL is indented, and re-wrapping it
            // destroys the structure that makes it readable at all.
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(vertical = OmSpacing.xs),
        )
        TextButton(
            onClick = { clipboard.setText(AnnotatedString(text)) },
            modifier = Modifier.offset(x = -OmSpacing.md),
        ) {
            Icon(Icons.Outlined.ContentCopy, contentDescription = null, modifier = Modifier.size(14.dp))
            Text("  Copy", style = MaterialTheme.typography.labelSmall)
        }
    }
}

private val PRETTY_JSON = Json { prettyPrint = true }

/** An uppercase section rule, matching the way the other detail screens head a group. */
@Composable
internal fun SectionHeading(title: String, trailing: String? = null) {
    val c = OmTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().padding(top = OmSpacing.sm),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
            color = c.textSecondary,
        )
        if (trailing != null) {
            Text(
                text = trailing,
                style = MaterialTheme.typography.labelSmall,
                color = c.textMuted,
                textAlign = TextAlign.End,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

/**
 * One event in a watch's history — what the runtime caught, what the ledger says left, or both.
 *
 * A row with no caught half is a disclosure the runtime has no record of, which is exactly the
 * discrepancy worth showing rather than hiding.
 */
@Composable
private fun WatchFiringRowView(row: WatchFiringRow, fromNotification: Boolean, onClick: () -> Unit) {
    val c = OmTheme.colors
    val background = if (fromNotification) c.accent.copy(alpha = 0.12f) else c.bgPrimary
    Column(
        Modifier
            .fillMaxWidth()
            .background(background)
            .clickable(onClick = onClick)
            .testTag("watch-firing-row")
            .padding(vertical = OmSpacing.sm),
    ) {
        if (fromNotification) {
            Text(
                text = "What you were notified about",
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = c.accent,
            )
        }
        val caught = row.caught
        if (caught != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                Text(
                    text = firingWhen(caught),
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textPrimary,
                )
                Text(
                    text = "seq ${caught.seq}",
                    style = monospace(),
                    color = c.textSecondary,
                )
            }
            // Both times, but only when they differ. A firing is stamped with the
            // time of the thing it is about, which for a calendar event or an old
            // document is not when the watch spoke.
            firingSubjectDate(caught)?.let {
                Text(
                    text = "About something dated $it",
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
            }
            firingDeliveryLabel(caught)?.let {
                Text(
                    text = it,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (firingDeliveryFailed(caught)) c.danger else c.textSecondary,
                )
            }
            if (caught.documents.isNotEmpty()) {
                Column(
                    modifier = Modifier.padding(start = OmSpacing.sm, top = 2.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    caught.documents.forEach { WatchFiringDocumentRow(it) }
                }
            }
        } else {
            Text(
                text = TimeFormat.dateTime(row.at),
                style = MaterialTheme.typography.bodyMedium,
                color = c.textPrimary,
            )
        }
        row.sent?.let { SentLine(it) }
    }
}

/** The egress ledger's half of an event: that something left, and whether it was accepted. */
@Composable
private fun SentLine(sent: PrivacySubscriptionFiring) {
    val c = OmTheme.colors
    Text(
        text = if (sent.acceptedAt != null) {
            "disclosed — ${sent.deliveryStatus.ifBlank { "accepted" }}"
        } else {
            "disclosed — ${sent.deliveryStatus.ifBlank { "recorded" }}"
        },
        style = MaterialTheme.typography.bodySmall,
        color = c.textSecondary,
    )
}

/**
 * One document the runtime read to decide this firing.
 *
 * Named rather than linked: the row opens the firing, whose own page opens each document.
 */
@Composable
private fun WatchFiringDocumentRow(document: WatchFiringDocumentDto) {
    Text(
        text = document.title.ifBlank { "Untitled" },
        style = MaterialTheme.typography.bodySmall,
        color = OmTheme.colors.textSecondary,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}
