// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.SettingDraft
import dev.omnesis.android.transport.SettingGroup
import dev.omnesis.android.transport.advancedDrafted
import dev.omnesis.android.transport.canUseInheritedValue
import dev.omnesis.android.transport.hasChanges
import dev.omnesis.android.transport.inheritedSwitchValue
import dev.omnesis.android.transport.isEditableSetting
import dev.omnesis.android.transport.isThreeWaySwitch
import dev.omnesis.android.transport.resyncSettingLabels
import dev.omnesis.android.transport.settingByteSizeHint
import dev.omnesis.android.transport.settingGroups
import dev.omnesis.android.transport.shownSettingInput
import dev.omnesis.android.transport.dto.SettingValue
import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.Loadable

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
@OptIn(ExperimentalMaterial3Api::class)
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
    val c = OmTheme.colors
    val ui = (state as? Loadable.Content)?.value
    val hasDrafts = ui?.drafts?.hasChanges() == true
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back", tint = c.accent)
                    }
                },
                title = {
                    Text(
                        ui?.let { SourceSettingsCopy.title(it.label) } ?: "Settings",
                        style = MaterialTheme.typography.titleMedium,
                        color = c.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = c.bgPrimary),
            )
        },
        bottomBar = {
            if (ui != null && hasDrafts) {
                SaveBar(ui, onDiscard = onDiscard, onSave = onSave)
            }
        },
    ) { padding ->
        when (state) {
            Loadable.Loading -> LoadingView(Modifier.padding(padding), style = LoadingStyle.Cards, label = SourceSettingsCopy.LOADING)
            is Loadable.Error -> GatewayErrorView(
                context = "read the settings",
                error = state.throwable,
                onRetry = onRetry,
                onOpenSettings = onOpenSettings,
                modifier = Modifier.padding(padding),
            )
            is Loadable.Content -> SettingsBody(
                state.value,
                Modifier.padding(padding),
                onEdit = onEdit,
                onSetDraft = onSetDraft,
                onToggleAdvanced = onToggleAdvanced,
            )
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
) {
    val c = OmTheme.colors
    val keepAdvanced = advancedDrafted(ui.view, ui.drafts)
    val (groups, hidden) = settingGroups(ui.view, ui.showAdvanced || keepAdvanced)
    val problems = ui.problems
    Column(
        modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.sm),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        when (ui.view.providerSettings) {
            "legacy" -> Hint(SourceSettingsCopy.LEGACY_NOTE)
            "unavailable" -> Hint(SourceSettingsCopy.UNAVAILABLE_NOTE)
        }
        if (groups.isEmpty() && hidden == 0) Hint(SourceSettingsCopy.EMPTY)
        groups.forEach { group ->
            GroupSection(group, ui, problems[group.scope].orEmpty(), onEdit, onSetDraft)
        }
        // An advanced setting with an unsaved edit stays in view, so the toggle that would hide it
        // is not offered until the edit goes.
        if ((hidden > 0 || ui.showAdvanced) && !keepAdvanced) {
            TextButton(onClick = onToggleAdvanced, contentPadding = PaddingValues(0.dp)) {
                Text(
                    if (ui.showAdvanced) SourceSettingsCopy.HIDE_ADVANCED else SourceSettingsCopy.showAdvanced(hidden),
                    color = c.accent,
                    fontSize = 14.sp,
                )
            }
        }
        ui.banner?.let { Banner(it) }
        Spacer(Modifier.size(OmSpacing.lg))
    }
}

@Composable
private fun GroupSection(
    group: SettingGroup,
    ui: SourceSettingsUi,
    problems: Map<String, String>,
    onEdit: (String, String, SettingDraft) -> Unit,
    onSetDraft: (String, String, SettingDraft?) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        SectionHeaderRule(SourceSettingsCopy.groupTitle(group))
        SourceSettingsCopy.groupHint(group)?.let { Hint(it) }
        group.fields.forEachIndexed { i, field ->
            if (i > 0) HorizontalDivider(color = OmTheme.colors.borderLight)
            SettingFieldRow(
                field = field,
                current = group.values[field.name],
                scope = group.scope,
                draft = ui.drafts[group.scope]?.get(field.name),
                problem = problems[field.name],
                enabled = !ui.saving,
                onInput = { onEdit(group.scope, field.name, it) },
                onSetDraft = { onSetDraft(group.scope, field.name, it) },
            )
        }
    }
}

/**
 * One setting: its input by kind, help, where its value comes from and what changing it does,
 * and [problem], what is wrong with its unsaved value.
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
) {
    val c = OmTheme.colors
    val editable = isEditableSetting(field)
    val shown = shownSettingInput(field, current, scope, draft)
    val twoWaySwitch = editable && field.kind == "boolean" && !isThreeWaySwitch(field)
    // A text field carries its own label; every other input is labelled above it.
    val textField = editable && field.kind != "boolean" && field.kind != "select"
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (!textField) Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                field.label,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = c.textPrimary,
                modifier = Modifier.weight(1f),
            )
            if (twoWaySwitch) {
                Switch(
                    checked = (shown as? SettingDraft.Flag)?.on == true,
                    onCheckedChange = { onInput(SettingDraft.Flag(it)) },
                    enabled = enabled,
                    modifier = Modifier.semantics { contentDescription = field.label },
                )
            }
        }
        when {
            !editable -> Text(SourceSettingsCopy.readOnlyValue(current), fontSize = 14.sp, color = c.textSecondary)
            twoWaySwitch -> Unit
            else -> SettingInput(field, current, scope, shown, problem != null, enabled, onInput)
        }
        settingByteSizeHint(field, shown)?.let { Text(it, fontSize = 12.sp, color = c.textSecondary) }
        problem?.let { Text(it, fontSize = 12.sp, lineHeight = 16.sp, color = c.danger) }
        field.help?.takeIf { it.isNotBlank() }?.let { Text(it, fontSize = 12.sp, lineHeight = 16.sp, color = c.textSecondary) }
        val status = when {
            draft == SettingDraft.Unset -> SourceSettingsCopy.WILL_INHERIT
            draft != null -> SourceSettingsCopy.UNSAVED
            else -> SourceSettingsCopy.origin(current?.origin)
        }
        Text(
            text = "$status · ${SourceSettingsCopy.change(field)}",
            fontSize = 12.sp,
            lineHeight = 16.sp,
            color = if (draft != null) c.accent else c.textMuted,
        )
        if (editable) {
            val action = when {
                draft != null -> SourceSettingsCopy.UNDO to { onSetDraft(null) }
                canUseInheritedValue(field, current, scope) -> SourceSettingsCopy.RESET to { onSetDraft(SettingDraft.Unset) }
                else -> null
            }
            action?.let { (label, onClick) ->
                TextButton(onClick = onClick, enabled = enabled, contentPadding = PaddingValues(0.dp)) {
                    Text(label, color = if (enabled) c.accent else c.textMuted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SettingInput(
    field: SourceSettingField,
    current: SettingValue?,
    scope: String,
    shown: SettingDraft,
    invalid: Boolean,
    enabled: Boolean,
    onInput: (SettingDraft) -> Unit,
) {
    if (isThreeWaySwitch(field)) {
        val choices = listOf(
            SettingDraft.Unset to SourceSettingsCopy.unsetChoice(inheritedSwitchValue(current, scope)),
            SettingDraft.Flag(true) to SourceSettingsCopy.ON,
            SettingDraft.Flag(false) to SourceSettingsCopy.OFF,
        )
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            choices.forEachIndexed { i, (value, label) ->
                SegmentedButton(
                    selected = shown == value,
                    onClick = { onInput(value) },
                    enabled = enabled,
                    shape = SegmentedButtonDefaults.itemShape(i, choices.size),
                    label = { Text(label, fontSize = 13.sp, maxLines = 1) },
                )
            }
        }
        return
    }
    val text = (shown as? SettingDraft.Text)?.text.orEmpty()
    when (field.kind) {
        "select" -> {
            val choices = buildList {
                if (!field.required) add("" to SourceSettingsCopy.NONE)
                field.options.forEach { add(it.value to it.label) }
            }
            ChoiceDropdown(
                selected = choices.firstOrNull { it.first == text }?.second ?: text.ifEmpty { SourceSettingsCopy.NONE },
                choices = choices,
                enabled = enabled,
                onSelect = { onInput(SettingDraft.Text(it)) },
            )
        }
        else -> {
            val placeholder = when {
                field.kind == "secret" && current?.secretSet == true -> SourceSettingsCopy.SECRET_SET
                !field.placeholder.isNullOrBlank() -> field.placeholder
                text.isEmpty() -> SourceSettingsCopy.UNSET_PLACEHOLDER
                else -> ""
            }
            val list = field.kind == "list"
            OutlinedTextField(
                value = text,
                onValueChange = { onInput(SettingDraft.Text(it)) },
                label = { Text(field.label) },
                placeholder = { Text(placeholder.orEmpty(), fontSize = 14.sp) },
                isError = invalid,
                singleLine = !list,
                minLines = if (list) 3 else 1,
                enabled = enabled,
                textStyle = MaterialTheme.typography.bodyMedium,
                visualTransformation = if (field.kind == "secret") PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = when (field.kind) {
                    "secret" -> KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false)
                    "number" -> KeyboardOptions(keyboardType = KeyboardType.Decimal)
                    "path" -> KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false)
                    else -> KeyboardOptions.Default
                },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
internal fun ChoiceDropdown(
    selected: String,
    choices: List<Pair<String, String>>,
    enabled: Boolean,
    onSelect: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { expanded = true }, enabled = enabled, modifier = Modifier.fillMaxWidth()) {
            Text(selected, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, color = OmTheme.colors.textPrimary)
            Icon(Icons.Filled.ArrowDropDown, contentDescription = null, modifier = Modifier.size(18.dp))
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            choices.forEach { (value, label) ->
                DropdownMenuItem(text = { Text(label) }, onClick = { expanded = false; onSelect(value) })
            }
        }
    }
}

@Composable
private fun SaveBar(ui: SourceSettingsUi, onDiscard: () -> Unit, onSave: (Boolean) -> Unit) {
    val c = OmTheme.colors
    val resyncLabels = if (ui.canResync) resyncSettingLabels(ui.view, ui.drafts) else emptyList()
    val canSave = !ui.saving && !ui.invalid
    Surface(color = c.bgSecondary) {
        Column(
            Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = OmSpacing.lg, vertical = OmSpacing.sm),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            if (resyncLabels.isNotEmpty()) Hint(SourceSettingsCopy.saveResyncHint(resyncLabels))
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onDiscard, enabled = !ui.saving) {
                    Text(SourceSettingsCopy.DISCARD, color = c.textSecondary, fontSize = 13.sp)
                }
                Spacer(Modifier.weight(1f))
                if (resyncLabels.isNotEmpty()) {
                    OutlinedButton(onClick = { onSave(true) }, enabled = canSave) {
                        Text(SourceSettingsCopy.SAVE_AND_RESYNC, fontSize = 13.sp)
                    }
                    Spacer(Modifier.width(OmSpacing.sm))
                }
                Button(onClick = { onSave(false) }, enabled = canSave) {
                    Text(if (ui.saving) SourceSettingsCopy.SAVING else SourceSettingsCopy.SAVE, fontSize = 13.sp)
                }
            }
        }
    }
}

@Composable
private fun Banner(banner: SettingsBanner) {
    val c = OmTheme.colors
    val tint = if (banner.error) c.danger else c.success
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Top) {
            Icon(
                if (banner.error) Icons.Filled.Warning else Icons.Outlined.CheckCircle,
                contentDescription = null,
                tint = tint,
                modifier = Modifier.size(14.dp).padding(top = 1.dp),
            )
            Text(banner.text, fontSize = 13.sp, color = tint)
        }
        banner.notice?.let { notice ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Top) {
                Icon(Icons.Outlined.Info, contentDescription = null, tint = c.textSecondary, modifier = Modifier.size(14.dp).padding(top = 1.dp))
                Text(notice, fontSize = 13.sp, color = c.textSecondary)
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

@Composable
private fun Hint(text: String) {
    Text(text, fontSize = 12.sp, lineHeight = 16.sp, color = OmTheme.colors.textSecondary)
}
