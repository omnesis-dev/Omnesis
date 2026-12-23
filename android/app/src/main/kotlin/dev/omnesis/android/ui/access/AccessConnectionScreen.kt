// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.*
import dev.omnesis.android.ui.common.TimeFormat

/**
 * One connected agent: when it signed in and was last used, its access level, and what the owner can do with it.
 * Renaming, moving it and its agent host are pages of their own over this one. [removing] opens the page with
 * its removal already asked for.
 */
@Composable
internal fun AccessConnectionScreen(
    state: AccessConnectionState, actions: AccessConnectionActions, onClose: () -> Unit,
    now: Long = System.currentTimeMillis(), removing: Boolean = false,
) {
    val detail = state.detail(now)
    val back = when (state.page) {
        AccessConnectionState.Page.DETAIL -> null
        AccessConnectionState.Page.BIND -> if (state.binding != null) AccessConnectionState.Page.HOST else AccessConnectionState.Page.DETAIL
        else -> AccessConnectionState.Page.DETAIL
    }
    // A change on its way is waited for, so that what it did is always said.
    val leave = { if (!state.busy) back?.let(actions::show) ?: onClose() }
    BackHandler(onBack = leave)
    if (detail == null) {
        AccessPage(stringResource(R.string.access_auth_review_row_connection), stringResource(R.string.access_action_back), onClose) {
            AccessNotice((state.problem ?: accessWords(R.string.access_conn_gone)).text(), error = true)
        }
        return
    }
    when (state.page) {
        AccessConnectionState.Page.DETAIL -> ConnectionPage(state, detail, actions, leave, now, removing)
        AccessConnectionState.Page.RENAME -> RenameConnectionPage(state, detail, actions, leave)
        AccessConnectionState.Page.MOVE -> MoveConnectionPage(state, detail, actions, leave)
        AccessConnectionState.Page.HOST -> AccessHostPage(state, detail, actions, leave, now)
        AccessConnectionState.Page.BIND -> AccessHostBindingPage(state, detail, actions, leave)
    }
}

@Composable
private fun ConnectionPage(
    state: AccessConnectionState, detail: AccessConnectionDetail, actions: AccessConnectionActions, back: () -> Unit, now: Long, startRemoving: Boolean,
) {
    val colors = AccessUi.colors
    var removing by remember { mutableStateOf(startRemoving) }
    AccessPage(stringResource(R.string.access_auth_review_row_connection), stringResource(R.string.access_action_back), back, enabled = !state.busy) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            AccessAgentLogo(detail.clientName, 36.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(detail.name, style = AccessType.Question, color = colors.primary)
                detail.clientName?.let { Text(stringResource(R.string.access_conn_signed_in_from, it), style = AccessType.Subtitle, color = colors.secondary) }
            }
            detail.state.label?.let {
                AccessPill(stringResource(it), if (detail.state == AccessConnectionDetail.State.PENDING) AccessPillTone.NEUTRAL else AccessPillTone.DANGER)
            }
        }
        AccessGap(20.dp)
        if (state.busy) { AccessProgressLine(stringResource(R.string.access_state_saving)); AccessGap(12.dp) }
        state.problem?.let { AccessNotice(it.text(), error = true); AccessGap(12.dp) }
        ConnectionFacts(detail, now)
        if (detail.signIns.size > 1) {
            AccessGap(AccessUi.SectionGap)
            AccessSectionHeading(stringResource(R.string.access_conn_sign_ins))
            detail.signIns.forEachIndexed { index, signIn ->
                AccessRow(last = index == detail.signIns.lastIndex) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(signIn.clientName?.trim()?.ifEmpty { null } ?: signIn.label, style = AccessType.RowTitle, color = colors.primary)
                        AccessDetailText(listOfNotNull(signIn.createdAt?.let(TimeFormat::dateTime), lastUsedLabel(signIn.lastUsedAt, now)).joinToString(" · "))
                    }
                }
            }
        }
        AccessGap(AccessUi.SectionGap)
        AccessSectionHeading(stringResource(R.string.access_connect_level_heading))
        AccessRow(last = true) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(detail.level?.name ?: stringResource(R.string.access_conn_own_permissions), style = AccessType.RowTitle, color = colors.primary)
                AccessCapabilityPills(AccessCapabilityHoldings.of(detail.grant.rules))
            }
            if (detail.live && state.ownerActions) {
                AccessTextAction(stringResource(R.string.access_action_change), enabled = !state.busy, alignment = Alignment.CenterEnd, description = stringResource(R.string.access_conn_move_title)) {
                    actions.show(AccessConnectionState.Page.MOVE)
                }
            }
        }
        AccessGap(AccessUi.SectionGap)
        ConnectionActions(state, detail, actions) { removing = true }
    }
    if (removing) RemoveConnectionDialog(detail, detail.levelLeftUnused(state.hosts?.levelUses.orEmpty()), dismiss = { removing = false }) {
        removing = false
        actions.remove(it)
    }
}

@Composable
private fun ConnectionActions(state: AccessConnectionState, detail: AccessConnectionDetail, actions: AccessConnectionActions, remove: () -> Unit) {
    val enabled = !state.busy
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        AccessSecondaryButton(stringResource(R.string.access_conn_rename), enabled) { actions.show(AccessConnectionState.Page.RENAME) }
        if (!state.ownerActions) {
            AccessDetailText(stringResource(R.string.access_conn_older_gateway))
            return@Column
        }
        // Only a gateway that answered about agent hosts can bind one.
        if (state.binding != null) {
            AccessSecondaryButton(stringResource(R.string.access_host_open), enabled) { actions.show(AccessConnectionState.Page.HOST) }
        } else if (state.hosts != null && detail.live) {
            AccessSecondaryButton(stringResource(R.string.access_host_offer), enabled) { actions.show(AccessConnectionState.Page.BIND) }
        }
        AccessDestructiveButton(stringResource(R.string.access_conn_remove), enabled, onClick = remove)
    }
}

@Composable
private fun ConnectionFacts(detail: AccessConnectionDetail, now: Long) {
    val clipboard = LocalClipboardManager.current
    val newest = detail.signIns.firstOrNull()
    Fact(stringResource(R.string.access_conn_signed_in), when {
        newest != null -> newest.createdAt?.let(TimeFormat::dateTime) ?: "–"
        detail.state == AccessConnectionDetail.State.SIGNED_OUT -> stringResource(R.string.access_conn_no_active_sign_in)
        else -> stringResource(R.string.access_conn_no_sign_in_yet)
    })
    Fact(stringResource(R.string.access_conn_last_used), detail.lastUsedAt?.let { TimeFormat.relative(it, now) } ?: stringResource(R.string.access_conn_never_used))
    detail.grant.expiresAt?.let { Fact(stringResource(R.string.access_conn_expires), TimeFormat.dateTime(it)) }
    AccessRow(last = true) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            AccessDetailText(stringResource(R.string.access_conn_id))
            AccessMiddleText(detail.id, AccessType.RowSecondary.copy(fontFamily = FontFamily.Monospace), AccessUi.colors.primary)
        }
        AccessTextAction(stringResource(R.string.access_copy_copy), alignment = Alignment.CenterEnd, description = stringResource(R.string.access_conn_copy_id)) {
            clipboard.setText(AnnotatedString(detail.id))
        }
    }
}

@Composable
private fun Fact(label: String, value: String) = AccessRow {
    AccessDetailText(label)
    Text(value, style = AccessType.RowSecondary, color = AccessUi.colors.primary, textAlign = TextAlign.End, modifier = Modifier.weight(1f))
}

/** Asks before a connection ends, and whether the [level] nothing else uses goes with it. */
@Composable
private fun RemoveConnectionDialog(detail: AccessConnectionDetail, level: AccessLevelSummary?, dismiss: () -> Unit, remove: (AccessLevelSummary?) -> Unit) {
    var alsoDelete by remember { mutableStateOf(true) }
    AccessDialog(
        title = stringResource(R.string.access_conn_remove_title, detail.name), confirm = stringResource(R.string.access_conn_remove),
        dismiss = stringResource(R.string.access_action_cancel), destructive = true,
        onConfirm = { remove(level.takeIf { alsoDelete }) }, onDismiss = dismiss,
    ) {
        AccessDetailText(stringResource(R.string.access_conn_remove_body))
        if (level != null) {
            AccessGap(12.dp)
            Row(
                Modifier.fillMaxWidth().heightIn(min = 44.dp).toggleRow(alsoDelete) { alsoDelete = it },
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                AccessCheckMark(alsoDelete)
                Text(stringResource(R.string.access_conn_remove_level, level.name), style = AccessType.Subtitle, color = AccessUi.colors.primary)
            }
        }
    }
}

@Composable
private fun RenameConnectionPage(state: AccessConnectionState, detail: AccessConnectionDetail, actions: AccessConnectionActions, back: () -> Unit) {
    var name by remember { mutableStateOf(detail.name) }
    val trimmed = name.trim()
    AccessPage(stringResource(R.string.access_conn_rename), stringResource(R.string.access_action_cancel), back, enabled = !state.busy, footer = {
        AccessPrimaryButton(stringResource(if (state.busy) R.string.access_state_saving else R.string.access_action_save), enabled = !state.busy && trimmed.isNotEmpty() && trimmed != detail.name) { actions.rename(trimmed) }
    }) {
        val empty = stringResource(R.string.access_conn_name_empty)
        AccessTextField(name, { name = utf16Prefix(it, MAX_ACCESS_NAME_LENGTH) }, stringResource(R.string.access_connect_name_heading), enabled = !state.busy, error = if (trimmed.isEmpty()) empty else state.problem?.text())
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
    AccessTaskScaffold(
        title = detail.name, question = stringResource(R.string.access_conn_move_title), subtitle = stringResource(R.string.access_connect_level_explanation),
        primary = stringResource(if (state.busy) R.string.access_conn_moving else R.string.access_conn_move), enabled = !state.busy && target != null,
        onPrimary = { target?.let(actions::move) }, leading = stringResource(R.string.access_action_cancel), onLeading = back, busy = state.busy,
    ) {
        AccessOptions {
            levels.forEach { AccessLevelChoice(it, picked == it.id, enabled = !state.busy) { picked = it.id } }
            AccessChoice(stringResource(R.string.access_level_new), null, picked == NEW_LEVEL, enabled = !state.busy) { picked = NEW_LEVEL }
        }
        if (picked == NEW_LEVEL) {
            AccessGap(12.dp)
            AccessNameField(newName, stringResource(R.string.access_flow_level_name_label), nameProblem?.let { stringResource(it) }) { newName = utf16Prefix(it, MAX_ACCESS_NAME_LENGTH) }
        }
        val outcome = when {
            level != null -> stringResource(R.string.access_conn_move_outcome, detail.name, level.name)
            picked == NEW_LEVEL -> stringResource(R.string.access_conn_move_new_outcome, detail.name)
            else -> null
        }
        outcome?.let { AccessGap(16.dp); AccessDetailText(it) }
        state.problem?.let { AccessGap(12.dp); AccessProblem(it.text()) }
    }
}
