// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.SettingDraft
import dev.omnesis.android.transport.advancedDrafted
import dev.omnesis.android.transport.canUseInheritedValue
import dev.omnesis.android.transport.dto.SettingValue
import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.transport.hasChanges
import dev.omnesis.android.transport.inheritedSwitchValue
import dev.omnesis.android.transport.isEditableSetting
import dev.omnesis.android.transport.isThreeWaySwitch
import dev.omnesis.android.transport.resyncSettingLabels
import dev.omnesis.android.transport.settingByteSizeHint
import dev.omnesis.android.transport.settingGroups
import dev.omnesis.android.transport.shownSettingInput
import dev.omnesis.android.ui.common.ActionOutcome
import dev.omnesis.android.ui.common.ActionOutcomeLine
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedConfirmButton
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedMenu
import dev.omnesis.android.ui.common.GroupedProblem
import dev.omnesis.android.ui.common.GroupedSecondaryButton
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.SheetConfirm

@Composable
fun SourceSettingsScreen(
    onBack: () -> Unit,
    onOpenSettings: () -> Unit = {},
    vm: SourceSettingsViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val hasDrafts = (state as? Loadable.Content)?.value?.drafts?.hasChanges() == true
    var confirmingDiscard by remember { mutableStateOf(false) }
    // Leaving with unsaved edits asks first, from the back gesture and the top bar alike.
    BackHandler(enabled = hasDrafts) { confirmingDiscard = true }
    if (confirmingDiscard) {
        DiscardDialog(
            onDiscard = {
                confirmingDiscard = false
                vm.discard()
                onBack()
            },
            onKeep = { confirmingDiscard = false },
        )
    }
    SourceSettingsContent(
        state = state,
        onBack = {
            if (hasDrafts) {
                confirmingDiscard = true
            } else {
                onBack()
            }
        },
        onRetry = vm::load,
        onOpenSettings = onOpenSettings,
        onEdit = vm::edit,
        onSetDraft = vm::setDraft,
        onToggleAdvanced = vm::toggleAdvanced,
        onDiscard = vm::discard,
        onSave = vm::save,
    )
}

/**
 * One source's settings, grouped as the portal groups them: the source's own, Omnesis's, then
 * each hosting device's. Edits stay drafts until saved; Save and resync is offered only when
 * an edited setting reaches existing items through a resync and the source can be read again.
 */
@Composable
fun SourceSettingsContent(
    state: Loadable<SourceSettingsUi>,
    onBack: () -> Unit,
    onRetry: () -> Unit = {},
    onOpenSettings: () -> Unit = {},
    onEdit: (scope: String, name: String, input: SettingDraft) -> Unit = { _, _, _ -> },
    onSetDraft: (scope: String, name: String, draft: SettingDraft?) -> Unit = { _, _, _ -> },
    onToggleAdvanced: () -> Unit = {},
    onDiscard: () -> Unit = {},
    onSave: (resync: Boolean) -> Unit = {},
) {
    val ui = (state as? Loadable.Content)?.value
    SourcePage(
        stringResource(R.string.source_settings_title),
        onBack,
        bottomBar = {
            if (ui != null && (ui.banner != null || ui.drafts.hasChanges() || ui.refused.isNotEmpty())) {
                SaveBar(ui, onDiscard = onDiscard, onSave = onSave)
            }
        },
    ) { modifier ->
        when (state) {
            Loadable.Loading -> LoadingView(modifier, style = LoadingStyle.Cards, label = SourceSettingsCopy.LOADING)
            is Loadable.Error -> GatewayErrorView(
                context = "load the settings",
                error = state.throwable,
                onRetry = onRetry,
                onOpenSettings = onOpenSettings,
                modifier = modifier,
            )
            is Loadable.Content -> SettingsBody(state.value, modifier, onEdit, onSetDraft, onToggleAdvanced)
        }
    }
}

@Composable
private fun SettingsBody(
    ui: SourceSettingsUi,
    modifier: Modifier,
    onEdit: (String, String, SettingDraft) -> Unit,
    onSetDraft: (String, String, SettingDraft?) -> Unit,
    onToggleAdvanced: () -> Unit,
) = SourcePageColumn(modifier) {
    val keepAdvanced = advancedDrafted(ui.view, ui.drafts)
    val (groups, hidden) = settingGroups(ui.view, ui.showAdvanced || keepAdvanced)
    val problems = ui.problems
    PageHeader(ui.label, detail = SourceSettingsCopy.providerNote(ui.view.providerSettings))
    if (groups.isEmpty() && hidden == 0) RowGroup { note(SourceSettingsCopy.EMPTY) }
    // The first setting a save was refused for is brought into view.
    val refused = groups.firstNotNullOfOrNull { group ->
        group.fields.firstOrNull { it.name in ui.refused[group.scope].orEmpty() }?.let { group.scope to it.name }
    }
    groups.forEach { group ->
        RowGroup(header = SourceSettingsCopy.groupTitle(group), footer = SourceSettingsCopy.groupHint(group)) {
            group.fields.forEach { field ->
                row {
                    SettingFieldRow(
                        field = field,
                        current = group.values[field.name],
                        scope = group.scope,
                        draft = ui.drafts[group.scope]?.get(field.name),
                        problem = problems[group.scope].orEmpty()[field.name],
                        enabled = !ui.saving,
                        onInput = { onEdit(group.scope, field.name, it) },
                        onSetDraft = { onSetDraft(group.scope, field.name, it) },
                        modifier = Modifier.shownWhen(refused == group.scope to field.name, ui.refused),
                    )
                }
            }
        }
    }
    // An advanced setting with an unsaved edit stays in view, so the row that would hide it is not offered until
    // the edit goes.
    if ((hidden > 0 || ui.showAdvanced) && !keepAdvanced) {
        RowGroup {
            action(if (ui.showAdvanced) SourceSettingsCopy.HIDE_ADVANCED else SourceSettingsCopy.showAdvanced(hidden), onClick = onToggleAdvanced)
        }
    }
}

/** Scrolls what it is on into view each time [occasion] changes while [wanted]. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Modifier.shownWhen(wanted: Boolean, occasion: Any): Modifier {
    val requester = remember { BringIntoViewRequester() }
    LaunchedEffect(wanted, occasion) { if (wanted) requester.bringIntoView() }
    return bringIntoViewRequester(requester)
}

/**
 * One setting in a group: its input by kind, its help, where its value comes from and what an unsaved edit will do, and
 * [problem], what is wrong with that edit.
 */
@Composable
internal fun SettingFieldRow(
    field: SourceSettingField,
    current: SettingValue?,
    scope: String,
    draft: SettingDraft?,
    problem: String?,
    enabled: Boolean,
    onInput: (SettingDraft) -> Unit,
    onSetDraft: (SettingDraft?) -> Unit,
    modifier: Modifier = Modifier,
) = GroupedContent(modifier) {
    val c = OmTheme.colors
    val editable = isEditableSetting(field)
    val shown = shownSettingInput(field, current, scope, draft)
    if (editable) {
        SettingInput(field, current, scope, shown, problem, enabled, onInput)
    } else {
        Text(field.label, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
        Text(SourceSettingsCopy.readOnlyValue(current), style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
    }
    settingByteSizeHint(field, shown)?.let { Caption(it) }
    problem?.let { GroupedProblem(it) }
    field.help?.takeIf { it.isNotBlank() }?.let { Caption(it) }
    SourceSettingsCopy.meta(field, current, draft, editable)?.let { Caption(it, if (draft == null) c.textSecondary else c.accent) }
    val action = when {
        !editable -> null
        draft != null -> SourceSettingsCopy.UNDO to { onSetDraft(null) }
        canUseInheritedValue(field, current, scope) -> SourceSettingsCopy.RESET to { onSetDraft(SettingDraft.Unset) }
        else -> null
    }
    action?.let { (label, onClick) ->
        Text(
            label,
            Modifier.occupyOneLine().clickable(enabled, role = Role.Button, onClick = onClick).heightIn(min = 48.dp).wrapContentHeight(),
            color = if (enabled) c.accent else c.textMuted,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

/** Lays a 48dp target out as one line of text, centred over it, so the row keeps the same space above and below. */
private fun Modifier.occupyOneLine(): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)
    val height = minOf(placeable.height, 20.sp.roundToPx())
    layout(placeable.width, height) { placeable.place(0, (height - placeable.height) / 2) }
}

@Composable
private fun Caption(text: String, color: Color = OmTheme.colors.textSecondary) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = color)
}

@Composable
private fun SettingInput(
    field: SourceSettingField,
    current: SettingValue?,
    scope: String,
    shown: SettingDraft,
    problem: String?,
    enabled: Boolean,
    onInput: (SettingDraft) -> Unit,
) {
    if (isThreeWaySwitch(field)) {
        val choices = listOf(
            SettingDraft.Unset to SourceSettingsCopy.unsetChoice(inheritedSwitchValue(current, scope)),
            SettingDraft.Flag(true) to SourceSettingsCopy.ON,
            SettingDraft.Flag(false) to SourceSettingsCopy.OFF,
        )
        GroupedMenu(
            field.label,
            selected = (choices.firstOrNull { it.first == shown } ?: choices.first()).second,
            choices = choices.mapIndexed { index, (_, label) -> index.toString() to label },
            enabled = enabled,
        ) { onInput(choices[it.toInt()].first) }
        return
    }
    val text = (shown as? SettingDraft.Text)?.text.orEmpty()
    when (field.kind) {
        "boolean" -> {
            val on = (shown as? SettingDraft.Flag)?.on == true
            Row(
                Modifier
                    .fillMaxWidth()
                    .toggleable(on, enabled, Role.Switch) { onInput(SettingDraft.Flag(it)) }
                    .heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
            ) {
                Text(field.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = OmTheme.colors.textPrimary)
                Switch(on, onCheckedChange = null, enabled = enabled, colors = SwitchDefaults.colors(checkedTrackColor = OmTheme.colors.accent))
            }
        }
        "select" -> {
            val choices = buildList {
                if (!field.required) add("" to SourceSettingsCopy.NONE)
                field.options.forEach { add(it.value to it.label) }
            }
            GroupedMenu(
                field.label,
                selected = choices.firstOrNull { it.first == text }?.second ?: text.ifEmpty { SourceSettingsCopy.NONE },
                choices = choices,
                enabled = enabled,
            ) { onInput(SettingDraft.Text(it)) }
        }
        else -> GroupedTextField(
            field.label,
            text,
            { onInput(SettingDraft.Text(it)) },
            placeholder = when {
                field.kind == "secret" && current?.secretSet == true -> SourceSettingsCopy.SECRET_SET
                !field.placeholder.isNullOrBlank() -> field.placeholder
                else -> SourceSettingsCopy.UNSET_PLACEHOLDER
            },
            secret = field.kind == "secret",
            // One item a line.
            lines = if (field.kind == "list") 2 else 1,
            enabled = enabled,
            problem = problem,
            keyboardType = when (field.kind) {
                "number" -> KeyboardType.Decimal
                "path" -> KeyboardType.Uri
                else -> KeyboardType.Text
            },
        )
    }
}

/** What the last save did, and saving what is not saved yet. It stays in view however long the page is. */
@Composable
private fun SaveBar(ui: SourceSettingsUi, onDiscard: () -> Unit, onSave: (Boolean) -> Unit) {
    val c = OmTheme.colors
    val resyncLabels = if (ui.canResync) resyncSettingLabels(ui.view, ui.drafts) else emptyList()
    val canSave = !ui.saving && !ui.invalid
    Column(Modifier.fillMaxWidth().background(c.bgPrimary)) {
        HorizontalDivider(color = c.borderLight)
        Column(
            Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            val banner = ui.banner ?: SettingsBanner(SourceSettingsCopy.REFUSED, error = true).takeIf { ui.refused.isNotEmpty() }
            banner?.let { saved ->
                ActionOutcomeLine(ActionOutcome(saved.text, failed = saved.error))
                saved.notice?.let { Caption(it) }
            }
            if (ui.drafts.hasChanges()) {
                if (resyncLabels.isNotEmpty()) {
                    Caption(SourceSettingsCopy.saveResyncHint(resyncLabels))
                    GroupedSecondaryButton(SourceSettingsCopy.SAVE_AND_RESYNC, enabled = canSave) { onSave(true) }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                    TextButton(onClick = onDiscard, enabled = !ui.saving) { Text(SourceSettingsCopy.DISCARD, color = c.textSecondary) }
                    GroupedConfirmButton(
                        SheetConfirm(if (ui.saving) SourceSettingsCopy.SAVING else SourceSettingsCopy.SAVE, enabled = canSave) { onSave(false) },
                        Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

@Composable
private fun DiscardDialog(onDiscard: () -> Unit, onKeep: () -> Unit) {
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = onKeep,
        containerColor = c.bgSecondary,
        title = { Text(SourceSettingsCopy.DISCARD_TITLE, color = c.textPrimary) },
        text = { Text(SourceSettingsCopy.DISCARD_MESSAGE, color = c.textSecondary) },
        confirmButton = { TextButton(onClick = onDiscard) { Text(SourceSettingsCopy.DISCARD_CONFIRM, color = c.danger) } },
        dismissButton = { TextButton(onClick = onKeep) { Text(SourceSettingsCopy.KEEP_EDITING, color = c.accent) } },
    )
}
