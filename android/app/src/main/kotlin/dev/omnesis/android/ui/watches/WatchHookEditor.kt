// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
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
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.RowGroup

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
    val failure = ui.result?.takeIf { it is WatchActionResult.Failed && it.action == WatchAction.SAVE_HOOK }
        ?.let { resources.watchActionResultLine(it)?.label }
    GroupedPage(modifier.imePadding()) {
        RowGroup(
            header = stringResource(R.string.watch_send_firings_to),
            footer = if (choice == WatchDestinationChoice.APP) stringResource(R.string.watch_destination_app_note, app) else null,
        ) {
            WatchDestinationChoice.entries.forEach { option ->
                row { DestinationRow(option, app, selected = choice == option, enabled = !busy) { choice = option } }
            }
        }
        when (choice) {
            WatchDestinationChoice.APP -> Unit
            WatchDestinationChoice.SIGNED -> RowGroup(
                header = stringResource(R.string.watch_address),
                footer = stringResource(R.string.watch_address_warning, app) + "\n\n" + stringResource(R.string.watch_signed_note),
            ) {
                row {
                    Column {
                        AddressField(url, { url = it }, R.string.watch_address, "https://hooks.example.com/omnesis", !busy)
                        failure?.let { FieldFailure(it) }
                    }
                }
            }
            WatchDestinationChoice.CLAUDE_TASK -> {
                RowGroup(
                    header = stringResource(R.string.watch_trigger_and_token),
                    footer = stringResource(R.string.watch_address_warning, app),
                ) {
                    row {
                        AddressField(
                            url, { url = it }, R.string.watch_trigger_address,
                            "https://api.anthropic.com/v1/claude_code/routines/trig_…/fire", !busy,
                        )
                    }
                    row {
                        Column {
                            TokenField(token, { token = it }, !busy)
                            failure?.let { FieldFailure(it) }
                        }
                    }
                }
                RowGroup(header = stringResource(R.string.watch_ask_connection), footer = stringResource(R.string.watch_claude_note)) {
                    row { AskConnectionRow(askConnections, askGrantId, !busy) { askGrantId = it } }
                }
            }
        }
        Button(
            onClick = { if (choice == WatchDestinationChoice.APP) confirmingRemoval = true else destination?.let(onSave) },
            enabled = !busy && (if (choice == WatchDestinationChoice.APP) hook != null else destination != null),
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("watch-hook-save"),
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

/** Why the last save did not go through, in the row of the field it is about. */
@Composable
private fun FieldFailure(text: String) =
    GroupedOutcome(text, failed = true, modifier = Modifier.padding(start = OmSpacing.lg, end = OmSpacing.lg, bottom = OmSpacing.md))

@Composable
private fun DestinationRow(option: WatchDestinationChoice, app: String, selected: Boolean, enabled: Boolean, onSelect: () -> Unit) {
    GroupedRow(
        when (option) {
            WatchDestinationChoice.APP -> app
            WatchDestinationChoice.CLAUDE_TASK -> stringResource(R.string.watch_destination_claude)
            WatchDestinationChoice.SIGNED -> stringResource(R.string.watch_destination_signed)
        },
        caption = if (option == WatchDestinationChoice.APP) stringResource(R.string.watch_destination_app) else null,
        modifier = Modifier.selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onSelect)
            .testTag("watch-destination-${option.name.lowercase()}"),
        trailing = { RadioButton(selected = selected, onClick = null, enabled = enabled) },
    )
}

@Composable
private fun AddressField(value: String, onChange: (String) -> Unit, @StringRes label: Int, example: String, enabled: Boolean) = GroupedContent {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(stringResource(label)) },
        placeholder = { Text(example) },
        enabled = enabled,
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Uri),
        modifier = Modifier.fillMaxWidth().testTag("watch-hook-address"),
    )
}

@Composable
private fun TokenField(value: String, onChange: (String) -> Unit, enabled: Boolean) = GroupedContent {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(stringResource(R.string.watch_api_token)) },
        singleLine = true,
        enabled = enabled,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password),
        modifier = Modifier.fillMaxWidth().testTag("watch-hook-token"),
    )
}

/** The connection the task asks Omnesis through, chosen from a menu on its own row. */
@Composable
private fun AskConnectionRow(connections: List<WatchAskConnection>, selected: String?, enabled: Boolean, onSelect: (String?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val own = stringResource(R.string.watch_task_default)
    Box {
        GroupedRow(
            connections.firstOrNull { it.grantId == selected }?.name ?: own,
            enabled = enabled,
            modifier = Modifier.testTag("watch-ask-connection"),
            trailing = { Icon(Icons.Outlined.UnfoldMore, contentDescription = null, tint = OmTheme.colors.textMuted) },
            onClick = { open = true },
        )
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(text = { Text(own) }, onClick = { open = false; onSelect(null) })
            connections.forEach { connection ->
                DropdownMenuItem(text = { Text(connection.name) }, onClick = { open = false; onSelect(connection.grantId) })
            }
        }
    }
}
