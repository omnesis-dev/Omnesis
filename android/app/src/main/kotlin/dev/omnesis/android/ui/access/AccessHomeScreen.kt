// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Power
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.*
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.RereadWhileShown
import dev.omnesis.android.ui.privacy.LocalAgentLogos
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.WaitingRow

/**
 * The Access page and the pages it opens over itself: the connect guide, one connection, and the choice of an
 * integration's level. [onReview] opens a waiting request, or the entry of a code when it is given none, and
 * comes back to the page that asked.
 */
@Composable
fun AccessHomeScreen(
    onClose: () -> Unit, onReview: (String?) -> Unit, onOpenApprovalHook: () -> Unit, onOpenConnectivity: () -> Unit,
    onOpenPolicy: (familyId: String, name: String?) -> Unit,
    vm: AccessManagementViewModel = hiltViewModel(),
) {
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
            openGuide != null -> AgentConnectScreen(openGuide, connecting, onClose = connecting::close, onReview = onReview, onConnectivity = onOpenConnectivity)
            openConnection != null -> AccessConnectionScreen(openConnection, managing, onClose = managing::close, onOpenPolicy = onOpenPolicy)
            else -> AccessLevelsScreen(state, vm, onClose, onConnect = connecting::open, onConnection = { id -> state.overview?.let { managing.open(id, it, state.hosts) } }, onOpenApprovalHook)
        }
    }
}

@Composable
private fun AccessLevelsScreen(state: AccessManagementState, vm: AccessManagementViewModel, onClose: () -> Unit, onConnect: () -> Unit, onConnection: (String) -> Unit, onOpenApprovalHook: () -> Unit) {
    val gateway = remember(vm) { vm.scopeGateway }
    val ownerActions by vm.ownerActions.collectAsStateWithLifecycle()
    var integration by remember { mutableStateOf<IntegrationLevelTarget?>(null) }
    RereadWhileShown(state.draft?.expectedRevision != null && !state.conflict) { vm.checkDraft() }
    BackHandler { if (state.draft != null) vm.closeEditor() else onClose() }
    AccessHomeContent(state, gateway, onClose = { if (state.draft != null) vm.closeEditor() else onClose() },
        onConnect = onConnect, onEdit = vm::edit, onUpdate = vm::update, onSave = vm::save, onDelete = vm::delete,
        onDismissDeleteError = vm::dismissDeleteError, onShowPolicy = vm::showPolicy, onDismissPolicy = vm::dismissPolicy,
        onReload = { vm.refresh(state.draft != null) }, iconFor = vm::sourceIcon, nameFor = vm::sourceName,
        onConnection = onConnection, onIntegration = if (ownerActions) { target -> integration = target } else null, onOpenApprovalHook = onOpenApprovalHook)
    integration?.let { IntegrationLevelDialog(it, onClose = { integration = null }, onSaved = vm::refresh) }
}

/**
 * The Access page: every access level with the connections that use it under it. A level's row opens its page, where
 * it can also be deleted; a connection's row opens the connection's, and an integration's the choice of its level
 * where [onIntegration] is given. The approval hook, which concerns every assistant, comes last. [menuOpen] opens the
 * page with its menu showing.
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
    val overview = state.overview
    // The level the owner asked to delete: confirmed when nothing uses it, refused with the reason otherwise.
    var deleting by remember { mutableStateOf<AccessLevelSummary?>(null) }
    if (state.draft != null && overview != null) {
        val saved = overview.levels.firstOrNull { it.id == state.draft.id }
        AccessLevelEditor(state, gateway, iconFor, nameFor, onUpdate, onSave, onClose, onReload, readPolicy = onShowPolicy, delete = saved?.let { { deleting = it } })
        state.policyPreview?.let { AccessPolicySheet(it, onDismissPolicy) }
    } else {
        GatewaySettingsPage(
            stringResource(R.string.access_home_title), onClose,
            actions = { AccessHomeMenu(menuOpen, enabled = overview != null && !state.loading, onNewLevel = { onEdit(null) }, onConnect = onConnect) },
        ) {
            if (state.deleting) GroupedSection { WaitingRow(stringResource(R.string.access_state_deleting)) }
            state.error?.let { message ->
                GroupedSection {
                    NoteRow(message, Tone.DANGER)
                    ActionRow(stringResource(R.string.access_action_try_again), onClick = onReload)
                }
            }
            if (overview == null) {
                if (state.error == null) LoadingRows(style = LoadingStyle.Cards, label = stringResource(R.string.access_state_loading))
            } else {
                AccessLevels(state, overview, now, onConnect, onEdit, onConnection, onIntegration)
                GroupedSection { LinkRow(stringResource(R.string.approval_hook_title), stringResource(R.string.approval_hook_summary), onClick = onOpenApprovalHook) }
            }
        }
    }
    deleting?.let { level ->
        val users = overview?.let { state.usersOf(level, it) }
        val blocker = users?.deletionBlocker ?: if ((users?.hostUses ?: 0) > 0) stringResource(R.string.access_home_host_blocks_delete) else null
        if (blocker != null) AccessDeleteRefusedDialog(blocker, inUse = true) { deleting = null }
        else AccessDialog(title = stringResource(R.string.access_home_delete_title, level.name), body = stringResource(R.string.access_home_delete_body),
            confirm = stringResource(R.string.access_action_delete), dismiss = stringResource(R.string.access_action_cancel), destructive = true,
            // The level's page closes, so that the list says how the deletion goes.
            onConfirm = { deleting = null; if (state.draft != null) onClose(); onDelete(level) }, onDismiss = { deleting = null })
    }
    if (deleting == null) state.deleteError?.let { AccessDeleteRefusedDialog(it, inUse = it == ACCESS_LEVEL_IN_USE_HINT, onDismissDeleteError) }
}

@Composable
private fun AccessLevels(
    state: AccessManagementState, overview: AccessOverview, now: Long, onConnect: () -> Unit, onEdit: (AccessLevelSummary) -> Unit,
    onConnection: (String) -> Unit, onIntegration: ((IntegrationLevelTarget) -> Unit)?,
) {
    if (overview.levels.isEmpty()) {
        PageHeader(stringResource(R.string.access_home_empty), detail = stringResource(R.string.access_home_empty_help))
        GroupedSection { ActionRow(stringResource(R.string.access_home_connect_agent), onClick = onConnect) }
    }
    levelsByName(overview).forEach { level ->
        AccessLevelGroup(level, state.usersOf(level, overview), level.connections(overview, now), now, enabled = !state.loading, edit = { onEdit(level) }, onConnection, onIntegration)
    }
    val others = unlistedConnections(overview, now)
    if (others.isNotEmpty()) GroupedSection(stringResource(R.string.access_home_other_connections)) {
        others.forEach { AccessConnectionRow(it, now) { onConnection(it.id) } }
    }
}

/** The page's menu behind "+": the two things the page can start. */
@Composable
private fun AccessHomeMenu(initiallyOpen: Boolean, enabled: Boolean, onNewLevel: () -> Unit, onConnect: () -> Unit) {
    val colors = OmTheme.colors
    var open by remember { mutableStateOf(initiallyOpen) }
    Box {
        IconButton(onClick = { open = true }, enabled = enabled) {
            Icon(Icons.Outlined.Add, stringResource(R.string.access_home_more_actions), tint = if (enabled) colors.accent else colors.textMuted)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = colors.bgSecondary) {
            DropdownMenuItem(text = { Text(stringResource(R.string.access_home_connect_agent)) }, leadingIcon = { Icon(Icons.Outlined.Link, contentDescription = null) }, onClick = { open = false; onConnect() })
            DropdownMenuItem(text = { Text(stringResource(R.string.access_level_new)) }, leadingIcon = { Icon(Icons.Outlined.Tune, contentDescription = null) }, onClick = { open = false; onNewLevel() })
        }
    }
}

/** A deletion that did not go ahead: a level still [inUse] says what to move first, any other refusal says what failed. */
@Composable
private fun AccessDeleteRefusedDialog(message: String, inUse: Boolean, dismiss: () -> Unit) {
    AccessDialog(title = stringResource(if (inUse) R.string.access_home_delete_in_use_title else R.string.access_home_delete_failed_title), body = message, confirm = stringResource(R.string.access_action_ok), onConfirm = dismiss, onDismiss = dismiss)
}

/** One level: its name and what it allows, then the connections and integrations that use it. */
@Composable
private fun AccessLevelGroup(
    level: AccessLevelSummary, users: AccessLevelUsers, connections: List<AccessConnectionDetail>, now: Long, enabled: Boolean,
    edit: () -> Unit, onConnection: (String) -> Unit, onIntegration: ((IntegrationLevelTarget) -> Unit)?,
) {
    val unused = when {
        connections.isNotEmpty() || level.devices.isNotEmpty() -> null
        users.connectionCount == 0 && users.hostUses > 0 -> stringResource(R.string.access_home_host_uses, users.hostUses.toString())
        else -> connectionCountText(users.connectionCount)
    }
    GroupedSection(footer = unused) {
        GroupedRow(
            level.name, titleWeight = FontWeight.SemiBold, enabled = enabled, opensPage = true,
            extra = { AccessCapabilityPills(AccessCapabilityHoldings.of(level.rules), Modifier.padding(top = 4.dp)) }, onClick = edit,
        )
        connections.forEach { AccessConnectionRow(it, now) { onConnection(it.id) } }
        level.devices.forEach { device ->
            GroupedRow(
                device.name, stringResource(R.string.access_review_integration_tag), Icons.Outlined.Power, iconColor = OmTheme.colors.textSecondary,
                titleOnOneLine = true, opensPage = onIntegration != null, onClick = onIntegration?.let { { it(IntegrationLevelTarget(device.id, device.name, level.id)) } },
            )
        }
    }
}

/** One connection: the logo of the app it signed in from, its name, whether it is live, and when it was last used. */
@Composable
private fun AccessConnectionRow(connection: AccessConnectionDetail, now: Long, open: () -> Unit) {
    val colors = OmTheme.colors
    val active = connection.state == AccessConnectionDetail.State.ACTIVE
    val facts = listOfNotNull(
        connection.state.label?.let { stringResource(it) },
        connection.clientName?.let { stringResource(R.string.access_conn_signed_in_from, it) },
        lastUsedLabel(connection.lastUsedAt, now),
    )
    GroupedRow(
        connection.name, facts.joinToString(" · "), titleColor = if (active) colors.textPrimary else colors.textSecondary,
        titleOnOneLine = true, dot = colors.success.takeIf { active }, opensPage = true, leading = { AccessAgentLogo(connection.clientName, 22.dp) }, onClick = open,
    )
}
