// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchAskConnection
import dev.omnesis.android.transport.dto.WatchHook
import dev.omnesis.android.transport.dto.WatchHookDestination

/** Where the form sends firings: the app that asked, or a hook of the watch's own. */
enum class WatchDestinationChoice {
    APP, CLAUDE_TASK, SIGNED;

    companion object {
        fun of(hook: WatchHook?): WatchDestinationChoice = when (hook?.format) {
            "claude_task" -> CLAUDE_TASK
            "signed" -> SIGNED
            else -> APP
        }
    }
}

/** What the form would save, or null while it is not filled in. */
internal fun watchHookDestination(
    choice: WatchDestinationChoice,
    url: String,
    token: String,
    askGrantId: String?,
): WatchHookDestination? {
    val address = url.trim().ifEmpty { return null }
    return when (choice) {
        WatchDestinationChoice.APP -> null
        WatchDestinationChoice.SIGNED -> WatchHookDestination.Signed(address)
        WatchDestinationChoice.CLAUDE_TASK ->
            token.trim().ifEmpty { null }?.let { WatchHookDestination.ClaudeTask(address, it, askGrantId) }
    }
}

/**
 * Chooses where a watch's firings go: the app that asked, a Claude scheduled task, or a signed
 * webhook. Choosing the app again removes the hook.
 */
@Composable
internal fun WatchHookEditor(
    app: String,
    hook: WatchHook?,
    askConnections: List<WatchAskConnection>,
    ui: WatchManageUi,
    onSave: (WatchHookDestination) -> Unit,
    onUseApp: () -> Unit,
    modifier: Modifier = Modifier,
    initialChoice: WatchDestinationChoice = WatchDestinationChoice.of(hook),
) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    var choice by rememberSaveable { mutableStateOf(initialChoice) }
    var url by rememberSaveable { mutableStateOf(hook?.url.orEmpty()) }
    // Not saved with the screen: it authorises whoever holds it.
    var token by remember { mutableStateOf("") }
    var askGrantId by rememberSaveable {
        mutableStateOf(hook?.askGrantId?.takeIf { id -> askConnections.any { it.grantId == id } })
    }
    var confirmingRemoval by rememberSaveable { mutableStateOf(false) }
    val busy = ui.busy != null
    val destination = watchHookDestination(choice, url, token, askGrantId)
    Column(
        modifier.fillMaxSize().background(c.bgPrimary).imePadding().verticalScroll(rememberScrollState())
            .padding(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        SectionHeading(stringResource(R.string.watch_send_firings_to).uppercase())
        WatchDestinationChoice.entries.forEach { option ->
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .selectable(choice == option, enabled = !busy, role = Role.RadioButton) { choice = option }
                    .testTag("watch-destination-${option.name.lowercase()}"),
                horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = choice == option, onClick = null, enabled = !busy)
                Text(
                    when (option) {
                        WatchDestinationChoice.APP -> stringResource(R.string.watch_destination_app, app)
                        WatchDestinationChoice.CLAUDE_TASK -> stringResource(R.string.watch_destination_claude)
                        WatchDestinationChoice.SIGNED -> stringResource(R.string.watch_destination_signed)
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textPrimary,
                )
            }
        }
        when (choice) {
            WatchDestinationChoice.APP -> Note(stringResource(R.string.watch_destination_app_note, app))
            WatchDestinationChoice.SIGNED -> {
                AddressField(url, { url = it }, stringResource(R.string.watch_address), "https://hooks.example.com/omnesis", !busy)
                Note(stringResource(R.string.watch_address_warning, app))
                Note(stringResource(R.string.watch_signed_note))
            }
            WatchDestinationChoice.CLAUDE_TASK -> {
                AddressField(
                    url, { url = it }, stringResource(R.string.watch_trigger_address),
                    "https://api.anthropic.com/v1/claude_code/routines/trig_…/fire", !busy,
                )
                OutlinedTextField(
                    value = token,
                    onValueChange = { token = it },
                    label = { Text(stringResource(R.string.watch_api_token)) },
                    singleLine = true,
                    enabled = !busy,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password),
                    modifier = Modifier.fillMaxWidth().testTag("watch-hook-token"),
                )
                AskConnectionField(askConnections, askGrantId, !busy) { askGrantId = it }
                Note(stringResource(R.string.watch_address_warning, app))
                Note(stringResource(R.string.watch_claude_note))
            }
        }
        ui.result?.takeIf { it.action == WatchAction.SAVE_HOOK || it.action == WatchAction.REMOVE_HOOK }
            ?.let { WatchResultLine(resources.watchActionResultLine(it)) }
        Button(
            onClick = { if (choice == WatchDestinationChoice.APP) confirmingRemoval = true else destination?.let(onSave) },
            enabled = !busy && (if (choice == WatchDestinationChoice.APP) hook != null else destination != null),
            modifier = Modifier.fillMaxWidth().testTag("watch-hook-save"),
        ) {
            if (busy) OmSpinner(Modifier.padding(end = OmSpacing.sm).size(16.dp), strokeWidth = 2.dp)
            Text(stringResource(R.string.watch_save))
        }
    }
    if (confirmingRemoval) {
        WatchConfirmDialog(
            title = stringResource(R.string.watch_hook_remove_title),
            message = resources.watchHookRemovalText(hook),
            confirm = stringResource(R.string.watch_hook_remove),
            onConfirm = { confirmingRemoval = false; onUseApp() },
            onDismiss = { confirmingRemoval = false },
        )
    }
}

@Composable
private fun Note(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
}

@Composable
private fun AddressField(value: String, onChange: (String) -> Unit, label: String, example: String, enabled: Boolean) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(label) },
        placeholder = { Text(example) },
        enabled = enabled,
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Uri),
        modifier = Modifier.fillMaxWidth().testTag("watch-hook-address"),
    )
}

@Composable
private fun AskConnectionField(
    connections: List<WatchAskConnection>,
    selected: String?,
    enabled: Boolean,
    onSelect: (String?) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val own = stringResource(R.string.watch_task_default)
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        Text(
            stringResource(R.string.watch_ask_connection),
            style = MaterialTheme.typography.labelMedium,
            color = OmTheme.colors.textSecondary,
        )
        Box {
            OutlinedButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.fillMaxWidth()) {
                Text(connections.firstOrNull { it.grantId == selected }?.name ?: own)
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                DropdownMenuItem(text = { Text(own) }, onClick = { open = false; onSelect(null) })
                connections.forEach { connection ->
                    DropdownMenuItem(
                        text = { Text(connection.name) },
                        onClick = { open = false; onSelect(connection.grantId) },
                    )
                }
            }
        }
    }
}
