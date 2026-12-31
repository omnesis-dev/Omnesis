// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.*
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSwitch
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.common.ValueRow
import dev.omnesis.android.ui.settings.gateway.BarAction
import dev.omnesis.android.ui.settings.gateway.CopyRow
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.SaveAction
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.WaitingRow

/**
 * One connected agent: whether it is live, its access level, when it signed in and was last used, and what the owner
 * can do with it. Renaming, moving it and its agent host are pages of their own over this one. [removing] opens the
 * page with its removal already asked for.
 */
@Composable
internal fun AccessConnectionScreen(
    state: AccessConnectionState, actions: AccessConnectionActions, onClose: () -> Unit,
    now: Long = System.currentTimeMillis(), removing: Boolean = false, onOpenPolicy: (familyId: String, name: String?) -> Unit = { _, _ -> },
) {
    val detail = state.detail(now)
    val back = when (state.page) {
        AccessConnectionState.Page.DETAIL -> null
        AccessConnectionState.Page.CHANGE, AccessConnectionState.Page.HOOK -> AccessConnectionState.Page.HOST
        AccessConnectionState.Page.BIND -> if (state.binding != null) AccessConnectionState.Page.HOST else AccessConnectionState.Page.DETAIL
        else -> AccessConnectionState.Page.DETAIL
    }
    // A change on its way is waited for, so that what it did is always said.
    val leave = { if (!state.busy) back?.let(actions::show) ?: onClose() }
    BackHandler(onBack = leave)
    if (detail == null) {
        GatewaySettingsPage(stringResource(R.string.access_auth_review_row_connection), onClose) {
            AccessProblemGroup(state.problem ?: accessWords(R.string.access_conn_gone))
        }
        return
    }
    when (state.page) {
        AccessConnectionState.Page.DETAIL -> ConnectionPage(state, detail, actions, leave, now, removing, onOpenPolicy)
        AccessConnectionState.Page.RENAME -> RenameConnectionPage(state, detail, actions, leave)
        AccessConnectionState.Page.MOVE -> MoveConnectionPage(state, detail, actions, leave)
        AccessConnectionState.Page.HOST -> AccessHostPage(state, detail, actions, leave, now)
        AccessConnectionState.Page.CHANGE -> state.change?.let { AccessHostChangePage(state, it, actions, leave) }
        AccessConnectionState.Page.HOOK -> AccessConnectionHookPage(state, actions, leave, now)
        AccessConnectionState.Page.BIND -> AccessHostBindingPage(state, detail, actions, leave)
    }
}

/** Why the last change was not made, or what the page cannot show. Nothing when there is no [problem]. */
@Composable
internal fun AccessProblemGroup(problem: AccessWords?) {
    problem?.let { GroupedSection { NoteRow(it.text(), Tone.DANGER) } }
}

@Composable
private fun ConnectionPage(
    state: AccessConnectionState, detail: AccessConnectionDetail, actions: AccessConnectionActions, back: () -> Unit, now: Long, startRemoving: Boolean,
    openPolicy: (familyId: String, name: String?) -> Unit,
) {
    var removing by remember { mutableStateOf(startRemoving) }
    GatewaySettingsPage(stringResource(R.string.access_auth_review_row_connection), back) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            AccessAgentLogo(detail.clientName, 40.dp)
            PageHeader(detail.name, detail = detail.clientName?.let { stringResource(R.string.access_conn_signed_in_from, it) }) {
                detail.state.label?.let {
                    StatusLine(stringResource(it), if (detail.state == AccessConnectionDetail.State.PENDING) OmTheme.colors.textSecondary else OmTheme.colors.danger)
                }
            }
        }
        if (state.busy) GroupedSection { WaitingRow(stringResource(R.string.access_state_saving)) }
        AccessProblemGroup(state.problem)
        ConnectionLevel(state, detail, openPolicy) { actions.show(AccessConnectionState.Page.MOVE) }
        ConnectionFacts(detail, now)
        ConnectionActions(state, detail, actions) { removing = true }
    }
    if (removing) RemoveConnectionDialog(detail, detail.levelLeftUnused(state.hosts?.levelUses.orEmpty()), dismiss = { removing = false }) {
        removing = false
        actions.remove(it)
    }
}

@Composable
private fun ConnectionLevel(
    state: AccessConnectionState, detail: AccessConnectionDetail, openPolicy: (familyId: String, name: String?) -> Unit, change: () -> Unit,
) {
    val move = stringResource(R.string.access_conn_move_title)
    GroupedSection(stringResource(R.string.access_connect_level_heading)) {
        GroupedRow(
            detail.level?.name ?: stringResource(R.string.access_conn_own_permissions),
            extra = { AccessCapabilityPills(AccessCapabilityHoldings.of(detail.grant.rules), Modifier.padding(top = 4.dp)) },
            trailing = if (!detail.live || !state.ownerActions) null else ({
                TextButton(change, Modifier.semantics { contentDescription = move }, enabled = !state.busy) {
                    Text(stringResource(R.string.access_action_change), color = OmTheme.colors.accent)
                }
            }),
        )
        reviewingPolicy(detail.grant.rules)?.let { family ->
            val name = state.overview.policyFamilies.firstOrNull { it.id == family }?.name
            LinkRow(stringResource(R.string.policy_title), name) { openPolicy(family, name) }
        }
    }
}

/** The policy family that reviews what a connection with these [rules] is answered, or null when none does. */
internal fun reviewingPolicy(rules: List<AccessGrantRule>): String? = rules.firstNotNullOfOrNull { it.release?.policyFamilyId }

@Composable
private fun ConnectionFacts(detail: AccessConnectionDetail, now: Long) = GroupedSection(stringResource(R.string.access_auth_review_row_connection)) {
    ValueRow(stringResource(R.string.access_conn_last_used), detail.lastUsedAt?.let { TimeFormat.relative(it, now) } ?: stringResource(R.string.access_conn_never_used))
    val newest = detail.signIns.firstOrNull()
    when {
        detail.signIns.size > 1 -> detail.signIns.forEach { signIn ->
            val facts = listOfNotNull(signIn.createdAt?.let { stringResource(R.string.access_conn_signed_in, TimeFormat.dateTime(it)) }, lastUsedLabel(signIn.lastUsedAt, now))
            GroupedRow(signIn.clientName?.trim()?.ifEmpty { null } ?: signIn.label, facts.joinToString("\n"))
        }
        else -> ValueRow(stringResource(R.string.access_conn_signed_in_label), when {
            newest != null -> newest.createdAt?.let(TimeFormat::dateTime) ?: "–"
            detail.state == AccessConnectionDetail.State.SIGNED_OUT -> stringResource(R.string.access_conn_no_active_sign_in)
            else -> stringResource(R.string.access_conn_no_sign_in_yet)
        })
    }
    detail.grant.expiresAt?.let { ValueRow(stringResource(R.string.access_conn_expires), TimeFormat.dateTime(it)) }
    CopyRow(detail.id, stringResource(R.string.access_conn_id))
}

@Composable
private fun ConnectionActions(state: AccessConnectionState, detail: AccessConnectionDetail, actions: AccessConnectionActions, remove: () -> Unit) {
    val enabled = !state.busy
    GroupedSection(footer = if (state.ownerActions) null else stringResource(R.string.access_conn_older_gateway)) {
        ActionRow(stringResource(R.string.access_conn_rename_ask), enabled = enabled) { actions.show(AccessConnectionState.Page.RENAME) }
        // Only a gateway that answered about agent hosts can bind one.
        if (state.ownerActions && state.binding != null) {
            GroupedRow(stringResource(R.string.access_host_open), enabled = enabled, opensPage = true) { actions.show(AccessConnectionState.Page.HOST) }
        } else if (state.ownerActions && state.hosts != null && detail.live) {
            ActionRow(stringResource(R.string.access_host_offer), enabled = enabled) { actions.show(AccessConnectionState.Page.BIND) }
        }
    }
    if (state.ownerActions) GroupedSection {
        ActionRow(stringResource(R.string.access_conn_remove_ask), enabled = enabled, danger = true, onClick = remove)
    }
}

/** Asks before a connection ends, and whether the [level] nothing else uses goes with it. */
@Composable
private fun RemoveConnectionDialog(detail: AccessConnectionDetail, level: AccessLevelSummary?, dismiss: () -> Unit, remove: (AccessLevelSummary?) -> Unit) {
    var alsoDelete by remember { mutableStateOf(false) }
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = dismiss,
        containerColor = c.bgSecondary,
        title = { Text(stringResource(R.string.access_conn_remove_title, detail.name), color = c.textPrimary) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.lg)) {
                Text(stringResource(R.string.access_conn_remove_body), color = c.textSecondary)
                if (level != null) Row(
                    Modifier.fillMaxWidth().toggleable(alsoDelete, role = Role.Switch) { alsoDelete = it },
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(stringResource(R.string.access_conn_remove_level, level.name), style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
                        Text(stringResource(R.string.access_conn_delete_level_help), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
                    }
                    GroupedSwitch(alsoDelete)
                }
            }
        },
        confirmButton = { TextButton({ remove(level.takeIf { alsoDelete }) }) { Text(stringResource(R.string.access_conn_remove), color = c.danger) } },
        dismissButton = { TextButton(dismiss) { Text(stringResource(R.string.access_action_cancel), color = c.textSecondary) } },
    )
}

/** A field of a group, with what is wrong with its value under it. */
@Composable
internal fun AccessFieldRow(
    value: String, onChange: (String) -> Unit, label: String, placeholder: String? = null, keyboard: KeyboardType = KeyboardType.Text,
    enabled: Boolean = true, problem: String? = null,
) = GroupedContent {
    GroupedTextField(label, value, onChange, placeholder = placeholder, enabled = enabled, problem = problem, keyboardType = keyboard)
    problem?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
}

@Composable
private fun RenameConnectionPage(state: AccessConnectionState, detail: AccessConnectionDetail, actions: AccessConnectionActions, back: () -> Unit) {
    var name by remember { mutableStateOf(detail.name) }
    val trimmed = name.trim()
    GatewaySettingsPage(stringResource(R.string.access_conn_rename), back, actions = {
        SaveAction(trimmed.isNotEmpty() && trimmed != detail.name, state.busy) { actions.rename(trimmed) }
    }) {
        val problem = if (trimmed.isEmpty()) stringResource(R.string.access_conn_name_empty) else state.problem?.text()
        GroupedSection {
            AccessFieldRow(name, { name = utf16Prefix(it, MAX_ACCESS_NAME_LENGTH) }, stringResource(R.string.access_connect_name_heading), enabled = !state.busy, problem = problem)
        }
    }
}

private const val NEW_LEVEL = "new"

/** Moves a connection to another access level, or onto a new one that keeps the permissions it has now. */
@Composable
private fun MoveConnectionPage(state: AccessConnectionState, detail: AccessConnectionDetail, actions: AccessConnectionActions, back: () -> Unit) {
    val levels = state.levels.filter { it.id != detail.level?.id }
    var picked by remember { mutableStateOf(NEW_LEVEL.takeIf { levels.isEmpty() }) }
    var newName by remember { mutableStateOf(freeLevelName(detail.name, state.overview)) }
    val level = levels.firstOrNull { it.id == picked }
    val nameProblem = if (picked == NEW_LEVEL) newLevelNameProblem(newName, state.overview) else null
    val target = level?.let { AccessLevelTarget.Existing(it.id, it.revision) }
        ?: AccessLevelTarget.New(newName.trim()).takeIf { picked == NEW_LEVEL && nameProblem == null }
    val outcome = when {
        level != null -> stringResource(R.string.access_conn_move_outcome, detail.name, level.name)
        picked == NEW_LEVEL -> stringResource(R.string.access_conn_move_new_outcome, detail.name)
        else -> null
    }
    GatewaySettingsPage(stringResource(R.string.access_connect_level_heading), back, actions = {
        BarAction(stringResource(if (state.busy) R.string.access_conn_moving else R.string.access_conn_move), !state.busy && target != null) { target?.let(actions::move) }
    }) {
        PageHeader(detail.name, detail = stringResource(R.string.access_connect_level_explanation))
        AccessProblemGroup(state.problem)
        GroupedSection(stringResource(R.string.access_conn_move_title), outcome) {
            levels.forEach { AccessLevelPickRow(it, picked == it.id, enabled = !state.busy) { picked = it.id } }
            PickRow(stringResource(R.string.access_level_new), picked == NEW_LEVEL, enabled = !state.busy) { picked = NEW_LEVEL }
            if (picked == NEW_LEVEL) AccessFieldRow(
                newName, { newName = utf16Prefix(it, MAX_ACCESS_NAME_LENGTH) }, stringResource(R.string.access_flow_level_name_label),
                enabled = !state.busy, problem = nameProblem?.let { stringResource(it) },
            )
        }
    }
}
