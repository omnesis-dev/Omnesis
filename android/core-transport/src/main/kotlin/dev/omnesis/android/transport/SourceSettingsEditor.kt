// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.dto.SettingValue
import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.transport.dto.SourceSettingsChange
import dev.omnesis.android.transport.dto.SourceSettingsChangeResult
import dev.omnesis.android.transport.dto.SourceSettingsView
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

// The editing model behind a source's settings screen: which groups it shows, what an unsaved
// edit is, and the requests that save the edits. Mirrors the portal's `source-settings.js` and
// `setting-field.js`. Nothing here knows any source by name; the gateway's view says what
// each setting is.

/** The scope of the settings every device hosting the source shares. */
const val SHARED_SETTINGS_SCOPE = "shared"

private val KNOWN_SETTING_KINDS = setOf("string", "path", "number", "boolean", "select", "secret", "list")

/** Whether this build can edit a setting of [field]'s kind. A list is known when its element is. */
fun isKnownSettingKind(field: SourceSettingField): Boolean = when {
    field.kind !in KNOWN_SETTING_KINDS -> false
    field.kind == "list" -> field.of?.kind?.let { it in KNOWN_SETTING_KINDS && it != "list" } == true
    else -> true
}

/** Whether [field] can be changed from this app. */
fun isEditableSetting(field: SourceSettingField): Boolean = field.readOnly == null && isKnownSettingKind(field)

/**
 * Whether a switch has three positions: on, off, and unset, which leaves the choice to the
 * source. A switch with a declared default has only two.
 */
fun isThreeWaySwitch(field: SourceSettingField): Boolean =
    field.kind == "boolean" && (field.defaultValue == null || field.defaultValue is JsonNull)

/** An unsaved edit of one setting. */
sealed interface SettingDraft {
    /** A typed value: text, a number as text, a list one entry per line, a choice's value. */
    data class Text(val text: String) : SettingDraft

    /** A switch position. */
    data class Flag(val on: Boolean) : SettingDraft

    /** Clear this scope's own value so the inherited one applies. */
    data object Unset : SettingDraft
}

/** Unsaved edits, by scope ([SHARED_SETTINGS_SCOPE] or a device id), then by setting name. */
typealias SettingDrafts = Map<String, Map<String, SettingDraft>>

/** One group of settings on the screen. [scope] is [SHARED_SETTINGS_SCOPE] or a device id. */
data class SettingGroup(
    val key: String,
    val scope: String,
    val kind: Kind,
    /** The hosting device's name, for a device group. */
    val deviceName: String? = null,
    val deviceOnline: Boolean = true,
    val fields: List<SourceSettingField>,
    val values: Map<String, SettingValue>,
) {
    enum class Kind { SOURCE, OMNESIS, DEVICE }
}

data class SettingGroups(val groups: List<SettingGroup>, val hiddenAdvanced: Int)

/**
 * The groups the editor shows: the source's own shared settings, Omnesis's, then one group
 * per hosting device for the settings each device keeps for itself. Advanced settings are
 * left out unless [showAdvanced]; [SettingGroups.hiddenAdvanced] counts them.
 */
fun settingGroups(view: SourceSettingsView, showAdvanced: Boolean): SettingGroups {
    val shown = view.fields.filter { showAdvanced || !it.advanced }
    val shared = shown.filter { it.scope != "member" }
    val member = shown.filter { it.scope == "member" }
    val groups = buildList {
        add(SettingGroup("shared:source", SHARED_SETTINGS_SCOPE, SettingGroup.Kind.SOURCE, fields = shared.filter { it.owner != "omnesis" }, values = view.shared))
        add(SettingGroup("shared:omnesis", SHARED_SETTINGS_SCOPE, SettingGroup.Kind.OMNESIS, fields = shared.filter { it.owner == "omnesis" }, values = view.shared))
        if (member.isNotEmpty()) {
            view.members.forEach { m ->
                add(SettingGroup("device:${m.deviceId}", m.deviceId, SettingGroup.Kind.DEVICE, m.name, m.online, member, m.values))
            }
        }
    }.filter { it.fields.isNotEmpty() }
    return SettingGroups(groups, view.fields.size - shown.size)
}

/** A value as the text an input shows: a list one entry per line. */
fun settingText(value: JsonElement?): String = when (value) {
    null, JsonNull -> ""
    is JsonArray -> value.joinToString("\n") { settingText(it) }
    is JsonPrimitive -> value.content
    is JsonObject -> value.toString()
}

/** What the input shows when nothing is edited: the saved value, or the default. */
fun savedSettingInput(field: SourceSettingField, current: SettingValue?): SettingDraft {
    val value = current?.value?.takeUnless { it is JsonNull }
    return when {
        isThreeWaySwitch(field) ->
            (value as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull?.let { SettingDraft.Flag(it) } ?: SettingDraft.Unset
        field.kind == "boolean" ->
            SettingDraft.Flag(((value ?: field.defaultValue) as? JsonPrimitive)?.booleanOrNull == true)
        field.kind == "secret" -> SettingDraft.Text(text = "")
        else -> SettingDraft.Text(settingText(value ?: field.defaultValue))
    }
}

/** What the input shows given the saved value and the unsaved [draft]. */
fun shownSettingInput(field: SourceSettingField, current: SettingValue?, draft: SettingDraft?): SettingDraft = when (draft) {
    null -> savedSettingInput(field, current)
    SettingDraft.Unset -> when {
        isThreeWaySwitch(field) -> SettingDraft.Unset
        field.kind == "boolean" -> SettingDraft.Flag(false)
        else -> SettingDraft.Text(text = "")
    }
    else -> draft
}

/**
 * The draft after the input shows [input]. Putting the saved value back is no change; the
 * three-way switch's "source default" clears the source's own value.
 */
fun nextSettingDraft(field: SourceSettingField, current: SettingValue?, draft: SettingDraft?, input: SettingDraft): SettingDraft? =
    if (input == savedSettingInput(field, current) && draft != SettingDraft.Unset) null else input

/** Whether "Use inherited value" is offered: the value is this scope's own and may be cleared. */
fun canUseInheritedValue(field: SourceSettingField, current: SettingValue?): Boolean =
    isEditableSetting(field) && !field.required && (current?.origin == "source" || current?.origin == "device")

/** [draft] as the value the gateway reads. A list goes as its non-blank lines; the gateway parses text. */
fun settingWireValue(field: SourceSettingField?, draft: SettingDraft): JsonElement = when (draft) {
    is SettingDraft.Flag -> JsonPrimitive(draft.on)
    is SettingDraft.Text ->
        if (field?.kind == "list") {
            JsonArray(draft.text.lines().map(String::trim).filter(String::isNotEmpty).map(::JsonPrimitive))
        } else JsonPrimitive(draft.text)
    SettingDraft.Unset -> JsonNull
}

/** The draft map after setting [name] in [scope] to [draft], or dropping it when null. */
fun SettingDrafts.withDraft(scope: String, name: String, draft: SettingDraft?): SettingDrafts {
    val entries = (this[scope] ?: emptyMap()).toMutableMap()
    if (draft == null) entries.remove(name) else entries[name] = draft
    return this + (scope to entries.toMap())
}

/** Whether any edit is pending. */
fun SettingDrafts.hasChanges(): Boolean = values.any { it.isNotEmpty() }

/** One request per scope that has edits: the shared settings first, then each device's own. */
fun settingChanges(view: SourceSettingsView, drafts: SettingDrafts): List<SourceSettingsChange> {
    val byName = view.fields.associateBy { it.name }
    return drafts.entries
        .filter { it.value.isNotEmpty() }
        // Shared first: a device's own value is read against them.
        .sortedBy { if (it.key == SHARED_SETTINGS_SCOPE) 0 else 1 }
        .map { (scope, entries) ->
            val set = entries.filterValues { it != SettingDraft.Unset }.mapValues { (name, d) -> settingWireValue(byName[name], d) }
            val unset = entries.filterValues { it == SettingDraft.Unset }.keys.toList()
            SourceSettingsChange(
                deviceId = scope.takeUnless { it == SHARED_SETTINGS_SCOPE },
                set = set.takeIf { it.isNotEmpty() },
                unset = unset.takeIf { it.isNotEmpty() },
            )
        }
}

/** The labels of the edited settings that only reach items already collected through a resync. */
fun resyncSettingLabels(view: SourceSettingsView, drafts: SettingDrafts): List<String> {
    val byName = view.fields.associateBy { it.name }
    return drafts.values.flatMap { it.keys }
        .mapNotNull { byName[it]?.takeIf { f -> f.change == "resync" }?.label }
        .distinct()
}

/** How a save ended. */
sealed interface SettingsSaveOutcome {
    /** Every edit was saved. */
    data class Saved(
        val settings: SourceSettingsView,
        val resyncSuggested: List<String>,
        val resyncStarted: Boolean,
    ) : SettingsSaveOutcome

    /**
     * The stored settings changed since [SourceSettingsView.revision] was read. The edits
     * that did not go through are [remaining]; the caller reads the settings again.
     */
    data class Changed(val remaining: SettingDrafts) : SettingsSaveOutcome

    /** A request was refused. [settings] is the view after the requests that went through. */
    data class Failed(
        val settings: SourceSettingsView,
        val remaining: SettingDrafts,
        val error: Throwable,
    ) : SettingsSaveOutcome
}

/**
 * Save [drafts] with one request per scope, each carrying the revision the previous answer
 * gave, and [resync] on the last only. What is saved leaves the drafts, so a refusal further
 * on keeps only the edits that did not go through.
 */
suspend fun saveSourceSettings(
    view: SourceSettingsView,
    drafts: SettingDrafts,
    resync: Boolean,
    patch: suspend (SourceSettingsChange) -> SourceSettingsChangeResult,
): SettingsSaveOutcome {
    val changes = settingChanges(view, drafts)
    var current = view
    var remaining = drafts
    val suggested = LinkedHashSet<String>()
    var started = false
    for ((i, change) in changes.withIndex()) {
        val isLast = i == changes.lastIndex
        val result = try {
            patch(change.copy(revision = current.revision, resync = if (resync && isLast) true else null))
        } catch (e: GatewayException) {
            return if (e is GatewayException.ServerError && e.code == SETTINGS_CHANGED) {
                SettingsSaveOutcome.Changed(remaining)
            } else SettingsSaveOutcome.Failed(current, remaining, e)
        }
        current = result.settings
        suggested += result.resyncSuggested
        started = started || result.resyncStarted
        remaining = remaining - (change.deviceId ?: SHARED_SETTINGS_SCOPE)
    }
    return SettingsSaveOutcome.Saved(current, suggested.toList(), started)
}

/** The refusal code of a change that names a revision the stored settings have moved past. */
const val SETTINGS_CHANGED = "SETTINGS_CHANGED"
