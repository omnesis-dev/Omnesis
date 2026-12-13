// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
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
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/*
 * What a connected app's watch says to do when it fires, and a change its agent asked for since.
 * The change waits for the owner: until the owner approves it, firings keep following the
 * approved instructions, and keeping the current ones drops it. Mirrors the iOS
 * `WatchInstructionChange.swift`.
 */

/** The change a watch's listing row marks: that one waits, and since when (ISO 8601). */
data class WatchInstructionsChangeRef(val id: String, val requestedAt: String? = null)

/** A change an agent asked for. [proposed] is null when it asks to remove the instructions. */
data class WatchInstructionsChange(
    val id: String,
    val proposed: PrivacyWatchInstructions?,
    /** ISO 8601, as the gateway sends it. */
    val requestedAt: String?,
    /**
     * Approving will ask for the owner's passkey: the gateway says so for this request. Absent (an
     * older gateway) reads as false; the gateway's own 428 still asks when it must.
     */
    val stepUpRequired: Boolean = false,
)

/** A watch's instructions: the version that serves firings, and a change that waits. */
data class WatchInstructionsState(
    /** What firings follow now; null when the watch carries no instructions. */
    val current: PrivacyWatchInstructions?,
    val change: WatchInstructionsChange?,
)

/** The owner's two answers to a change. */
enum class WatchInstructionsDecision(val wire: String) {
    /** Firings follow the agent's new instructions from now on. */
    APPROVE("approve"),

    /** Firings keep following the current instructions; the change is dropped. */
    KEEP("keep"),
}

/** What waits for the owner across Watches. A count a gateway does not send reads as zero. */
@Serializable
data class WatchPendingDecisions(
    val total: Int = 0,
    val newWatches: Int = 0,
    val instructionChanges: Int = 0,
    val watchIds: List<String> = emptyList(),
    val taskConfirmations: Int = 0,
)

private fun JsonElement?.text(key: String): String? =
    ((this as? JsonObject)?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

/**
 * Reads `GET /admin/watch/watches/:id/instructions`. The current version sits at the top level
 * beside `change`; a change without an id cannot be decided, so it reads as none.
 */
fun watchInstructionsState(element: JsonElement): WatchInstructionsState {
    val change = (element as? JsonObject)?.get("change")
    val id = change.text("id")?.takeIf { it.isNotBlank() }
    return WatchInstructionsState(
        current = PrivacyWatchInstructions.from(element),
        change = id?.let {
            WatchInstructionsChange(
                id = it,
                proposed = PrivacyWatchInstructions.from(change),
                requestedAt = change.text("requestedAt"),
                stepUpRequired = ((change as? JsonObject)?.get("stepUpRequired") as? JsonPrimitive)
                    ?.takeIf { !it.isString }?.booleanOrNull ?: false,
            )
        },
    )
}

/** Reads `instructionsChange` on a listing row tolerantly: one this build cannot read is none. */
object WatchInstructionsChangeRefSerializer : KSerializer<WatchInstructionsChangeRef?> {
    override val descriptor: SerialDescriptor =
        buildClassSerialDescriptor("dev.omnesis.android.transport.dto.WatchInstructionsChangeRef").nullable

    override fun deserialize(decoder: Decoder): WatchInstructionsChangeRef? {
        val value = (decoder as JsonDecoder).decodeJsonElement()
        val id = value.text("id")?.takeIf { it.isNotBlank() } ?: return null
        return WatchInstructionsChangeRef(id, value.text("requestedAt"))
    }

    override fun serialize(encoder: Encoder, value: WatchInstructionsChangeRef?) {
        val element = value?.let { ref ->
            buildJsonObject {
                put("id", ref.id)
                ref.requestedAt?.let { put("requestedAt", it) }
            }
        } ?: JsonNull
        (encoder as JsonEncoder).encodeJsonElement(element)
    }
}
