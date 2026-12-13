// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.descriptors.nullable
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** How a run woken by a watch's firing should start. */
enum class PrivacyWatchPrefer(val wire: String, val text: String) {
    SAME_CONVERSATION("same_conversation", "When it fires: continue the conversation that made the watch."),
    FRESH_RUN("fresh_run", "When it fires: start a fresh run."),
    ;

    companion object {
        fun fromWire(value: String?): PrivacyWatchPrefer? = entries.firstOrNull { it.wire == value }
    }
}

/**
 * What a connected app's watch says to do when it fires, as its request shows it: the agent's own
 * instructions, quoted exactly, and how a woken run should start. The agent reads them only by
 * asking Omnesis about one of the watch's firings; changing them asks the owner again.
 */
data class PrivacyWatchInstructions(
    val instructions: String? = null,
    val prefer: PrivacyWatchPrefer? = null,
) {
    companion object {
        /** One version read from [element], or null when it says nothing or is not an object. */
        fun from(element: JsonElement?): PrivacyWatchInstructions? {
            val value = element as? JsonObject ?: return null
            fun text(key: String): String? = (value[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
            val instructions = text("instructions")?.trim()?.takeIf { it.isNotEmpty() }
            val prefer = PrivacyWatchPrefer.fromWire(text("prefer"))
            if (instructions == null && prefer == null) return null
            return PrivacyWatchInstructions(instructions = instructions, prefer = prefer)
        }
    }
}

/**
 * Reads `instructions` tolerantly: instructions this build cannot read, or that say nothing, read
 * as none rather than failing the whole request, and a start it does not know reads as none while
 * the text stays. A gateway that predates them omits them.
 */
object PrivacyWatchInstructionsSerializer : KSerializer<PrivacyWatchInstructions?> {
    override val descriptor: SerialDescriptor =
        buildClassSerialDescriptor("dev.omnesis.android.transport.dto.PrivacyWatchInstructions").nullable

    override fun deserialize(decoder: Decoder): PrivacyWatchInstructions? =
        PrivacyWatchInstructions.from((decoder as JsonDecoder).decodeJsonElement())

    override fun serialize(encoder: Encoder, value: PrivacyWatchInstructions?) {
        val element = value?.let { version ->
            buildJsonObject {
                version.instructions?.let { put("instructions", it) }
                version.prefer?.let { put("prefer", it.wire) }
            }
        } ?: JsonNull
        (encoder as JsonEncoder).encodeJsonElement(element)
    }
}
