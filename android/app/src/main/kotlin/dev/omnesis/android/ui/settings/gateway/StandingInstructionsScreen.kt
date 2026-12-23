// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.StandingInstructions
import dev.omnesis.android.transport.settings.StandingInstructionsEditor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The editor outlives this screen, so a draft is there when the owner comes back. */
@HiltViewModel
class StandingInstructionsViewModel @Inject constructor(private val session: SessionManager) : ViewModel() {
    val editor = StandingInstructionsEditor.shared(session.session?.pairing?.url.orEmpty())

    suspend fun load() {
        session.session?.gatewaySettings?.let { editor.load(it) }
    }

    fun retry() = launch { editor.load(it) }

    // A save already on its way must finish even when the screen is left.
    fun save() = launch { editor.save(it) }

    fun delete() = launch { editor.delete(it) }

    private fun launch(action: suspend (GatewaySettingsClient) -> Unit) {
        val client = session.session?.gatewaySettings ?: return
        (session.current() ?: viewModelScope).launch(Dispatchers.Main.immediate) { action(client) }
    }
}

@Composable
internal fun StandingInstructionsScreen(navigation: GatewaySettingsNavigation, vm: StandingInstructionsViewModel = hiltViewModel()) {
    val state by vm.editor.state.collectAsStateWithLifecycle()
    ReadWhileShown { vm.load() }
    StandingInstructionsContent(
        state, navigation, vm::retry, vm::save, vm::delete, vm.editor::type, vm.editor::discard, vm.editor::beginWriting,
    )
}

/** The owner's OMNESIS.md: what every agent run on the gateway reads first. */
@Composable
internal fun StandingInstructionsContent(
    state: StandingInstructionsEditor.State,
    navigation: GatewaySettingsNavigation,
    onRetry: () -> Unit = {},
    onSave: () -> Unit = {},
    onDelete: () -> Unit = {},
    onType: (String) -> Unit = {},
    onDiscard: () -> Unit = {},
    onWrite: () -> Unit = {},
) {
    var deleting by remember { mutableStateOf(false) }
    var discarding by remember { mutableStateOf(false) }
    val title = stringResource(R.string.gateway_settings_standing_instructions)
    val latest = state.latest
        ?: return GatewaySettingsUnread(
            title, "load the standing instructions", state.loadError, navigation.onBack, onRetry, navigation.onOpenSettings,
        )
    GatewaySettingsPage(
        title,
        navigation.onBack,
        actions = {
            if (state.editable) {
                TextButton(onClick = onSave, enabled = state.canSave) {
                    Text(if (state.working) stringResource(R.string.gateway_settings_saving) else stringResource(R.string.settings_save), color = if (state.canSave) OmTheme.colors.accent else OmTheme.colors.textMuted)
                }
            }
        },
    ) {
        state.loadError?.let { StaleNotice(it, onRetry) }
        state.failure?.let { FailureNotice(it) }
        Section {
            Note(stringResource(R.string.gateway_settings_your_standing_instructions_to_the_agent))
            if (state.conflicted) {
                Note(stringResource(R.string.gateway_settings_omnesis_md_changed_elsewhere_since_you), Tone.WARNING)
            }
            if (state.saved && !state.dirty) Note(stringResource(R.string.gateway_settings_saved_the_next_agent_run_reads_it), Tone.SUCCESS)
        }
        if (state.editable) {
            val limit = latest.maxBytes
            Section(
                stringResource(R.string.gateway_settings_instructions_markdown),
                if (limit == null) null else stringResource(R.string.gateway_settings_bytes, number(state.bytes), number(limit)),
            ) {
                Field(state.text, onType, monospace = true, singleLine = false, minLines = 14, error = state.overLimit)
                if (state.dirty) ActionButton(stringResource(R.string.gateway_settings_discard_changes), !state.working, danger = true) { discarding = true }
                if (latest.exists) ActionButton(stringResource(R.string.gateway_settings_delete_file), !state.working, danger = true) { deleting = true }
            }
        } else {
            Closed(latest, state.working, onWrite) { deleting = true }
        }
    }
    if (deleting) {
        Confirm(
            stringResource(R.string.gateway_settings_delete_omnesis_md),
            stringResource(R.string.gateway_settings_the_file_is_removed_from_disk_and_the),
            stringResource(R.string.gateway_settings_delete_file),
            dismiss = stringResource(R.string.gateway_settings_keep_it),
            onDismiss = { deleting = false },
            onConfirm = onDelete,
        )
    }
    if (discarding) {
        Confirm(stringResource(R.string.gateway_settings_discard_changes_2), "", stringResource(R.string.gateway_settings_discard_changes), onDismiss = { discarding = false }, onConfirm = onDiscard)
    }
}

/** No file yet, or one the gateway does not serve. */
@Composable
private fun Closed(latest: StandingInstructions, working: Boolean, onWrite: () -> Unit, onDelete: () -> Unit) = Section {
    when (latest.problem) {
        null -> {
            Note(stringResource(R.string.gateway_settings_there_is_no_omnesis_md_yet_and_the))
            ActionButton(stringResource(R.string.gateway_settings_write_omnesis_md), onClick = onWrite)
        }
        "too-large" -> Note(
            stringResource(R.string.gateway_settings_this_file_is_too_large_so_the_agent),
            Tone.WARNING,
        )
        else -> Note(
            stringResource(R.string.gateway_settings_this_file_cannot_be_read_check_its),
            Tone.WARNING,
        )
    }
    if (latest.exists) ActionButton(stringResource(R.string.gateway_settings_delete_file), !working, danger = true, onClick = onDelete)
}
