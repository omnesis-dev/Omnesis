// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import java.time.Instant

/*
 * Reading a record one field at a time. A gateway that does not send a field, or sends a shape
 * this build does not know, costs the screen that one line and nothing else.
 */

internal val JsonElement?.asObject: JsonObject? get() = this as? JsonObject

/** The array at [key], each element read by [read]; the ones it cannot read are left out. */
internal fun <T : Any> JsonObject.list(key: String, read: (JsonObject) -> T?): List<T> =
    (this[key] as? JsonArray)?.mapNotNull { (it as? JsonObject)?.let(read) }.orEmpty()

internal fun JsonObject.text(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }

/** The strings in the array at [key]; anything else in it is left out. */
internal fun JsonObject.texts(key: String): List<String> =
    (this[key] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf(JsonPrimitive::isString)?.content }.orEmpty()

internal fun JsonObject.flag(key: String): Boolean =
    (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == true

internal fun JsonObject.number(key: String): Double? =
    (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull && !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }

internal fun JsonObject.long(key: String): Long? = number(key)?.toLong()

internal fun JsonObject.int(key: String): Int? = number(key)?.toInt()

/** An instant sent as epoch milliseconds or as ISO 8601 text, in epoch milliseconds. */
internal fun JsonObject.instant(key: String): Long? =
    long(key) ?: text(key)?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

/** Reads any JSON value with [read]. For records this app only ever receives. */
abstract class ReadOnlyJson<T>(name: String, private val read: (JsonElement) -> T) : KSerializer<T> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("dev.omnesis.android.transport.dto.$name")

    override fun deserialize(decoder: Decoder): T {
        val json = decoder as? JsonDecoder ?: throw SerializationException("only read from JSON")
        return read(json.decodeJsonElement())
    }

    override fun serialize(encoder: Encoder, value: T): Unit = throw SerializationException("only received, never sent")
}
