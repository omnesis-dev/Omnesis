// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.ConfigNode
import dev.omnesis.android.transport.dto.GatewayConfiguration
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import java.math.BigDecimal
import java.util.Locale

typealias ConfigPath = List<String>

/**
 * The owner's configuration with edits not saved yet. Edits are held by setting, so a
 * configuration changed elsewhere can be taken in underneath them. Mirrors the iOS `ConfigDraft`.
 */
data class ConfigDraft(
    val config: JsonObject,
    val version: Int?,
    /** What each edited setting becomes; null takes it out, so its default applies. */
    val edits: Map<ConfigPath, JsonElement?> = emptyMap(),
    /** Text that is not a value the setting takes, kept as typed. */
    val rejected: Map<ConfigPath, String> = emptyMap(),
) {
    constructor(configuration: GatewayConfiguration) : this(configuration.config ?: EMPTY, configuration.version)

    data class Change(val path: ConfigPath, val before: JsonElement?, val after: JsonElement?)

    /** The value set in the configuration, with the edits applied; null when the default applies. */
    fun value(path: ConfigPath): JsonElement? {
        for (depth in path.size downTo 1) {
            val edited = path.take(depth)
            if (edited in edits) return edits[edited]?.let { read(it, path.drop(depth)) }
        }
        return read(config, path)
    }

    /** The names in a record, with added ones and without removed ones. */
    fun keys(path: ConfigPath): List<String> {
        val keys = (value(path) as? JsonObject)?.keys.orEmpty().toMutableSet()
        for ((edited, edit) in edits) {
            if (edited.size <= path.size || edited.take(path.size) != path) continue
            val key = edited[path.size]
            if (edited.size == path.size + 1 && edit == null) keys -= key else keys += key
        }
        return keys.sorted()
    }

    /** How many settings under a node are set. */
    fun overrides(node: ConfigNode, path: ConfigPath): Int = when {
        node.ownedBy != null -> 0
        node.kind == "object" -> node.editableChildren.sumOf { overrides(it, path + it.key.orEmpty()) }
        node.kind == "record" -> node.value?.let { entry -> keys(path).sumOf { overrides(entry, path + it).coerceAtLeast(1) } } ?: 0
        else -> if (value(path) == null) 0 else 1
    }

    fun set(path: ConfigPath, value: JsonElement): ConfigDraft =
        copy(edits = if (read(config, path) == value) edits - listOf(path) else edits + (path to value), rejected = rejected - listOf(path))

    fun clear(path: ConfigPath): ConfigDraft {
        val kept = edits.filterKeys { it.take(path.size) != path }
        return copy(
            edits = if (read(config, path) != null) kept + (path to null) else kept,
            rejected = rejected.filterKeys { it.take(path.size) != path },
        )
    }

    /** Takes what was typed for one setting: a value it accepts, nothing, or text to correct. */
    fun type(path: ConfigPath, node: ConfigNode, text: String): ConfigDraft {
        if (text.isBlank()) return clear(path)
        return node.parse(text)?.let { set(path, it) } ?: copy(rejected = rejected + (path to text))
    }

    fun discard(): ConfigDraft = copy(edits = emptyMap(), rejected = emptyMap())

    /** Moves to the configuration as it is now, keeping the edits that still change something. */
    fun rebase(configuration: GatewayConfiguration): ConfigDraft {
        val next = configuration.config ?: EMPTY
        return copy(config = next, version = configuration.version, edits = edits.filter { (path, edit) -> read(next, path) != edit })
    }

    val changes: List<Change>
        get() = edits.keys.sortedBy { it.joinToString("\u0000") }.map { Change(it, read(config, it), if (edits[it] == null) null else value(it)) }

    val canSave: Boolean get() = edits.isNotEmpty() && rejected.isEmpty()
    val dirty: Boolean get() = edits.isNotEmpty() || rejected.isNotEmpty()

    /** The merge patch: a null takes a setting out. */
    val patch: JsonObject
        // Outer settings first, so what was set inside a new entry is written into it.
        get() = edits.entries.sortedBy { it.key.size }.fold(EMPTY) { patch, (path, edit) ->
            write(edit ?: JsonNull, patch, path) as JsonObject
        }

    companion object {
        private val EMPTY = JsonObject(emptyMap())

        /** The reasons a refused save gives, by the setting each names. */
        fun problems(error: Throwable?): Map<ConfigPath, String> {
            val details = (error as? GatewayException.ServerError)?.detail as? JsonArray ?: return emptyMap()
            val found = mutableMapOf<ConfigPath, String>()
            for (detail in details) {
                val fields = detail as? JsonObject ?: continue
                val message = (fields["message"] as? JsonPrimitive)?.contentOrNull ?: continue
                val pointer = (fields["path"] as? JsonPrimitive)?.contentOrNull.orEmpty()
                val path = pointer.split('/').filter { it.isNotEmpty() }.map { it.replace("~1", "/").replace("~0", "~") }
                found.merge(path, message) { first, second -> "$first $second" }
            }
            return found
        }

        private fun read(value: JsonElement, path: ConfigPath): JsonElement? =
            path.fold(value as JsonElement?) { at, key -> (at as? JsonObject)?.get(key) }

        private fun write(value: JsonElement, target: JsonElement?, path: ConfigPath): JsonElement {
            val key = path.firstOrNull() ?: return value
            val fields = (target as? JsonObject).orEmpty()
            return JsonObject(fields + (key to write(value, fields[key], path.drop(1))))
        }
    }
}

private val ACRONYMS =
    setOf("http", "https", "url", "sql", "api", "ttl", "cors", "ws", "id", "ids", "db", "ocr", "mcp", "ui", "ip", "tls", "ms", "bm25")
private val DURATION = Regex("unlimited|\\d+|\\d+(\\.\\d+)?\\s*(ms|s|m|h|d|M|y)")
private val SENSITIVE = Regex("password|secret|credential|apikey|privatekey|token$")
private val CAMEL = Regex("([a-z0-9])([A-Z])")

/** A setting's key as words: spaced and capitalised. */
fun humanizeConfigKey(key: String): String =
    key.replace(CAMEL, "$1 $2").replace('_', ' ').replace('-', ' ').split(' ').filter { it.isNotEmpty() }
        .mapIndexed { index, word ->
            val lower = word.lowercase(Locale.ROOT)
            when {
                lower in ACRONYMS -> lower.uppercase(Locale.ROOT)
                index == 0 -> lower.replaceFirstChar { it.uppercase(Locale.ROOT) }
                else -> lower
            }
        }.joinToString(" ")

val ConfigNode.title: String get() = humanizeConfigKey(key.orEmpty())
val ConfigNode.isGroup: Boolean get() = kind == "object" || kind == "record"

/** The values a setting offers, as text. */
val ConfigNode.optionTexts: List<String> get() = options.orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }

/**
 * The children this editor changes. A setting another screen owns stays there; so do sources,
 * whose own settings screens check a value against the source before saving it.
 */
val ConfigNode.editableChildren: List<ConfigNode>
    get() = children.orEmpty().filter {
        it.ownedBy == null && it.path != listOf("sources") && (it.kind != "object" || it.editableChildren.isNotEmpty())
    }

/** A credential is changed on the gateway and never shown here. */
val ConfigNode.sensitive: Boolean get() = kind == "string" && SENSITIVE.containsMatchIn(key.orEmpty().lowercase(Locale.ROOT))

/** The value [text] stands for, or null when this setting does not take it. */
fun ConfigNode.parse(text: String): JsonElement? {
    val trimmed = text.trim()
    return when (kind) {
        "number" -> trimmed.toDoubleOrNull()?.takeIf { it.isFinite() && accepts(it) }?.let {
            if (it == Math.rint(it) && Math.abs(it) < 9e15) JsonPrimitive(it.toLong()) else JsonPrimitive(it)
        }
        "duration" -> JsonPrimitive(trimmed).takeIf { DURATION.matches(trimmed) }
        "stringArray" -> JsonArray(text.lines().map { it.trim() }.filter { it.isNotEmpty() }.map(::JsonPrimitive))
        "enum" -> options.orEmpty().firstOrNull { (it as? JsonPrimitive)?.contentOrNull == trimmed }
        "boolean" -> trimmed.toBooleanStrictOrNull()?.let(::JsonPrimitive)
        else -> JsonPrimitive(trimmed)
    }
}

private fun ConfigNode.accepts(number: Double): Boolean {
    val limits = constraints ?: return true
    return !(limits.int == true && number != Math.rint(number)) && !(limits.min != null && number < limits.min) &&
        !(limits.exclusiveMin != null && number <= limits.exclusiveMin) && !(limits.max != null && number > limits.max)
}

/** A value as the field shows it: a list has one item per line. */
fun configText(value: JsonElement?): String = when (value) {
    null, JsonNull -> ""
    is JsonPrimitive -> when {
        value.isString || value.booleanOrNull != null -> value.content
        else -> value.content.toBigDecimalOrNull()?.let(BigDecimal::stripTrailingZeros)?.toPlainString() ?: value.content
    }
    is JsonArray -> value.joinToString("\n") { configText(it) }
    is JsonObject -> value.keys.sorted().joinToString(", ")
}

/** What a new record entry starts as, for the owner to fill in. */
val ConfigNode.emptyValue: JsonElement
    get() = when (kind) {
        "object", "record" -> JsonObject(emptyMap())
        "number" -> JsonPrimitive(Math.ceil(constraints?.min ?: constraints?.exclusiveMin?.plus(1) ?: 1.0).toLong())
        "boolean" -> JsonPrimitive(false)
        "stringArray" -> JsonArray(emptyList())
        "enum" -> options?.firstOrNull() ?: JsonPrimitive("")
        else -> JsonPrimitive("")
    }

data class ConfigSetting(val node: ConfigNode, val path: ConfigPath)

/** The settings, and records of settings, at or under this node that answer a search. */
fun ConfigNode.settings(path: ConfigPath, search: String): List<ConfigSetting> {
    if (kind != "object") return if (matches(search)) listOf(ConfigSetting(this, path)) else emptyList()
    // A group that is itself what was searched for shows everything in it.
    val whole = search.isNotEmpty() && path.isNotEmpty() && title.contains(search, ignoreCase = true)
    return editableChildren.flatMap { it.settings(path + it.key.orEmpty(), if (whole) "" else search) }
}

private fun ConfigNode.matches(search: String): Boolean =
    search.isEmpty() || listOf(title, description.orEmpty(), path.joinToString(".")).any { it.contains(search, ignoreCase = true) } ||
        children.orEmpty().any { it.matches(search) }
