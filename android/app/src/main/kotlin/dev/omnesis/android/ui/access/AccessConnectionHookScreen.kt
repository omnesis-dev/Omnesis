// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.CopyRow
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone

/**
 * Where a connection's host receives the watch firings of its agents that registered no webhook of their own. With
 * Watches off, a hook set before can only be removed. An expired connection's hook is only looked at.
 */
@Composable
internal fun AccessConnectionHookPage(state: AccessConnectionState, actions: AccessConnectionActions, back: () -> Unit, now: Long) {
    val hook = state.hook.hook
    val enabled = !state.busy && state.binding?.expired != true
    var editing by remember { mutableStateOf(false) }
    var address by remember { mutableStateOf("") }
    var confirming by remember { mutableStateOf<HookQuestion?>(null) }
    GatewaySettingsPage(stringResource(R.string.access_hook_title), back) {
        Text(stringResource(R.string.access_hook_explanation), Modifier.padding(horizontal = OmSpacing.xs), color = OmTheme.colors.textSecondary, style = MaterialTheme.typography.bodyMedium)
        if (state.problem != null || state.notice != null) GroupedSection {
            state.problem?.let { NoteRow(it.text(), Tone.DANGER) }
            state.notice?.let { NoteRow(it.text(), Tone.SUCCESS) }
        }
        state.hook.secret?.let { secret ->
            GroupedSection(footer = stringResource(R.string.access_hook_secret_detail)) {
                CopyRow(secret, stringResource(R.string.access_hook_secret), secret = true)
                ActionRow(stringResource(R.string.access_action_done), onClick = actions::putAwaySecret)
            }
        }
        if (hook != null) GroupedSection {
            CopyRow(hook.url, stringResource(R.string.access_hook_address))
            if (!state.watches) NoteRow(stringResource(R.string.access_hook_watches_off))
            else hook.facts { TimeFormat.relative(it, now) }.forEach { NoteRow(it.text()) }
        }
        when {
            hook == null || (editing && state.watches) -> HookForm(address, { address = it }, state, enabled, cancel = { editing = false }) {
                actions.setHook(address.trim()) { editing = false; address = "" }
            }
            state.watches -> GroupedSection {
                ActionRow(stringResource(R.string.access_hook_send_test), enabled = enabled) { actions.testHook(hook) }
                ActionRow(stringResource(if (hook.suspended == true) R.string.access_hook_resume else R.string.access_hook_change), enabled = enabled) { address = hook.url; editing = true }
                ActionRow(stringResource(R.string.access_hook_new_secret_ask), enabled = enabled) { confirming = HookQuestion.SECRET }
            }
        }
        if (hook != null) GroupedSection {
            ActionRow(stringResource(R.string.access_hook_remove_ask), enabled = enabled, danger = true) { confirming = HookQuestion.REMOVE }
        }
    }
    when (confirming) {
        HookQuestion.SECRET -> Confirm(
            stringResource(R.string.access_hook_new_secret_title), stringResource(R.string.access_hook_new_secret_body), stringResource(R.string.access_hook_new_secret),
            danger = false, onDismiss = { confirming = null }, onConfirm = actions::rotateHook,
        )
        HookQuestion.REMOVE -> Confirm(
            stringResource(R.string.access_hook_remove_title), stringResource(R.string.access_hook_remove_body), stringResource(R.string.access_hook_remove),
            onDismiss = { confirming = null }, onConfirm = actions::removeHook,
        )
        null -> Unit
    }
}

private enum class HookQuestion { SECRET, REMOVE }

@Composable
private fun HookForm(address: String, onChange: (String) -> Unit, state: AccessConnectionState, enabled: Boolean, cancel: () -> Unit, save: () -> Unit) {
    val first = state.hook.hook == null
    GroupedSection(stringResource(if (first) R.string.access_hook_address else R.string.access_hook_new_address)) {
        AccessFieldRow(address, onChange, stringResource(R.string.access_hook_address), "https://agents.example.com/omnesis", KeyboardType.Uri, enabled = enabled)
        val label = if (state.busy) R.string.access_state_saving else if (first) R.string.access_hook_set else R.string.access_action_save
        ActionRow(stringResource(label), enabled = enabled && address.isNotBlank(), onClick = save)
        if (!first) ActionRow(stringResource(R.string.access_action_cancel), enabled = !state.busy, onClick = cancel)
    }
}
