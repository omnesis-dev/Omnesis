// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.ConfigNode
import dev.omnesis.android.transport.settings.ConfigDraft
import dev.omnesis.android.transport.settings.ConfigPath
import dev.omnesis.android.transport.settings.ConfigurationEditor
import dev.omnesis.android.transport.settings.configText
import dev.omnesis.android.transport.settings.editableChildren
import dev.omnesis.android.transport.settings.emptyValue
import dev.omnesis.android.transport.settings.humanizeConfigKey
import dev.omnesis.android.transport.settings.isGroup
import dev.omnesis.android.transport.settings.optionTexts
import dev.omnesis.android.transport.settings.parse
import dev.omnesis.android.transport.settings.sensitive
import dev.omnesis.android.transport.settings.settings
import dev.omnesis.android.transport.settings.title
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSearchField
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.ValueRow
import javax.inject.Inject
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement

@HiltViewModel
class ConfigurationViewModel @Inject constructor(private val session: SessionManager) : ViewModel() {
    private val editor = ConfigurationEditor()
    val state = editor.state

    suspend fun load() {
        session.session?.gatewaySettings?.let { editor.load(it) }
    }

    fun retry() = launch { editor.load(it) }

    fun review() = launch { editor.review(it) }

    fun save() = launch { editor.save(it) }

    fun edit(change: ConfigDraft.() -> ConfigDraft) = editor.edit(change)

    fun discard() = editor.discard()

    fun endReview() = editor.endReview()

    private fun launch(action: suspend (GatewaySettingsClient) -> Unit) {
        val client = session.session?.gatewaySettings ?: return
        viewModelScope.launch { action(client) }
    }
}

/** What the configuration screens can ask for. */
internal data class ConfigurationActions(
    val retry: () -> Unit = {},
    val review: () -> Unit = {},
    val save: () -> Unit = {},
    val endReview: () -> Unit = {},
    val edit: (ConfigDraft.() -> ConfigDraft) -> Unit = {},
)

/** A level of the configuration that is open. */
internal data class ConfigLevel(val node: ConfigNode, val path: ConfigPath)

@Composable
internal fun ConfigurationScreen(navigation: GatewaySettingsNavigation, vm: ConfigurationViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    var levels by remember { mutableStateOf(emptyList<ConfigLevel>()) }
    var leaving by remember { mutableStateOf(false) }
    ReadWhileShown { if (vm.state.value.schema == null) vm.load() }
    val actions = remember(vm) { ConfigurationActions(vm::retry, vm::review, vm::save, vm::endReview, vm::edit) }
    val dirty = state.draft?.dirty == true
    val back = {
        when {
            state.reviewing -> vm.endReview()
            levels.isNotEmpty() -> levels = levels.dropLast(1)
            dirty -> leaving = true
            else -> navigation.onBack()
        }
    }
    BackHandler(state.reviewing || levels.isNotEmpty() || dirty) { back() }
    val open: (ConfigLevel) -> Unit = { levels = levels + it }
    val within = navigation.copy(onBack = back)
    val level = levels.lastOrNull()
    when {
        state.reviewing -> ConfigurationReviewContent(state.draft?.changes.orEmpty(), state.saving, back, vm::save)
        level != null -> ConfigurationLevelContent(state, level, within, actions, open)
        else -> ConfigurationContent(state, within, actions, onOpen = open)
    }
    if (leaving) {
        Confirm(stringResource(R.string.gateway_settings_discard_changes_2), "", stringResource(R.string.gateway_settings_discard_changes), onDismiss = { leaving = false }) {
            vm.discard()
            navigation.onBack()
        }
    }
}

/**
 * Every setting in the gateway's configuration that no other screen owns, drawn from the gateway's
 * own description of them. Edits are held until they are reviewed and saved together.
 */
@Composable
internal fun ConfigurationContent(
    state: ConfigurationEditor.State,
    navigation: GatewaySettingsNavigation,
    actions: ConfigurationActions = ConfigurationActions(),
    initialSearch: String = "",
    onOpen: (ConfigLevel) -> Unit = {},
) {
    var search by remember { mutableStateOf(initialSearch) }
    var setOnly by remember { mutableStateOf(false) }
    val schema = state.schema
    val draft = state.draft
    if (schema == null || draft == null) {
        return GatewaySettingsUnread(
            stringResource(R.string.gateway_settings_advanced_configuration), "load the configuration", state.loadError, navigation.onBack, actions.retry, navigation.onOpenSettings,
        )
    }
    GatewaySettingsPage(stringResource(R.string.gateway_settings_advanced_configuration), navigation.onBack, bottomBar = { SaveBar(state, actions.review) }) {
        Notices(state, actions.retry)
        GroupedSearchField(search, stringResource(R.string.gateway_settings_name_description_or_config_path)) { search = it }
        GroupedSection {
            val all = stringResource(R.string.gateway_settings_all_settings)
            val set = stringResource(R.string.gateway_settings_set_in_config, number(draft.overrides(schema, emptyList())))
            ChoiceRow(stringResource(R.string.gateway_settings_show), listOf(false, true), setOnly, name = { if (it) set else all }, onSelect = { setOnly = it })
        }
        if (search.isBlank() && !setOnly) {
            GroupedSection {
                schema.editableChildren.forEach { child ->
                    NodeRow(child, listOf(child.key.orEmpty()), state, actions, onOpen)
                }
            }
        } else {
            val found = remember(schema, search, setOnly, draft) {
                schema.settings(emptyList(), search.trim()).filter { !setOnly || draft.overrides(it.node, it.path) > 0 }
            }
            if (found.isEmpty()) GroupedSection { NoteRow(stringResource(R.string.gateway_settings_no_settings_match_this_view)) }
            found.groupBy { it.path.dropLast(1) }.forEach { (group, settings) ->
                GroupedSection(group.crumbs()) {
                    settings.forEach { setting ->
                        NodeRow(setting.node, setting.path, state, actions, onOpen)
                    }
                }
            }
        }
    }
}

private fun ConfigPath.crumbs(): String = joinToString(" › ", transform = ::humanizeConfigKey)

/** What the last read, save or change elsewhere means for the edits on screen. */
@Composable
private fun Notices(state: ConfigurationEditor.State, onRetry: () -> Unit) {
    state.loadError?.let { StaleNotice(it, onRetry) }
    state.failure?.let { FailureNotice(it) }
    val saved = state.saved && state.draft?.dirty != true
    if (state.problems.isEmpty() && !state.changedElsewhere && !saved) return
    GroupedSection {
        state.problems.entries.sortedBy { it.key.joinToString(".") }.forEach { (path, message) ->
            NoteRow(if (path.isEmpty()) message else "${path.joinToString(".")}: $message", Tone.DANGER)
        }
        if (state.changedElsewhere) {
            NoteRow(stringResource(R.string.gateway_settings_the_configuration_changed_elsewhere), Tone.WARNING)
        }
        if (saved) NoteRow(stringResource(R.string.gateway_settings_saved), Tone.SUCCESS)
    }
}

/** The unsaved edits, and the way to save them, on every level of the editor. */
@Composable
private fun SaveBar(state: ConfigurationEditor.State, onReview: () -> Unit) {
    val draft = state.draft?.takeIf { it.dirty } ?: return
    val c = OmTheme.colors
    Surface(color = c.bgSecondary) {
        Row(
            Modifier.fillMaxWidth().navigationBarsPadding().padding(OmSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            val correct = draft.rejected.isNotEmpty()
            Text(
                if (correct) stringResource(R.string.gateway_settings_correct_the_highlighted_settings_first) else stringResource(R.string.gateway_settings_unsaved_changes, number(draft.changes.size)),
                style = MaterialTheme.typography.bodySmall,
                color = if (correct) c.danger else c.textPrimary,
                modifier = Modifier.weight(1f),
            )
            Button(onClick = onReview, enabled = draft.canSave && !state.saving) { Text(stringResource(R.string.gateway_settings_review_and_save)) }
        }
    }
}

/** One group of settings, or one record and its entries. */
@Composable
internal fun ConfigurationLevelContent(
    state: ConfigurationEditor.State,
    level: ConfigLevel,
    navigation: GatewaySettingsNavigation,
    actions: ConfigurationActions = ConfigurationActions(),
    onOpen: (ConfigLevel) -> Unit = {},
) = GatewaySettingsPage(name(level.node, level.path), navigation.onBack, bottomBar = { SaveBar(state, actions.review) }) {
    val (node, path) = level
    Notices(state, actions.retry)
    node.description?.let { Note(it) }
    val entry = node.value
    if (entry == null) {
        GroupedSection { node.editableChildren.forEach { child -> NodeRow(child, path + child.key.orEmpty(), state, actions, onOpen) } }
    } else {
        val keys = state.draft?.keys(path).orEmpty()
        if (keys.isEmpty()) GroupedSection { NoteRow(stringResource(R.string.gateway_settings_no_entries)) }
        keys.forEach { key ->
            GroupedSection(key) {
                NodeRow(entry, path + key, state, actions, onOpen)
                ActionRow(stringResource(R.string.gateway_settings_remove_entry), danger = true) { actions.edit { clear(path + key) } }
            }
        }
        NewEntry(keys) { key -> actions.edit { set(path + key, entry.emptyValue) } }
    }
}

@Composable
private fun NewEntry(taken: List<String>, onAdd: (String) -> Unit) = GroupedSection {
    var key by remember { mutableStateOf("") }
    GroupedContent {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            GroupedTextField(stringResource(R.string.gateway_settings_new_name), key, { key = it }, Modifier.weight(1f), keyboardType = KeyboardType.Ascii)
            TextButton(
                enabled = key.isNotBlank() && key.trim() !in taken,
                onClick = {
                    onAdd(key.trim())
                    key = ""
                },
            ) { Text(stringResource(R.string.gateway_settings_add)) }
        }
    }
}

/** A record's entry is named by the owner; every other node by its key. */
private fun name(node: ConfigNode, path: ConfigPath): String = if (node.key == "*") path.last() else node.title

/** One node: a link to its settings, or the setting itself. */
@Composable
private fun NodeRow(
    node: ConfigNode,
    path: ConfigPath,
    state: ConfigurationEditor.State,
    actions: ConfigurationActions,
    onOpen: (ConfigLevel) -> Unit,
) {
    if (!node.isGroup) return SettingRow(node, path, state, actions)
    val count = state.draft?.overrides(node, path) ?: 0
    GroupedRow(
        name(node, path),
        value = if (count > 0) number(count) else null,
        opensPage = true,
        trailing = if (state.problem(path) == null) null else ({ Icon(Icons.Outlined.ErrorOutline, null, tint = OmTheme.colors.danger, modifier = Modifier.size(18.dp)) }),
    ) { onOpen(ConfigLevel(node, path)) }
}

/** One setting: its value or the default it falls back to, and what it does. */
@Composable
private fun SettingRow(node: ConfigNode, path: ConfigPath, state: ConfigurationEditor.State, actions: ConfigurationActions) {
    val value = state.draft?.value(path)
    val label = name(node, path)
    // What is typed, which keeps its own spacing until the draft is read again.
    var text by remember(path, state.generation) { mutableStateOf(state.draft?.rejected?.get(path) ?: configText(value)) }
    Column {
        when {
            node.sensitive -> ValueRow(label, if (value == null) stringResource(R.string.gateway_settings_unset) else stringResource(R.string.gateway_settings_kept_on_the_gateway))
            node.kind == "boolean" -> Choice(label, node, listOf("true", "false"), value, path, actions)
            node.kind == "enum" -> Choice(label, node, node.optionTexts, value, path, actions)
            else -> TextSetting(label, node, path, text, { text = it }, state, actions)
        }
        val notes = listOfNotNull(
            node.description,
            if (value == null && node.defaultValue == null) node.unsetDescription else null,
            limits(node),
        )
        val refused = if (state.draft?.rejected?.containsKey(path) == true) stringResource(R.string.gateway_settings_this_setting_does_not_take_that_value) else null
        val problems = listOfNotNull(refused, state.problem(path))
        if (notes.isNotEmpty() || problems.isNotEmpty()) {
            Column(
                Modifier.padding(start = OmSpacing.lg, end = OmSpacing.lg, bottom = OmSpacing.md),
                verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
            ) {
                notes.forEach { Note(it) }
                problems.forEach { Note(it, Tone.DANGER) }
            }
        }
        if (value != null && node.key != "*" && !node.sensitive) {
            ActionRow(stringResource(R.string.gateway_settings_reset_to_default)) {
                text = ""
                actions.edit { clear(path) }
            }
        }
    }
}

@Composable
private fun Choice(
    label: String,
    node: ConfigNode,
    options: List<String>,
    value: JsonElement?,
    path: ConfigPath,
    actions: ConfigurationActions,
) {
    val names = mapOf("true" to stringResource(R.string.gateway_settings_on), "false" to stringResource(R.string.gateway_settings_off))
    fun shown(option: String) = (if (node.kind == "boolean") names[option] else option)?.ifEmpty { null } ?: "–"
    val default = stringResource(R.string.gateway_settings_default, shown(configText(node.defaultValue)))
    ChoiceRow<String?>(
        label,
        (if (node.key == "*") emptyList() else listOf<String?>(null)) + options,
        value?.let(::configText),
        name = { if (it == null) default else shown(it) },
        onSelect = { picked ->
            val parsed = picked?.let(node::parse)
            actions.edit { if (parsed == null) clear(path) else set(path, parsed) }
        },
    )
}

@Composable
private fun TextSetting(
    label: String,
    node: ConfigNode,
    path: ConfigPath,
    text: String,
    onText: (String) -> Unit,
    state: ConfigurationEditor.State,
    actions: ConfigurationActions,
) {
    val list = node.kind == "stringArray"
    val fallback = configText(node.defaultValue)
    GroupedContent {
        GroupedTextField(
            label,
            text,
            { typed ->
                onText(typed)
                actions.edit { type(path, node, typed) }
            },
            placeholder = if (fallback.isEmpty()) stringResource(R.string.gateway_settings_unset) else stringResource(R.string.gateway_settings_default_2, fallback),
            monospace = true,
            multiline = list,
            // The decimal keyboard has no minus sign.
            keyboardType = if (node.kind == "number" && (node.constraints?.min ?: -1.0) >= 0) KeyboardType.Decimal else KeyboardType.Ascii,
            problem = state.draft?.rejected?.get(path)?.let { stringResource(R.string.gateway_settings_this_setting_does_not_take_that_value) },
        )
        if (list) Note(stringResource(R.string.gateway_settings_one_per_line))
    }
}

/** The bounds the gateway puts on a number. */
@Composable
private fun limits(node: ConfigNode): String? {
    val limits = node.constraints ?: return null
    val parts = listOfNotNull(
        if (limits.int == true) stringResource(R.string.gateway_settings_whole_number) else null,
        limits.min?.let { stringResource(R.string.gateway_settings_minimum, number(it)) },
        limits.exclusiveMin?.let { stringResource(R.string.gateway_settings_greater_than, number(it)) },
        // The largest whole number there is says nothing worth reading.
        limits.max?.takeIf { it < 9e15 }?.let { stringResource(R.string.gateway_settings_maximum, number(it)) },
    )
    return if (parts.isEmpty()) null else stringResource(R.string.gateway_settings_allowed, parts.joinToString(", "))
}

/** What saving will change, before it is written. */
@Composable
internal fun ConfigurationReviewContent(changes: List<ConfigDraft.Change>, saving: Boolean, onBack: () -> Unit, onSave: () -> Unit) =
    GatewaySettingsPage(
        stringResource(R.string.gateway_settings_review_changes),
        onBack,
        actions = {
            TextButton(onClick = onSave, enabled = !saving) { Text(if (saving) stringResource(R.string.gateway_settings_saving) else stringResource(R.string.settings_save)) }
        },
    ) {
        changes.forEach { change ->
            GroupedSection(change.path.crumbs()) {
                ValueRow(stringResource(R.string.gateway_settings_now), reviewText(change.before))
                ValueRow(stringResource(R.string.gateway_settings_after_saving), reviewText(change.after))
            }
        }
    }

@Composable
private fun reviewText(value: JsonElement?): String =
    if (value == null) stringResource(R.string.gateway_settings_default_3) else configText(value).ifEmpty { stringResource(R.string.gateway_settings_empty) }
