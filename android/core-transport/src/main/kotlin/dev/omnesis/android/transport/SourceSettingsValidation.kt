// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.transport.dto.SourceSettingsView
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.Locale

// The checks the settings editor makes before a save, the same as the portal's: a setting's
// declaration says what its value may be, so a value it refuses is shown under the setting and
// Save waits until it is fixed. What only the gateway or a device can check (a folder exists, a
// duration parses) comes back from the save, and is shown under the setting it names.

/** The words of a refused value. */
object SettingProblemCopy {
    fun required(label: String) = "$label is required"
    fun number(label: String) = "$label must be a number"
    fun integer(label: String) = "$label must be a whole number"
    fun min(label: String, min: Double) = "$label must be at least ${plainNumber(min)}"
    fun max(label: String, max: Double) = "$label must be at most ${plainNumber(max)}"
    fun maxLength(label: String, max: Int) = "$label must be at most $max characters"
    fun option(label: String) = "Choose one of the options for $label"
    fun pattern(label: String) = "$label is not in the expected form"

    private fun plainNumber(n: Double): String = if (n == Math.rint(n) && kotlin.math.abs(n) < 1e15) n.toLong().toString() else n.toString()
}

/**
 * What is wrong with [draft] as a value of [field], or null when nothing is: required, number
 * range, whole number, length, option and pattern. A switch is always valid; a list's entries are
 * checked where it is saved.
 */
fun settingValueProblem(field: SourceSettingField, draft: SettingDraft): String? {
    val text = (draft as? SettingDraft.Text)?.text ?: return null
    val value = text.trim()
    if (value.isEmpty()) return if (field.required && field.kind != "secret") SettingProblemCopy.required(field.label) else null
    if (field.kind == "number") {
        val n = value.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return SettingProblemCopy.number(field.label)
        if (field.integer && n != Math.rint(n)) return SettingProblemCopy.integer(field.label)
        field.min?.let { if (n < it) return SettingProblemCopy.min(field.label, it) }
        field.max?.let { if (n > it) return SettingProblemCopy.max(field.label, it) }
    }
    field.maxLength?.let { if (value.length > it) return SettingProblemCopy.maxLength(field.label, it) }
    if (field.kind == "select" && field.options.none { it.value == value }) return SettingProblemCopy.option(field.label)
    val pattern = field.pattern
    if (pattern != null && field.kind != "list") {
        // A pattern this device cannot compile is left to the gateway.
        val regex = runCatching { Regex(pattern) }.getOrNull()
        if (regex != null && !regex.containsMatchIn(value)) return field.patternHint ?: SettingProblemCopy.pattern(field.label)
    }
    return null
}

/** What is wrong with each drafted value, by scope then setting name. */
fun settingDraftProblems(view: SourceSettingsView, drafts: SettingDrafts): Map<String, Map<String, String>> {
    val byName = view.fields.associateBy { it.name }
    return drafts.mapValues { (_, entries) ->
        entries.mapNotNull { (name, draft) ->
            byName[name]?.let { settingValueProblem(it, draft) }?.let { name to it }
        }.toMap()
    }.filterValues { it.isNotEmpty() }
}

/**
 * The gateway's reasons for refusing values, by setting name: a 400 whose envelope's `detail`
 * lists `{ path, message }` per value. Only paths naming a setting of [view] are kept; empty when
 * the refusal names none, so the caller shows its message instead.
 */
fun settingFieldProblems(error: Throwable, view: SourceSettingsView): Map<String, String> {
    val refusal = error as? GatewayException.ServerError ?: return emptyMap()
    if (refusal.status != 400) return emptyMap()
    val issues = refusal.detail as? JsonArray ?: return emptyMap()
    val names = view.fields.mapTo(HashSet()) { it.name }
    val problems = LinkedHashMap<String, String>()
    for (issue in issues) {
        val obj = issue as? JsonObject ?: continue
        val path = (obj["path"] as? JsonPrimitive)?.content ?: continue
        val message = (obj["message"] as? JsonPrimitive)?.content ?: continue
        val name = path.trimStart('/').takeWhile { it != '/' && it != '.' && it != '[' }
        if (name in names) problems.putIfAbsent(name, message)
    }
    return problems
}

/**
 * Whether a number counts bytes, so it is shown with a readable size: its declared unit, or,
 * from a gateway that sends none, a name ending in "Bytes" as the framework names such settings.
 */
fun isByteCountSetting(field: SourceSettingField): Boolean =
    field.kind == "number" && (field.unit?.let { it == "bytes" } ?: field.name.endsWith("Bytes"))

/** A byte count in binary units with at most one decimal: 26214400 is "25 MB", 1536 is "1.5 KB". */
fun byteSizeText(bytes: Double): String {
    if (bytes < 1024) return "${bytes.toLong()} bytes"
    val units = listOf("KB", "MB", "GB", "TB")
    var value = bytes / 1024
    var unit = 0
    while (value >= 1024 && unit < units.lastIndex) {
        value /= 1024
        unit += 1
    }
    val rounded = Math.round(value * 10) / 10.0
    val text = if (rounded == Math.rint(rounded)) rounded.toLong().toString() else String.format(Locale.ROOT, "%.1f", rounded)
    return "$text ${units[unit]}"
}

/** The readable size beside a byte-count setting's input, or null when it counts no bytes or is not a number. */
fun settingByteSizeHint(field: SourceSettingField, input: SettingDraft): String? {
    if (!isByteCountSetting(field)) return null
    val bytes = (input as? SettingDraft.Text)?.text?.trim()?.toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0 } ?: return null
    return byteSizeText(bytes)
}
