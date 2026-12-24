// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import dev.omnesis.android.transport.SettingDraft
import dev.omnesis.android.transport.SettingGroup
import dev.omnesis.android.transport.dto.SettingValue
import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.transport.isKnownSettingKind
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** The words of a source's settings screen, the same as the iOS app's `SourceSettingsCopy`. */
internal object SourceSettingsCopy {
    const val LOADING = "Loading settings…"
    const val LEGACY_NOTE = "The computer that reads this source runs an older Omnesis: it lists only some of its settings and does not say what changing them does. Update it to see them all."
    const val UNAVAILABLE_NOTE = "No device that reads this source is connected. Its own settings are shown as stored; they can be changed once one connects."
    const val REFUSED = "Not saved. Check the settings marked in red."
    const val EMPTY = "This source has no settings to change."
    const val NONE = "—"
    const val ON = "On"
    const val OFF = "Off"
    const val SECRET_SET = "Stored. Type to replace it."
    const val SECRET_STORED = "Stored"
    const val UNSET_PLACEHOLDER = "Not set: the source's own default applies"
    const val SOURCE_DEFAULT = "Source default"
    const val UNSAVED = "Changed, not saved yet"
    const val WILL_INHERIT = "Will use the inherited value"
    const val UNDO = "Undo"
    const val RESET = "Use inherited value"
    const val HIDE_ADVANCED = "Hide advanced settings"
    const val DISCARD = "Discard changes"
    const val SAVE = "Save"
    const val SAVE_AND_RESYNC = "Save and resync"
    const val SAVING = "Saving…"
    const val SAVED = "Saved."
    const val SAVED_RESYNC_STARTED = "Saved. The source is being read again in place."
    const val RESYNC_PENDING = "No device that reads this source is connected now. It will be read again when one connects."
    const val DISCARD_TITLE = "Discard changes?"
    const val DISCARD_MESSAGE = "Your changes to these settings have not been saved."
    const val DISCARD_CONFIRM = "Discard"
    const val KEEP_EDITING = "Keep editing"
    const val CHANGED_ELSEWHERE = "These settings changed since you opened them. The current values are shown; save again to apply your changes."

    fun resyncRefused(reason: String) = "The source was not read again: $reason"

    /** The unset position of a three-way switch: the value it inherits when there is one, else the source's own default. */
    fun unsetChoice(inherited: Boolean?): String = when (inherited) {
        null -> SOURCE_DEFAULT
        else -> "Inherited (${if (inherited) ON else OFF})"
    }

    fun showAdvanced(count: Int) = "Show advanced settings ($count)"

    fun saveResyncHint(labels: List<String>) =
        "${labels.joinToString(", ")}: items already here keep the old value until the source is read again. Save and resync reads it again in place; nothing is deleted."

    fun savedResyncSuggested(labels: List<String>) =
        "Saved. ${labels.joinToString(", ")} applies to new items; resync the source to update the ones already here."

    fun groupTitle(group: SettingGroup): String = when (group.kind) {
        SettingGroup.Kind.SOURCE -> "Source settings"
        SettingGroup.Kind.OMNESIS -> "Omnesis settings"
        SettingGroup.Kind.DEVICE ->
            if (group.deviceOnline) "On ${group.deviceName}" else "On ${group.deviceName} (offline)"
    }

    fun groupHint(group: SettingGroup): String? = when (group.kind) {
        SettingGroup.Kind.SOURCE -> null
        SettingGroup.Kind.OMNESIS -> "Every source has these. A value set here applies to this source only."
        SettingGroup.Kind.DEVICE -> "Each device that reads this source keeps its own value."
    }

    /** The note above the settings, when the computer that reads the source says something about them. */
    fun providerNote(state: String?): String? = when (state) {
        "legacy" -> LEGACY_NOTE
        "unavailable" -> UNAVAILABLE_NOTE
        else -> null
    }

    /**
     * The line under a setting, only where it tells the owner something: a value that comes from elsewhere, one that
     * cannot be changed here, and what an unsaved edit will do.
     */
    fun meta(field: SourceSettingField, current: SettingValue?, draft: SettingDraft?, editable: Boolean): String? = when {
        draft != null -> "${if (draft == SettingDraft.Unset) WILL_INHERIT else UNSAVED} · ${change(field)}"
        !editable -> change(field)
        current?.origin in INHERITED -> origin(current?.origin)
        else -> null
    }

    private val INHERITED = setOf("type", "all-sources", "retention")

    /** Where a value comes from, in words. */
    fun origin(origin: String?): String = when (origin) {
        "source" -> "Set for this source"
        "type" -> "Inherited from all sources of this type"
        "all-sources" -> "Inherited from all sources"
        "retention" -> "Inherited from data retention"
        "device" -> "Set on this device"
        else -> "Default"
    }

    /** What changing a setting does, or why it cannot be changed here. */
    fun change(field: SourceSettingField): String = when {
        field.readOnly == "unknown-kind" -> "Update Omnesis to change this setting."
        field.readOnly == "unavailable" -> "Connect a device that reads this source to change it."
        !isKnownSettingKind(field) -> "Update the app to change this setting."
        else -> when (field.change) {
            "fixed" -> "Defines this source. To use another value, add another source."
            "next-sync" -> "Applies from the next sync."
            "resync" -> "Applies to new items; a resync updates the ones already here."
            else -> "The source does not say what changing it does."
        }
    }

    /** The value in effect, read-only, as one line. */
    fun readOnlyValue(current: SettingValue?): String {
        current?.secretSet?.let { return if (it) SECRET_STORED else NONE }
        return when (val value = current?.value) {
            null, JsonNull -> NONE
            is JsonArray -> if (value.isEmpty()) NONE else value.joinToString(", ") { (it as? JsonPrimitive)?.content ?: it.toString() }
            is JsonPrimitive -> when {
                !value.isString && value.booleanOrNull != null -> if (value.booleanOrNull == true) ON else OFF
                value.content.isEmpty() -> NONE
                else -> value.content
            }
            else -> value.toString()
        }
    }
}
