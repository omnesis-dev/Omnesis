// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.PauseCircle
import androidx.compose.material.icons.outlined.PlayCircle
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.RestartAlt
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.NoticeAnswer
import dev.omnesis.android.designsystem.components.NoticeButton
import dev.omnesis.android.designsystem.components.NoticeGroup
import dev.omnesis.android.designsystem.components.NoticeSeverity
import dev.omnesis.android.designsystem.components.NoticeSheet
import dev.omnesis.android.designsystem.components.NoticeUi
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.components.SyncProgressIndicator
import dev.omnesis.android.designsystem.components.severityGlyph
import dev.omnesis.android.designsystem.components.worstSeverity
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.designsystem.theme.pill
import dev.omnesis.android.transport.ResyncOffer
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.ui.common.ActionOutcome
import dev.omnesis.android.ui.common.FoldedGroup
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedConfirmButton
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSheet
import dev.omnesis.android.ui.common.GroupedSheetBody
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.SheetConfirm
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.devices.DevicesViewModel
import dev.omnesis.android.ui.sources.add.NextSetup
import dev.omnesis.android.ui.sources.add.ReconnectHost
import dev.omnesis.android.ui.sources.add.SignInAgainHost
import dev.omnesis.android.ui.sources.add.SignInAgainViewModel

@Composable
fun SourceDetailScreen(
    onBack: () -> Unit,
    onOpenRecent: (String) -> Unit,
    onOpenSettings: () -> Unit = {},
    onOpenSourceSettings: (String) -> Unit = {},
    onOpenPageCapture: (String) -> Unit = {},
    onOpenAbout: (String) -> Unit = {},
    /** Opens the setup of one type of source. */
    onSetUp: (type: String) -> Unit = {},
    /** A source was added or changed since this page was last in view. */
    hasChanged: Boolean = false,
    onChangeSeen: () -> Unit = {},
    vm: SourceDetailViewModel = hiltViewModel(),
    historyImport: HistoryImportViewModel = hiltViewModel(),
    signInAgain: SignInAgainViewModel = hiltViewModel(),
    pairing: DevicesViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val importPhase by historyImport.phase.collectAsStateWithLifecycle()
    var importing by rememberSaveable { mutableStateOf(false) }
    val detail = (state as? Loadable.Content)?.value
    LaunchedEffect(detail?.signIn != null) { if (detail?.signIn != null) signInAgain.loadOffers() }
    if (detail?.contentPassUnderWay == true) {
        val lifecycleOwner = LocalLifecycleOwner.current
        LaunchedEffect(lifecycleOwner, vm) {
            lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { vm.followContentPasses() }
        }
    }
    LaunchedEffect(hasChanged) {
        if (hasChanged) {
            vm.refresh()
            onChangeSeen()
        }
    }
    SourceDetailContent(
        state = state,
        onBack = onBack,
        onRetry = vm::load,
        onOpenRecent = { onOpenRecent(vm.sourceId) },
        onOpenSettings = onOpenSettings,
        onOpenSourceSettings = { onOpenSourceSettings(vm.sourceId) },
        onSyncNow = vm::syncNow,
        onTogglePause = vm::togglePause,
        onResync = vm::resync,
        onStopContentPass = vm::stopContentPass,
        onRetryContentPass = vm::retryContentPass,
        onRemove = vm::remove,
        onChangeHost = vm::changeHost,
        onAnswerWaiting = vm::answerWaiting,
        onImportHistory = {
            historyImport.reset()
            importing = true
        },
        importRunning = importPhase is HistoryImportPhase.Running,
        onOpenPageCapture = { onOpenPageCapture(vm.sourceId) },
        onOpenAbout = { onOpenAbout(vm.sourceId) },
        onSetUp = { detail?.let { onSetUp(it.type) } },
        onSignInAgain = detail?.signIn
            ?.takeIf { detail.needsSignIn || signInAgain.offers.any { it.id == detail.type && it.hasAuthFlow } }
            ?.let { group -> { signInAgain.open(group, detail.signInNames) } },
        onReconnect = pairing::openRepair,
    )
    val spec = detail?.admin?.historyImport
    if (importing && spec != null) {
        HistoryImportSheet(
            spec = spec,
            device = detail.admin.members.firstOrNull()?.name ?: stringResource(R.string.source_admin_the_device),
            phase = importPhase,
            onStart = historyImport::start,
            onCancelImport = historyImport::cancel,
            onDismiss = { importing = false },
        )
    }
    SignInAgainHost(signInAgain, onChange = vm::load)
    ReconnectHost(pairing, onEnd = vm::refresh)
}

/** A new sign-in settles these states, whatever the catalogue says, unless they come from a device to pair again. */
internal val SourceDetailUi.needsSignIn: Boolean
    get() = (syncState == "needs-auth" || syncState == "auth-expiring") &&
        (reconnects.isEmpty() || hostDevices.any { it.state == MemberState.NeedsSignIn })

@Composable
fun SourceDetailContent(
    state: Loadable<SourceDetailUi>,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onOpenRecent: () -> Unit,
    onOpenSettings: () -> Unit = {},
    onOpenSourceSettings: () -> Unit = {},
    onSyncNow: () -> Unit = {},
    onTogglePause: () -> Unit = {},
    onResync: (ResyncRequest) -> Unit = {},
    onStopContentPass: (ResyncContent) -> Unit = {},
    onRetryContentPass: (ResyncContent) -> Unit = {},
    onChangeHost: (HostChange, deviceId: String) -> Unit = { _, _ -> },
    onAnswerWaiting: (deviceId: String, NoticeAnswer) -> Unit = { _, _ -> },
    onImportHistory: () -> Unit = {},
    importRunning: Boolean = false,
    onOpenPageCapture: () -> Unit = {},
    onOpenAbout: () -> Unit = {},
    /** Opens the setup of this source's type. */
    onSetUp: () -> Unit = {},
    onRemove: () -> Unit = {},
    /** Null when the source does not run on a sign-in. */
    onSignInAgain: (() -> Unit)? = null,
    onReconnect: (DeviceRecord) -> Unit = {},
) {
    SourcePage((state as? Loadable.Content)?.value?.label.orEmpty(), onBack) { modifier ->
        when (state) {
            Loadable.Loading -> LoadingView(modifier, style = LoadingStyle.Detail)
            is Loadable.Error -> if (state.throwable is SourceNoLongerAvailable) {
                SourceGone(state.throwable.removedLabel, onBack, modifier)
            } else {
                GatewayErrorView(
                    context = "load this source",
                    error = state.throwable,
                    onRetry = onRetry,
                    onOpenSettings = onOpenSettings,
                    modifier = modifier,
                )
            }
            is Loadable.Content -> DetailBody(
                state.value,
                modifier,
                onOpenRecent = onOpenRecent,
                onOpenSourceSettings = onOpenSourceSettings,
                onSyncNow = onSyncNow,
                onTogglePause = onTogglePause,
                onResync = onResync,
                onStopContentPass = onStopContentPass,
                onRetryContentPass = onRetryContentPass,
                onChangeHost = onChangeHost,
                onAnswerWaiting = onAnswerWaiting,
                onImportHistory = onImportHistory,
                importRunning = importRunning,
                onOpenPageCapture = onOpenPageCapture,
                onOpenAbout = onOpenAbout,
                onSetUp = onSetUp,
                onRemove = onRemove,
                onSignInAgain = onSignInAgain,
                onReconnect = onReconnect,
            )
        }
    }
}

/** A page of one source: a bar with the way back and its title, over the page's one background. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SourcePage(title: String, onBack: () -> Unit, bottomBar: @Composable () -> Unit = {}, content: @Composable (Modifier) -> Unit) {
    val c = OmTheme.colors
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(
                            Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = stringResource(R.string.add_source_back),
                            tint = c.textPrimary,
                        )
                    }
                },
                title = {
                    Text(title, style = MaterialTheme.typography.titleMedium, color = c.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
                    containerColor = c.bgPrimary,
                    navigationIconContentColor = c.accent,
                    titleContentColor = c.textPrimary,
                ),
            )
        },
        bottomBar = bottomBar,
    ) { padding -> content(Modifier.padding(padding)) }
}

/** The scrolling column of groups on a [SourcePage]. */
@Composable
internal fun SourcePageColumn(modifier: Modifier, content: @Composable ColumnScope.() -> Unit) = Column(
    modifier
        .fillMaxWidth()
        .imePadding()
        .verticalScroll(rememberScrollState())
        .padding(horizontal = OmSpacing.lg)
        .padding(top = OmSpacing.sm, bottom = OmSpacing.xl),
    verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
    content = content,
)

/** Stands in for a source that is gone: confirms its removal when [removedLabel] names what was removed here. */
@Composable
private fun SourceGone(removedLabel: String?, onBack: () -> Unit, modifier: Modifier) = Column(
    modifier.fillMaxSize().padding(OmSpacing.lg),
    verticalArrangement = Arrangement.spacedBy(OmSpacing.md, Alignment.CenterVertically),
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    if (removedLabel != null) {
        Icon(Icons.Outlined.CheckCircle, contentDescription = null, tint = OmTheme.colors.success, modifier = Modifier.size(48.dp))
    }
    Text(
        removedLabel?.let { stringResource(R.string.source_detail_removed, it) } ?: stringResource(R.string.source_detail_gone),
        color = OmTheme.colors.textPrimary,
        style = MaterialTheme.typography.titleMedium,
        textAlign = TextAlign.Center,
    )
    if (removedLabel != null) {
        Text(
            stringResource(R.string.source_detail_removed_body),
            color = OmTheme.colors.textSecondary,
            style = MaterialTheme.typography.bodyMedium,
            textAlign = TextAlign.Center,
        )
    }
    TextButton(onClick = onBack) { Text(stringResource(R.string.source_detail_back_to_sources), color = OmTheme.colors.accent) }
}

@Composable
private fun DetailBody(
    detail: SourceDetailUi,
    modifier: Modifier,
    onOpenRecent: () -> Unit,
    onOpenSourceSettings: () -> Unit,
    onSyncNow: () -> Unit,
    onTogglePause: () -> Unit,
    onResync: (ResyncRequest) -> Unit,
    onStopContentPass: (ResyncContent) -> Unit,
    onRetryContentPass: (ResyncContent) -> Unit,
    onChangeHost: (HostChange, deviceId: String) -> Unit,
    onAnswerWaiting: (deviceId: String, NoticeAnswer) -> Unit,
    onImportHistory: () -> Unit,
    importRunning: Boolean,
    onOpenPageCapture: () -> Unit,
    onOpenAbout: () -> Unit,
    onSetUp: () -> Unit,
    onRemove: () -> Unit,
    onSignInAgain: (() -> Unit)?,
    onReconnect: (DeviceRecord) -> Unit,
) {
    var removing by remember { mutableStateOf(false) }
    var resyncing by remember { mutableStateOf(false) }
    var hostChange by remember { mutableStateOf<HostChange?>(null) }
    var noticesFor by remember { mutableStateOf<NoticeSheetKey?>(null) }
    val res = LocalContext.current.resources
    val live = !detail.isInternal && !detail.archived

    fun enabled(action: SourceDetailAction) = detail.running == null || detail.running == action

    fun outcome(vararg actions: SourceDetailAction): ActionOutcome? = detail.result?.takeIf { it.action in actions }?.let { result ->
        result.error?.let { ActionOutcome(it, failed = true) } ?: result.note?.let { ActionOutcome(it.text(res), failed = it.failed) }
    }

    val answers: @Composable (NoticeGroup, NoticeUi) -> Unit = { group, notice ->
        WaitingAnswers(
            notice.answers,
            enabled = detail.running == null,
            running = detail.running == SourceDetailAction.Waiting,
            failure = outcome(SourceDetailAction.Waiting)?.text,
            onAnswer = { answer -> group.deviceId?.let { onAnswerWaiting(it, answer) } },
        )
    }

    SourcePageColumn(modifier) {
        SourceDetailHeader(detail)
        detail.reconnects.forEach { ReconnectProblem(it, detail.label, onReconnect) }
        SourceProblem(detail, onSignInAgain.takeIf { detail.needsSignIn }, answers, onOpenNotices = { noticesFor = NoticeSheetKey.All })
        ContentPassGroup(
            detail,
            enabled = detail.running == null,
            outcome(SourceDetailAction.StopContentPass, SourceDetailAction.RetryContentPass),
            onStopContentPass,
            onRetryContentPass,
        )

        RowGroup(outcome = outcome(SourceDetailAction.Sync)) {
            if (live && detail.admin.canSync) {
                action(
                    text(R.string.source_detail_sync_now),
                    icon = Icons.Outlined.Sync,
                    enabled = !detail.paused && enabled(SourceDetailAction.Sync),
                    running = detail.running == SourceDetailAction.Sync,
                    onClick = onSyncNow,
                )
            }
            link(text(R.string.source_detail_recent_items), icon = Icons.Outlined.Description, onClick = onOpenRecent)
        }
        if (!detail.isInternal) {
            RowGroup(outcome = outcome(SourceDetailAction.Pause, SourceDetailAction.Resync)) {
                if (detail.admin.capturesPages) {
                    link(text(R.string.source_admin_capture_menu), icon = Icons.Outlined.Public, onClick = onOpenPageCapture)
                }
                if (detail.settingsAvailable) {
                    link(text(R.string.source_detail_settings), icon = Icons.Outlined.Tune, onClick = onOpenSourceSettings)
                } else if (detail.setup.coversSettings) {
                    link(text(R.string.source_detail_settings), icon = Icons.Outlined.Tune, onClick = onSetUp)
                }
                if (live) {
                    action(
                        text(if (detail.paused) R.string.source_detail_resume else R.string.source_detail_pause),
                        caption = if (detail.paused) null else text(R.string.source_detail_pause_caption),
                        icon = if (detail.paused) Icons.Outlined.PlayCircle else Icons.Outlined.PauseCircle,
                        enabled = enabled(SourceDetailAction.Pause),
                        running = detail.running == SourceDetailAction.Pause,
                        onClick = onTogglePause,
                    )
                }
                if (live && onSignInAgain != null && !detail.needsSignIn) {
                    action(
                        text(R.string.add_source_sign_in_again),
                        icon = Icons.Outlined.Key,
                        enabled = detail.running == null,
                        onClick = onSignInAgain,
                    )
                }
                if (live && detail.resync != ResyncOffer.Unavailable) {
                    action(
                        text(R.string.source_detail_resync),
                        icon = Icons.Outlined.RestartAlt,
                        enabled = enabled(SourceDetailAction.Resync),
                        running = detail.running == SourceDetailAction.Resync,
                        onClick = { resyncing = true },
                    )
                }
                if (detail.admin.historyImport != null) {
                    action(
                        text(R.string.source_admin_import_menu),
                        icon = Icons.Outlined.History,
                        value = if (importRunning) text(R.string.source_detail_importing) else null,
                        onClick = onImportHistory,
                    )
                }
            }
            HostGroup(
                detail,
                outcome = outcome(SourceDetailAction.Hosts),
                onOpenNotices = { noticesFor = NoticeSheetKey.Device(it) },
                onChange = { hostChange = it },
                onSetUp = onSetUp,
            )
        }
        RowGroup {
            if (detail.setup.next == NextSetup.Account) link(text(NextSetup.Account.label), icon = Icons.Outlined.Add, onClick = onSetUp)
            link(text(R.string.source_detail_about), icon = Icons.Outlined.Info, onClick = onOpenAbout)
        }
        if (!detail.isInternal) {
            val removal = outcome(SourceDetailAction.Remove)
            RowGroup(outcome = removal, footer = if (removal == null) stringResource(R.string.source_detail_remove_footer) else null) {
                action(
                    text(R.string.source_detail_remove),
                    icon = Icons.Outlined.Delete,
                    danger = true,
                    enabled = enabled(SourceDetailAction.Remove),
                    running = detail.running == SourceDetailAction.Remove,
                    onClick = { removing = true },
                )
            }
        }
    }

    if (removing) {
        GroupedSheet(onDismiss = { removing = false }) {
            RemoveSourceSheetBody(onConfirm = { removing = false; onRemove() }, onCancel = { removing = false })
        }
    }
    if (resyncing) {
        when (val offer = detail.resync) {
            is ResyncOffer.Choice -> ResyncSheet(
                sourceName = detail.label,
                offer = offer,
                brainNote = detail.resyncBrainNote,
                onConfirm = { resyncing = false; onResync(it) },
                onDismiss = { resyncing = false },
                members = ResyncMembers(detail.admin.members, detail.admin.memberModes),
                contents = detail.resyncContents,
            )
            ResyncOffer.WipeOnly -> ConfirmDialog(
                title = ResyncCopy.WIPE_ONLY_TITLE,
                body = ResyncCopy.WIPE_ONLY_BODY,
                confirmLabel = ResyncCopy.WIPE_ONLY_CONFIRM,
                onConfirm = { resyncing = false; onResync(ResyncRequest(ResyncMode.FROM_SCRATCH)) },
                onDismiss = { resyncing = false },
            )
            ResyncOffer.Unavailable -> Unit
        }
    }
    hostChange?.let { change ->
        HostChangeSheet(
            change = change,
            sourceName = detail.label,
            admin = detail.admin,
            onConfirm = { device -> hostChange = null; onChangeHost(change, device.id) },
            onDismiss = { hostChange = null },
        )
    }
    val groups = noticeGroups(detail, noticesFor)
    if (groups.isNotEmpty()) {
        NoticeSheet(
            title = detail.label,
            groups = groups,
            onDismiss = { noticesFor = null },
            deviceHeadings = groups.size > 1 || groups.any { group -> group.notices.any(group::canAnswer) },
            answers = answers,
        )
    }
}

/** Whose notices the open sheet lists: one host device, or all of them. */
private sealed interface NoticeSheetKey {
    data object All : NoticeSheetKey
    data class Device(val id: String) : NoticeSheetKey
}

/**
 * The notices of [key], read from the current [detail] so a live update shows the latest ones. All of them leave out what
 * a device to pair again last said, which is out of date.
 */
private fun noticeGroups(detail: SourceDetailUi, key: NoticeSheetKey?): List<NoticeGroup> {
    val lost = detail.reconnects.map { it.id }
    val hosts = detail.hostDevices.filter { (key is NoticeSheetKey.All && it.id !in lost) || (key as? NoticeSheetKey.Device)?.id == it.id }
        .map { NoticeGroup(hostDeviceLabel(it), it.notices, deviceId = it.id) }
    val unattributed = if (key is NoticeSheetKey.All) listOf(NoticeGroup(null, detail.notices)) else emptyList()
    return (unattributed + hosts).filter { it.notices.isNotEmpty() }
}

private fun hostDeviceLabel(device: SourceHostDeviceUi): String = device.name ?: shortDeviceId(device.id)

// MARK: - Header

/** A source's icon, name and account, and how it is doing. */
@Composable
private fun SourceDetailHeader(detail: SourceDetailUi) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth().padding(horizontal = OmSpacing.xs), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            SourceIcon(detail.icon, size = 48.dp)
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    detail.label,
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = c.textPrimary,
                    modifier = Modifier.semantics { heading() },
                )
                if (detail.accountId != "local" && !detail.isInternal) {
                    Text(detail.accountId, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
                }
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            if (detail.reconnects.isNotEmpty()) {
                StatusLine(stringResource(R.string.source_state_needs_reconnecting), c.warning)
            } else {
                StatusLine(sourceStatusText(detail.syncState, detail.paused, detail.lastSyncAt), c.pill(detail.syncState, detail.paused).foreground)
            }
            if (detail.syncState == "syncing" &&
                (detail.progressPercent != null || detail.progressDone != null || detail.progressMessage != null)
            ) {
                SyncProgressIndicator(
                    label = detail.progressMessage,
                    processed = detail.progressDone ?: 0,
                    total = detail.progressTotal,
                    fraction = detail.progressPercent?.let { (it / 100.0).toFloat() },
                )
            }
            detail.percentIndexed?.takeIf { it < 100 }?.let {
                Text(
                    stringResource(R.string.source_detail_searchable, it.toInt()),
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textSecondary,
                )
            }
        }
    }
}

// MARK: - Problem

/** A device whose access is gone, and the way to pair it again. */
@Composable
private fun ReconnectProblem(device: DeviceRecord, source: String, onReconnect: (DeviceRecord) -> Unit) {
    val name = device.name.ifBlank { shortDeviceId(device.id) }
    val notice = NoticeUi(
        NoticeSeverity.WARNING,
        stringResource(R.string.source_reconnect, name),
        detail = stringResource(R.string.source_reconnect_body, source),
    )
    RowGroup {
        row { ProblemText(notice, null, stringResource(R.string.source_reconnect_device), { onReconnect(device) }) {} }
    }
}

/** What keeps a source from working, and the way to fix it, first on its page. */
@Composable
private fun SourceProblem(
    detail: SourceDetailUi,
    onSignInAgain: (() -> Unit)?,
    answers: @Composable (NoticeGroup, NoticeUi) -> Unit,
    onOpenNotices: () -> Unit,
) {
    val groups = noticeGroups(detail, NoticeSheetKey.All)
    val all = groups.flatMap { group -> group.notices.map { group to it } }
    val severity = worstSeverity(all.map { it.second })
    val (group, notice) = all.firstOrNull { it.second.severity == severity } ?: return
    RowGroup {
        val answerable = group.canAnswer(notice)
        row {
            // An answer is about one device, so that device is always named.
            ProblemText(
                notice,
                group.deviceLabel.takeIf { groups.size > 1 || detail.reconnects.isNotEmpty() || answerable },
                stringResource(R.string.add_source_sign_in_again),
                onSignInAgain,
            ) { if (answerable) answers(group, notice) }
        }
        when {
            all.size > 1 -> action(text(R.string.source_detail_show_notices, all.size), onClick = onOpenNotices)
            !answerable && notice.steps.isNotEmpty() -> action(text(R.string.source_detail_show_steps), onClick = onOpenNotices)
        }
    }
}

@Composable
private fun ProblemText(notice: NoticeUi, device: String?, fix: String, onFix: (() -> Unit)?, answers: @Composable () -> Unit) {
    val c = OmTheme.colors
    GroupedContent {
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.md), modifier = Modifier.semantics(mergeDescendants = true) {}) {
            val (icon, tint) = severityGlyph(notice.severity)
            Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.padding(top = 2.dp).size(20.dp))
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(notice.title, style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
                device?.let { Text(stringResource(R.string.source_detail_on_device, it), style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
                notice.detail?.takeIf(String::isNotBlank)?.let {
                    Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary, maxLines = 6, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        onFix?.let {
            GroupedConfirmButton(
                SheetConfirm(fix, onConfirm = it),
                Modifier.fillMaxWidth().padding(top = OmSpacing.xs),
            )
        }
        answers()
    }
}

/** The answers a notice offers about a device that stopped reporting. The buttons that were pressed show how it went. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun WaitingAnswers(answers: List<NoticeAnswer>, enabled: Boolean, running: Boolean, failure: String?, onAnswer: (NoticeAnswer) -> Unit) {
    val c = OmTheme.colors
    var given by remember { mutableStateOf<NoticeAnswer?>(null) }
    Column {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            answers.forEach { answer ->
                OutlinedButton(
                    onClick = { given = answer; onAnswer(answer) },
                    enabled = enabled,
                    border = BorderStroke(1.dp, c.border),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = c.accent),
                ) {
                    if (running && given == answer) {
                        CircularProgressIndicator(Modifier.padding(end = OmSpacing.sm).size(16.dp), strokeWidth = 2.dp, color = c.accent)
                    }
                    Text(stringResource(answer.label))
                }
            }
        }
        failure?.takeIf { given != null }?.let { GroupedOutcome(it, failed = true) }
    }
}

private val NoticeAnswer.label: Int
    get() = when (this) {
        NoticeAnswer.KEEP_WAITING -> R.string.source_waiting_keep
        NoticeAnswer.WAIT_AGAIN -> R.string.source_waiting_again
        NoticeAnswer.STOP_WAITING -> R.string.source_waiting_stop
    }

// MARK: - Devices

/** The devices that read the source and what each is doing, with what changes them. */
@Composable
private fun HostGroup(detail: SourceDetailUi, outcome: ActionOutcome?, onOpenNotices: (String) -> Unit, onChange: (HostChange) -> Unit, onSetUp: () -> Unit) {
    val changes = detail.admin.hostChanges.filterNot { it == HostChange.Join && detail.setup.coversJoin }
    val addsDevice = detail.setup.next == NextSetup.Device
    if (changes.isEmpty() && !addsDevice && detail.hostDevices.size < 2) return
    val running = detail.running == SourceDetailAction.Hosts
    RowGroup(
        header = stringResource(if (detail.archived) R.string.source_detail_data_from else R.string.source_detail_devices),
        outcome = outcome,
    ) {
        detail.hostDevices.forEach { device -> row { HostRow(device) { onOpenNotices(device.id) } } }
        if (addsDevice) link(text(NextSetup.Device.label), onClick = onSetUp)
        changes.forEach { change ->
            action(text(change.menu), enabled = detail.running == null, running = running && change == changes.first()) { onChange(change) }
        }
    }
}

@Composable
private fun HostRow(device: SourceHostDeviceUi, onOpenNotices: () -> Unit) {
    val c = OmTheme.colors
    GroupedRow(
        hostDeviceLabel(device),
        caption = device.state?.let { memberStateLabel(LocalContext.current.resources, it, device.lastSyncAt) },
        captionColor = when (device.state) {
            MemberState.NeedsReconnecting, MemberState.NeedsSignIn, MemberState.Error -> c.danger
            MemberState.Syncing -> c.accent
            else -> c.textSecondary
        },
        trailing = { NoticeButton(device.notices, target = hostDeviceLabel(device), onOpen = onOpenNotices) },
    )
}

// MARK: - Confirmations

/** Asks before a source and all its data are removed. */
@Composable
internal fun RemoveSourceSheetBody(onConfirm: () -> Unit, onCancel: () -> Unit) = GroupedSheetBody(
    title = stringResource(R.string.source_departure_remove_title),
    detail = stringResource(R.string.source_departure_remove_body),
    cancelTitle = stringResource(R.string.source_admin_cancel),
    onCancel = onCancel,
    confirm = SheetConfirm(stringResource(R.string.source_departure_remove_confirm), danger = true, onConfirm = onConfirm),
) {
    ConsequenceDetails(stringResource(R.string.source_departure_remove_details))
}

/** The rarer consequences of a change, folded until asked for. */
@Composable
internal fun ConsequenceDetails(text: String) = FoldedGroup(stringResource(R.string.source_admin_details)) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textSecondary)
}

@Composable
internal fun ConfirmDialog(
    title: String,
    body: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = { Text(title, color = c.textPrimary) },
        text = { Text(body, color = c.textSecondary) },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text(confirmLabel, color = c.danger) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.source_admin_cancel), color = c.textSecondary) }
        },
    )
}

// MARK: - Previews

private fun sampleSynced() = SourceDetailUi(
    sourceId = "apple-notes:user@example.com", label = "Apple Notes", accountId = "user@example.com",
    icon = SourceIconModel(fallbackInitial = "N"), type = "apple-notes",
    hostDevices = listOf(SourceHostDeviceUi("dev-host-0001", "studio-desktop")),
    syncState = "synced", lastSyncAt = "2026-01-06T09:00:00Z",
    percentIndexed = 100.0, progressPercent = null, progressMessage = null,
)

private fun sampleMultipleHosts() = SourceDetailUi(
    sourceId = "agent-sessions:local", label = "Agent Sessions", accountId = "local",
    icon = SourceIconModel(fallbackInitial = "A"), type = "agent-sessions",
    hostDevices = listOf(
        SourceHostDeviceUi(
            "dev-studio", "studio-mac",
            notices = listOf(NoticeUi(NoticeSeverity.INFO, "Only recent history is reachable")),
        ),
        SourceHostDeviceUi(
            "dev-laptop", "travel-laptop",
            notices = listOf(
                NoticeUi(NoticeSeverity.WARNING, "One folder could not be read"),
                NoticeUi(NoticeSeverity.INFO, "Some items were restored here"),
            ),
        ),
        SourceHostDeviceUi("dev-server", "home-server"),
    ),
    syncState = "synced", lastSyncAt = "2026-01-06T09:00:00Z",
    percentIndexed = 100.0, progressPercent = null, progressMessage = null,
)

private fun sampleSyncing() = SourceDetailUi(
    sourceId = "gmail:user@example.com", label = "Gmail", accountId = "user@example.com",
    icon = SourceIconModel(fallbackInitial = "G"), type = "gmail",
    hostDevices = listOf(SourceHostDeviceUi("dev-host-0001", "studio-desktop")),
    syncState = "syncing", lastSyncAt = "2026-01-06T08:57:00Z",
    percentIndexed = 100.0, progressPercent = 48.0, progressMessage = "Page 6 of 12",
    unit = "emails", progressTotal = 500, progressDone = 240,
)

private fun sampleError() = SourceDetailUi(
    sourceId = "whatsapp-messages:+15550100000", label = "WhatsApp", accountId = "+15550100000",
    icon = SourceIconModel(fallbackInitial = "W"), type = "whatsapp-messages",
    hostDevices = listOf(
        SourceHostDeviceUi(
            "dev-host-0001", "studio-mac",
            notices = listOf(
                NoticeUi(
                    NoticeSeverity.ERROR, "The last sync failed",
                    detail = "The connection was refused.",
                    steps = listOf("Check that the app is running.", "Sync again."),
                    since = "2026-01-05T12:00:00Z",
                ),
            ),
        ),
    ),
    syncState = "error", lastSyncAt = "2026-01-06T08:00:00Z",
    percentIndexed = null, progressPercent = null, progressMessage = null,
)

@Preview(name = "Source detail · synced · dark")
@Composable
private fun SourceDetailSyncedDark() {
    OmnesisTheme(darkTheme = true) {
        SourceDetailContent(state = Loadable.Content(sampleSynced()), onBack = {}, onRetry = {}, onOpenRecent = {})
    }
}

@Preview(name = "Source detail · multiple hosts · dark")
@Composable
private fun SourceDetailMultipleHostsDark() {
    OmnesisTheme(darkTheme = true) {
        SourceDetailContent(state = Loadable.Content(sampleMultipleHosts()), onBack = {}, onRetry = {}, onOpenRecent = {})
    }
}

@Preview(name = "Source detail · syncing · dark")
@Composable
private fun SourceDetailSyncingDark() {
    OmnesisTheme(darkTheme = true) {
        SourceDetailContent(state = Loadable.Content(sampleSyncing()), onBack = {}, onRetry = {}, onOpenRecent = {})
    }
}

@Preview(name = "Source detail · error · dark")
@Composable
private fun SourceDetailErrorDark() {
    OmnesisTheme(darkTheme = true) {
        SourceDetailContent(state = Loadable.Content(sampleError()), onBack = {}, onRetry = {}, onOpenRecent = {})
    }
}

@Preview(name = "Source detail · synced · light")
@Composable
private fun SourceDetailSyncedLight() {
    OmnesisTheme(darkTheme = false) {
        SourceDetailContent(state = Loadable.Content(sampleSynced()), onBack = {}, onRetry = {}, onOpenRecent = {})
    }
}
