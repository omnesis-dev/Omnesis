// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import android.text.format.DateFormat
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Remove
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.SweepList
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.transport.settings.SweepDraft
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.ToggleRow
import dev.omnesis.android.ui.common.ValueRow
import java.util.Locale
import javax.inject.Inject

@HiltViewModel
class SweepsViewModel @Inject constructor(session: SessionManager) : GatewaySettingsViewModel<SweepList>(session) {
    /** The sweep being written. Kept here so a rotation does not lose it. */
    var editing by mutableStateOf<SweepDraft?>(null)

    override suspend fun read(client: GatewaySettingsClient) = client.sweeps()

    fun enable(id: String, enabled: Boolean) = perform("sweep") { it.setSweepEnabled(id, enabled) }

    fun save(draft: SweepDraft, then: () -> Unit) = perform("sweep", then) { it.saveSweep(draft) }

    fun fork(id: String, then: () -> Unit) = perform("sweep", then) { it.forkSweep(id) }

    fun delete(id: String, then: () -> Unit) = perform("sweep", then) { it.deleteSweepFile(id) }
}

/** What the sweep screens can ask for. */
internal data class SweepActions(
    val retry: () -> Unit = {},
    val enable: (String, Boolean) -> Unit = { _, _ -> },
    val save: (SweepDraft, () -> Unit) -> Unit = { _, _ -> },
    val fork: (String, () -> Unit) -> Unit = { _, _ -> },
    val delete: (String, () -> Unit) -> Unit = { _, _ -> },
)

@Composable
internal fun SweepsScreen(navigation: GatewaySettingsNavigation, vm: SweepsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    var discarding by remember { mutableStateOf(false) }
    ReadWhileShown { vm.load() }
    val actions = remember(vm) { SweepActions(vm::retry, vm::enable, vm::save, vm::fork, vm::delete) }
    fun draft(id: String) = vm.state.value.value?.items?.firstOrNull { it.id == id }?.let(::SweepDraft)
    BackHandler(open != null && vm.editing == null) { open = null }
    BackHandler(vm.editing != null) { discarding = true }
    val written = vm.editing
    val id = open
    when {
        written != null -> SweepEditorContent(
            written, state.failure, state.busy != null, onChange = { vm.editing = it }, onCancel = { discarding = true },
        ) { actions.save(written) { vm.editing = null } }
        id != null -> SweepDetailContent(id, state, navigation.copy(onBack = { open = null }), actions) { vm.editing = draft(id) }
        else -> SweepsContent(state, navigation, actions, onOpen = { open = it }, onNew = { vm.editing = SweepDraft() })
    }
    if (discarding) {
        Confirm(stringResource(R.string.gateway_settings_discard_changes_2), "", stringResource(R.string.gateway_settings_discard_changes), onDismiss = { discarding = false }) { vm.editing = null }
    }
}

/** The scheduled passes the Brain makes over the owner's data. */
@Composable
internal fun SweepsContent(
    state: GatewaySettingsResource.State<SweepList>,
    navigation: GatewaySettingsNavigation,
    actions: SweepActions = SweepActions(),
    onOpen: (String) -> Unit = {},
    onNew: () -> Unit = {},
) = GatewaySettingsPage(
    stringResource(R.string.gateway_settings_sweeps), "load the sweeps", state, navigation.onBack, actions.retry, navigation.onOpenSettings,
    missing = stringResource(R.string.gateway_settings_sweeps_run_with_the_brain_which_is_off),
    actions = { IconButton(onClick = onNew) { Icon(Icons.Outlined.Add, stringResource(R.string.gateway_settings_new_sweep), tint = OmTheme.colors.accent) } },
) { value ->
    Text(
        stringResource(R.string.gateway_settings_sweeps_are_scheduled_passes_the),
        style = MaterialTheme.typography.bodyMedium,
        color = OmTheme.colors.textSecondary,
        modifier = Modifier.padding(horizontal = OmSpacing.xs),
    )
    val conflicts = value.digestWindowConflicts.orEmpty()
    if (value.laneEnabled == false || !value.issues.isNullOrEmpty() || conflicts.isNotEmpty()) {
        GroupedSection {
            if (value.laneEnabled == false) NoteRow(stringResource(R.string.gateway_settings_sweeps_are_switched_off_on_this_gateway), Tone.WARNING)
            value.issues.orEmpty().forEach {
                NoteRow(stringResource(R.string.gateway_settings_could_not_be_loaded_so_it_is_not, it.file, it.message), Tone.DANGER)
            }
            if (conflicts.isNotEmpty()) {
                val names = conflicts.joinToString(", ") { conflict -> value.items.firstOrNull { it.id == conflict.id }?.name ?: conflict.id }
                NoteRow(stringResource(R.string.gateway_settings_run_while_your_morning_brief_is_being, names), Tone.WARNING)
            }
        }
    }
    if (value.items.isNotEmpty()) {
        GroupedSection {
            value.items.forEach { sweep ->
                val detail = "${sweep.origin()} · ${sweep.schedule()}"
                LinkRow(sweep.name, if (sweep.enabled) detail else "${stringResource(R.string.gateway_settings_off)} · $detail") { onOpen(sweep.id) }
            }
        }
    }
}

@Composable
private fun SweepList.Sweep.origin(): String = when {
    hasSystemVersion != true -> stringResource(R.string.gateway_settings_yours)
    modified == true -> stringResource(R.string.gateway_settings_forked)
    else -> stringResource(R.string.gateway_settings_system)
}

@Composable
private fun every(days: Int): String = if (days == 1) stringResource(R.string.gateway_settings_every_day) else stringResource(R.string.gateway_settings_every_days, number(days))

@Composable
private fun SweepList.Sweep.schedule(): String {
    val at = at ?: return every(days)
    return if (anchorExplicit == false) stringResource(R.string.gateway_settings_at_auto, every(days), at) else stringResource(R.string.gateway_settings_at, every(days), at)
}

/** One sweep: what it looks for, what it has done, and changing it. */
@Composable
internal fun SweepDetailContent(
    id: String,
    state: GatewaySettingsResource.State<SweepList>,
    navigation: GatewaySettingsNavigation,
    actions: SweepActions = SweepActions(),
    onEdit: () -> Unit = {},
) {
    var confirming by remember { mutableStateOf(false) }
    val sweep = state.value?.items?.firstOrNull { it.id == id }
    GatewaySettingsPage(
        sweep?.name ?: id, "load the sweeps", state, navigation.onBack, actions.retry, navigation.onOpenSettings,
    ) {
        if (sweep == null) return@GatewaySettingsPage
        val free = state.busy == null
        GroupedSection {
            ToggleRow(stringResource(R.string.gateway_settings_enabled), sweep.enabled, free) { actions.enable(id, it) }
            ValueRow(stringResource(R.string.gateway_settings_schedule), sweep.schedule())
            ValueRow(stringResource(R.string.gateway_settings_kind), sweep.origin())
        }
        GroupedSection(
            stringResource(R.string.gateway_settings_what_it_looks_for),
            if (sweep.editable) null else stringResource(R.string.gateway_settings_this_sweep_ships_with_omnesis_so_its),
        ) {
            GroupedContent {
                SelectionContainer {
                    Text(sweep.steeringPrompt.orEmpty(), style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textPrimary)
                }
            }
            if (sweep.editable) ActionRow(stringResource(R.string.gateway_settings_edit), enabled = free, onClick = onEdit)
            else ActionRow(stringResource(R.string.gateway_settings_fork_to_edit), enabled = free) { actions.fork(id, onEdit) }
        }
        sweep.stats?.let { stats ->
            GroupedSection(stringResource(R.string.gateway_settings_so_far)) {
                ValueRow(stringResource(R.string.gateway_settings_runs), number(stats.runs ?: 0))
                ValueRow(stringResource(R.string.gateway_settings_noted), number(stats.observationsNoted ?: 0))
                ValueRow(stringResource(R.string.gateway_settings_opened), number(stats.loopsCreated ?: 0))
                ValueRow(stringResource(R.string.gateway_settings_updated), number(stats.loopsTouched ?: 0))
                ValueRow(stringResource(R.string.gateway_settings_notes), number(stats.annotationsCreated ?: 0))
                ValueRow(stringResource(R.string.gateway_settings_tokens), number((stats.promptTokens ?: 0) + (stats.completionTokens ?: 0)))
                ValueRow(stringResource(R.string.gateway_settings_last_run), gatewayTime(stats.lastRunAt) ?: stringResource(R.string.gateway_settings_never))
            }
        }
        if (sweep.editable) {
            GroupedSection {
                val label = if (sweep.hasSystemVersion == true) stringResource(R.string.gateway_settings_revert_to_system) else stringResource(R.string.gateway_settings_delete)
                ActionRow(label, enabled = free, danger = true) { confirming = true }
            }
        }
    }
    if (confirming && sweep != null) {
        val reverts = sweep.hasSystemVersion == true
        Confirm(
            if (reverts) stringResource(R.string.gateway_settings_revert_to_system_2) else stringResource(R.string.gateway_settings_delete_this_sweep),
            if (reverts) {
                stringResource(R.string.gateway_settings_what_you_wrote_is_deleted_and_the_sweep)
            } else {
                stringResource(R.string.gateway_settings_its_file_is_deleted_and_it_stops)
            },
            if (reverts) stringResource(R.string.gateway_settings_revert_to_system) else stringResource(R.string.gateway_settings_delete),
            onDismiss = { confirming = false },
            onConfirm = { actions.delete(id) { if (!reverts) navigation.onBack() } },
        )
    }
}

/** Writes a new sweep, or changes one of the owner's. */
@Composable
internal fun SweepEditorContent(
    draft: SweepDraft,
    failure: Throwable?,
    busy: Boolean,
    onChange: (SweepDraft) -> Unit = {},
    onCancel: () -> Unit = {},
    onSave: () -> Unit = {},
) {
    var typedId by remember { mutableStateOf(false) }
    var showProblem by remember { mutableStateOf(false) }
    val problem = draft.problem.takeIf { showProblem }
    GatewaySettingsPage(
        if (draft.isNew) stringResource(R.string.gateway_settings_new_sweep) else stringResource(R.string.gateway_settings_sweep),
        onCancel,
        actions = {
            TextButton(
                enabled = !busy,
                onClick = {
                    showProblem = draft.problem != null
                    if (draft.problem == null) onSave()
                },
            ) { Text(if (busy) stringResource(R.string.gateway_settings_saving) else stringResource(R.string.settings_save)) }
        },
    ) {
        failure?.let { FailureNotice(it) }
        GroupedSection {
            GroupedContent {
                GroupedTextField(
                    stringResource(R.string.gateway_settings_name),
                    draft.name,
                    { onChange(draft.copy(name = it, id = if (draft.isNew && !typedId) SweepDraft.suggestedId(it) else draft.id)) },
                    prose = true,
                )
            }
            if (draft.isNew) GroupedContent {
                val wrong = if (problem == SweepDraft.Problem.ID) stringResource(R.string.gateway_settings_id_must_be_lower_case_letters_digits) else null
                GroupedTextField(
                    stringResource(R.string.gateway_settings_id),
                    draft.id,
                    {
                        typedId = true
                        onChange(draft.copy(id = it))
                    },
                    keyboardType = KeyboardType.Ascii,
                    problem = wrong,
                )
                wrong?.let { Note(it, Tone.DANGER) }
            }
            ToggleRow(stringResource(R.string.gateway_settings_enabled), draft.enabled) { onChange(draft.copy(enabled = it)) }
        }
        GroupedSection(
            footer = stringResource(R.string.gateway_settings_without_a_time_omnesis_picks_one_spread),
        ) {
            GroupedRow(every(draft.days), trailing = {
                IconButton(onClick = { onChange(draft.copy(days = draft.days - 1)) }, enabled = draft.days > 1) {
                    Icon(Icons.Outlined.Remove, stringResource(R.string.gateway_settings_one_day_less))
                }
                IconButton(onClick = { onChange(draft.copy(days = draft.days + 1)) }, enabled = draft.days < 365) {
                    Icon(Icons.Outlined.Add, stringResource(R.string.gateway_settings_one_day_more))
                }
            })
            ToggleRow(stringResource(R.string.gateway_settings_set_the_time), draft.at != null) { onChange(draft.copy(at = if (it) "09:00" else null)) }
            draft.at?.let { at -> TimeRow(at) { onChange(draft.copy(at = it)) } }
        }
        GroupedSection(stringResource(R.string.gateway_settings_what_to_look_for)) {
            GroupedContent {
                val wrong = if (problem == SweepDraft.Problem.PROMPT) stringResource(R.string.gateway_settings_say_what_this_sweep_should_look_for) else null
                GroupedTextField(
                    stringResource(R.string.gateway_settings_what_to_look_for),
                    draft.steeringPrompt,
                    { onChange(draft.copy(steeringPrompt = it)) },
                    showsLabel = false,
                    prose = true,
                    lines = 8,
                    problem = wrong,
                )
                wrong?.let { Note(it, Tone.DANGER) }
            }
        }
    }
}

/** The gateway's `HH:mm`. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TimeRow(at: String, onChange: (String) -> Unit) {
    var choosing by remember { mutableStateOf(false) }
    LinkRow(stringResource(R.string.gateway_settings_at_2), value = at) { choosing = true }
    if (!choosing) return
    val parts = at.split(":").mapNotNull { it.toIntOrNull() }
    val picker = rememberTimePickerState(
        initialHour = parts.getOrNull(0)?.takeIf { it in 0..23 } ?: 9,
        initialMinute = parts.getOrNull(1)?.takeIf { it in 0..59 } ?: 0,
        is24Hour = DateFormat.is24HourFormat(LocalContext.current),
    )
    AlertDialog(
        onDismissRequest = { choosing = false },
        text = { Column { TimePicker(picker) } },
        confirmButton = {
            TextButton(onClick = {
                choosing = false
                onChange("%02d:%02d".format(Locale.ROOT, picker.hour, picker.minute))
            }) { Text(stringResource(R.string.settings_done)) }
        },
        dismissButton = { TextButton(onClick = { choosing = false }) { Text(stringResource(R.string.settings_cancel)) } },
    )
}
