// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.transport.dto.*
import dev.omnesis.android.ui.privacy.LocalAgentLogos

/**
 * The Access page and the pages it opens over itself: the connect guide, one connection, and the choice of an
 * integration's level. [onReview] opens a waiting request, or the entry of a code when it is given none, and
 * comes back to the page that asked.
 */
@Composable
fun AccessHomeScreen(onClose: () -> Unit, onReview: (String?) -> Unit, onOpenApprovalHook: () -> Unit, vm: AccessManagementViewModel = hiltViewModel()) {
    val connecting = hiltViewModel<AgentConnectViewModel>()
    val managing = hiltViewModel<AccessConnectionViewModel>()
    val logos by vm.logos.collectAsStateWithLifecycle()
    val state by vm.state.collectAsStateWithLifecycle()
    val guide by connecting.state.collectAsStateWithLifecycle()
    val connection by managing.state.collectAsStateWithLifecycle()
    LaunchedEffect(vm, state.overview, guide?.guide) { vm.ensureLogos(guide?.setups.orEmpty().map { it.name }) }
    // What a page over this one changed shows once it closes.
    LaunchedEffect(vm, guide == null, connection == null) { if (guide == null && connection == null) vm.refresh() }
    CompositionLocalProvider(LocalAgentLogos provides logos) {
        val openGuide = guide
        val openConnection = connection
        when {
            openGuide != null -> AgentConnectScreen(openGuide, connecting, onClose = connecting::close, onReview = onReview)
            openConnection != null -> AccessConnectionScreen(openConnection, managing, onClose = managing::close)
            else -> AccessLevelsScreen(state, vm, onClose, onConnect = connecting::open, onConnection = { id -> state.overview?.let { managing.open(id, it, state.hosts) } }, onOpenApprovalHook)
        }
    }
}

@Composable
private fun AccessLevelsScreen(state: AccessManagementState, vm: AccessManagementViewModel, onClose: () -> Unit, onConnect: () -> Unit, onConnection: (String) -> Unit, onOpenApprovalHook: () -> Unit) {
    val gateway = remember(vm) { vm.scopeGateway }
    val ownerActions by vm.ownerActions.collectAsStateWithLifecycle()
    var integration by remember { mutableStateOf<IntegrationLevelTarget?>(null) }
    BackHandler { if (state.draft != null) vm.closeEditor() else onClose() }
    AccessHomeContent(state, gateway, onClose = { if (state.draft != null) vm.closeEditor() else onClose() },
        onConnect = onConnect, onEdit = vm::edit, onUpdate = vm::update, onSave = vm::save, onDelete = vm::delete,
        onDismissDeleteError = vm::dismissDeleteError, onShowPolicy = vm::showPolicy, onDismissPolicy = vm::dismissPolicy,
        onReload = { vm.refresh(state.draft != null) }, iconFor = vm::sourceIcon, nameFor = vm::sourceName,
        onConnection = onConnection, onIntegration = if (ownerActions) { target -> integration = target } else null, onOpenApprovalHook = onOpenApprovalHook)
    integration?.let { IntegrationLevelDialog(it, onClose = { integration = null }, onSaved = vm::refresh) }
}

/**
 * The Access page: every access level with the connections that use it nested under it. The top-right
 * menu adds a level or connects an agent; a tap on a level edits it and a long press offers its deletion.
 * A tap on a connection opens its page, and one on an integration the choice of its level where [onIntegration]
 * is given. The approval hook, which concerns every assistant, comes last. [menuOpen] opens the page with that menu showing.
 */
@Composable
internal fun AccessHomeContent(
    state: AccessManagementState, gateway: FilterEditorGateway, onClose: () -> Unit,
    onConnect: () -> Unit = {}, onEdit: (AccessLevelSummary?) -> Unit = {},
    onUpdate: (AccessLevelDraft) -> Unit = {}, onSave: () -> Unit = {}, onReload: () -> Unit = {},
    onDelete: (AccessLevelSummary) -> Unit = {}, onDismissDeleteError: () -> Unit = {},
    onShowPolicy: (String) -> Unit = {}, onDismissPolicy: () -> Unit = {},
    iconFor: (String) -> SourceIconModel = { SourceIconModel(fallbackInitial = it.take(1)) },
    nameFor: (String) -> String? = { null }, menuOpen: Boolean = false,
    onConnection: (String) -> Unit = {}, onIntegration: ((IntegrationLevelTarget) -> Unit)? = null,
    onOpenApprovalHook: () -> Unit = {}, now: Long = System.currentTimeMillis(),
) {
    if (state.draft != null && state.overview != null) {
        AccessLevelEditor(state, gateway, iconFor, nameFor, onUpdate, onSave, onClose, onReload, readPolicy = onShowPolicy)
        state.policyPreview?.let { AccessPolicySheet(it, onDismissPolicy) }
        return
    }
    val colors = AccessUi.colors
    val overview = state.overview
    // The level a long press chose to delete: confirmed when nothing uses it, refused with the reason otherwise.
    var deleting by remember { mutableStateOf<AccessLevelSummary?>(null) }
    Column(Modifier.fillMaxSize().background(colors.background)) {
        AccessTopBar(stringResource(R.string.access_home_title), stringResource(R.string.access_action_back), onClose) { AccessHomeMenu(menuOpen, enabled = overview != null && !state.loading, onNewLevel = { onEdit(null) }, onConnect = onConnect) }
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(horizontal = AccessUi.Inset).padding(top = 12.dp, bottom = 24.dp)) {
            if (state.loading || state.refreshing) {
                if (overview == null && !state.deleting) {
                    LoadingRows(style = LoadingStyle.Cards, label = stringResource(R.string.access_state_loading))
                } else {
                    AccessProgressLine(stringResource(if (state.deleting) R.string.access_state_deleting else R.string.access_state_loading))
                }
                AccessGap(16.dp)
            }
            state.error?.let { message ->
                AccessNotice(message, error = true)
                AccessTextAction(stringResource(R.string.access_action_try_again), onClick = onReload)
                AccessGap(8.dp)
            }
            if (overview != null) {
                if (overview.levels.isEmpty()) {
                    Text(stringResource(R.string.access_home_empty), style = AccessType.Subtitle, color = colors.secondary)
                    AccessGap(12.dp)
                    AccessSecondaryButton(stringResource(R.string.access_home_connect_agent), onClick = onConnect)
                }
                // Levels are listed by name, whatever their case.
                overview.levels.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name }).forEachIndexed { index, level ->
                    if (index > 0) { AccessGap(20.dp); AccessDivider(); AccessGap(8.dp) }
                    AccessLevelGroup(level, state.usersOf(level, overview), level.connections(overview, now), now, enabled = !state.loading, edit = { onEdit(level) }, delete = { deleting = level }, onConnection, onIntegration)
                }
                val others = unlistedConnections(overview, now)
                if (others.isNotEmpty()) {
                    AccessGap(AccessUi.SectionGap)
                    AccessSectionHeading(stringResource(R.string.access_home_other_connections))
                    others.forEach { AccessConnectionRow(it, now) { onConnection(it.id) } }
                }
                if (overview.levels.isNotEmpty()) {
                    AccessGap(AccessUi.SectionGap)
                    Text(stringResource(R.string.access_home_delete_hint), style = AccessType.Small, color = colors.muted)
                }
                AccessGap(20.dp)
                AccessDivider()
                ApprovalHookRow(onOpenApprovalHook)
            }
        }
    }
    deleting?.let { level ->
        val users = overview?.let { state.usersOf(level, it) }
        val blocker = users?.deletionBlocker ?: if ((users?.hostUses ?: 0) > 0) stringResource(R.string.access_home_host_blocks_delete) else null
        if (blocker != null) AccessDeleteRefusedDialog(blocker, inUse = true) { deleting = null }
        else AccessDialog(title = stringResource(R.string.access_home_delete_title, level.name), body = stringResource(R.string.access_home_delete_body),
            confirm = stringResource(R.string.access_action_delete), dismiss = stringResource(R.string.access_action_cancel), destructive = true,
            onConfirm = { deleting = null; onDelete(level) }, onDismiss = { deleting = null })
    }
    if (deleting == null) state.deleteError?.let { AccessDeleteRefusedDialog(it, inUse = it == ACCESS_LEVEL_IN_USE_HINT, onDismissDeleteError) }
}

/** Opens the service that decides pending approvals for the owner. */
@Composable
private fun ApprovalHookRow(open: () -> Unit) {
    val colors = AccessUi.colors
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = open).heightIn(min = 48.dp).padding(vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(stringResource(R.string.approval_hook_title), style = AccessType.Subtitle, color = colors.primary)
            Text(stringResource(R.string.approval_hook_summary), style = AccessType.Small, color = colors.muted)
        }
        AccessChevron()
    }
}

/** The page's menu behind "⋯": the two things the page can start. */
@Composable
private fun AccessHomeMenu(initiallyOpen: Boolean, enabled: Boolean, onNewLevel: () -> Unit, onConnect: () -> Unit) {
    val colors = AccessUi.colors
    var open by remember { mutableStateOf(initiallyOpen) }
    val moreActions = stringResource(R.string.access_home_more_actions)
    Box {
        Box(Modifier.size(44.dp).clickable(enabled = enabled, role = Role.Button) { open = true }.semantics { contentDescription = moreActions }, contentAlignment = Alignment.CenterEnd) {
            Icon(Icons.Outlined.MoreHoriz, contentDescription = null, tint = if (enabled) colors.accent else colors.muted, modifier = Modifier.size(24.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(text = { Text(stringResource(R.string.access_level_new), style = AccessType.RowAction) }, leadingIcon = { Icon(Icons.Outlined.Add, contentDescription = null) }, onClick = { open = false; onNewLevel() })
            DropdownMenuItem(text = { Text(stringResource(R.string.access_home_connect_agent), style = AccessType.RowAction) }, leadingIcon = { Icon(Icons.Outlined.Link, contentDescription = null) }, onClick = { open = false; onConnect() })
        }
    }
}

/** A deletion that did not go ahead: a level still [inUse] says what to move first, any other refusal says what failed. */
@Composable
private fun AccessDeleteRefusedDialog(message: String, inUse: Boolean, dismiss: () -> Unit) {
    AccessDialog(title = stringResource(if (inUse) R.string.access_home_delete_in_use_title else R.string.access_home_delete_failed_title), body = message, confirm = stringResource(R.string.access_action_ok), onConfirm = dismiss, onDismiss = dismiss)
}

/** One level: its name and capability pills, then the connections and integrations that use it. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun AccessLevelGroup(
    level: AccessLevelSummary, users: AccessLevelUsers, connections: List<AccessConnectionDetail>, now: Long, enabled: Boolean,
    edit: () -> Unit, delete: () -> Unit, onConnection: (String) -> Unit, onIntegration: ((IntegrationLevelTarget) -> Unit)?,
) {
    val colors = AccessUi.colors
    Row(Modifier.fillMaxWidth().combinedClickable(enabled = enabled, role = Role.Button, onClickLabel = stringResource(R.string.access_action_change), onLongClickLabel = stringResource(R.string.access_action_delete), onLongClick = delete, onClick = edit).padding(vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(level.name, style = AccessType.Heading, color = colors.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            AccessCapabilityPills(AccessCapabilityHoldings.of(level.rules))
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = colors.muted, modifier = Modifier.size(22.dp))
    }
    // The level's users hang from a rule that ties them to the level above.
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).padding(start = 2.dp, top = 4.dp)) {
        Box(Modifier.width(2.dp).fillMaxHeight().background(colors.divider))
        Column(Modifier.weight(1f).padding(start = 14.dp, top = 6.dp, bottom = 6.dp)) {
            if (connections.isEmpty() && level.devices.isEmpty()) Text(
                if (users.connectionCount == 0 && users.hostUses > 0) stringResource(R.string.access_home_host_uses, users.hostUses.toString()) else connectionCountText(users.connectionCount),
                style = AccessType.RowSecondary, color = colors.muted, modifier = Modifier.padding(vertical = 4.dp),
            )
            connections.forEach { AccessConnectionRow(it, now) { onConnection(it.id) } }
            level.devices.forEach { device ->
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 44.dp).then(if (onIntegration == null) Modifier else Modifier.clickable(role = Role.Button) { onIntegration(IntegrationLevelTarget(device.id, device.name, level.id)) }),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AccessConnectionName(device.name, integration = true, Modifier.weight(1f))
                    if (onIntegration != null) AccessChevron()
                }
            }
        }
    }
}

/** One connection: the logo of the app it signed in from, its name, when it was last used, and whether it is live. */
@Composable
private fun AccessConnectionRow(connection: AccessConnectionDetail, now: Long, open: () -> Unit) {
    val colors = AccessUi.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable(role = Role.Button, onClick = open).padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        AccessAgentLogo(connection.clientName, 22.dp)
        Column(Modifier.weight(1f)) {
            AccessConnectionName(connection.name, integration = false)
            val facts = listOfNotNull(connection.clientName?.takeIf { it != connection.name }, lastUsedLabel(connection.lastUsedAt, now))
            Text(facts.joinToString(" · "), style = AccessType.Small, color = colors.secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        connection.state.label?.let { AccessPill(stringResource(it), if (connection.state == AccessConnectionDetail.State.PENDING) AccessPillTone.NEUTRAL else AccessPillTone.DANGER) }
        AccessChevron()
    }
}
