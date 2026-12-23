// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto.debug

import dev.omnesis.android.transport.dto.OmnesisJson
import java.time.Instant
import java.time.OffsetDateTime
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonPrimitive

/**
 * Reads the gateway's diagnostic payloads. Their shapes move faster than the rest of the API, so
 * a null where a value is expected takes the field's default instead of failing the whole page.
 */
@OptIn(ExperimentalSerializationApi::class)
val DebugJson: Json = Json(OmnesisJson) { coerceInputValues = true }

/**
 * An instant in epoch milliseconds, which the diagnostic routes send either as an ISO-8601 string
 * or as a number. Zero stands for a time this build cannot read.
 */
typealias WireInstant = @Serializable(with = WireInstantSerializer::class) Long

object WireInstantSerializer : KSerializer<Long> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("WireInstant", PrimitiveKind.LONG)

    override fun serialize(encoder: Encoder, value: Long) = encoder.encodeLong(value)

    override fun deserialize(decoder: Decoder): Long {
        val primitive = (decoder as? JsonDecoder)?.decodeJsonElement() as? JsonPrimitive ?: return 0
        return primitive.content.toDoubleOrNull()?.toLong() ?: parseInstant(primitive.content) ?: 0
    }

    /** Epoch milliseconds of an ISO-8601 time, with `Z` or an offset. */
    fun parseInstant(text: String): Long? =
        runCatching { Instant.parse(text).toEpochMilli() }
            .recoverCatching { OffsetDateTime.parse(text).toInstant().toEpochMilli() }
            .getOrNull()
}
