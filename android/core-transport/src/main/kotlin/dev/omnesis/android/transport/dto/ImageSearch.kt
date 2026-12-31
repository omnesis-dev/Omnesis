// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/**
 * Whether pictures can be found by what they show (`imageSearch` on
 * `GET /status`). The field's presence says the gateway takes small copies of
 * a phone's photos; a gateway without it offers nothing about them.
 */
@Serializable
data class ImageSearchStatus(
    /** `off` (no model assigned), `indexing`, `ready` or `unavailable`; see [phase]. */
    val state: String = "",
    val model: String? = null,
    /** The assigned model runs somewhere else, so the pictures are sent there. */
    val remote: Boolean = false,
    /** The host name of the machine [remote] speaks of. */
    val recipient: String? = null,
    /** Pictures the gateway keeps. */
    val images: Int = 0,
    /** Of those, how many can be searched. */
    val embedded: Int = 0,
    val failed: Int = 0,
    val bytes: Long = 0,
    /** Why it cannot run, as a sentence, when [phase] is [Phase.UNAVAILABLE]. */
    val reason: String? = null,
    /** Names [reason] when it is one the app says in its own words. */
    val reasonCode: String? = null,
    /** Results still come from the previous model while the new one catches up. */
    val servingPrevious: Boolean = false,
) {
    /** How many of [images] the model has read or failed on, in whole percent rounded down. */
    val percent: Int get() = wholePercent(embedded + failed, images)

    enum class Phase { OFF, INDEXING, READY, UNAVAILABLE, UNKNOWN }

    val phase: Phase
        get() = when (state) {
            "off" -> Phase.OFF
            "indexing" -> Phase.INDEXING
            "ready" -> Phase.READY
            "unavailable" -> Phase.UNAVAILABLE
            else -> Phase.UNKNOWN
        }
}

/** [done] of [total] rounded down, so that 100 is only said once everything is done. */
internal fun wholePercent(done: Int, total: Int): Int =
    if (total <= 0) 0 else (done * 100L / total).toInt().coerceIn(0, 100)

/** `StatusSnapshot.imageSearch`: an unreadable value decodes as absent, never costing the whole status. */
object ImageSearchStatusSerializer : KSerializer<ImageSearchStatus?> {
    private val delegate = ImageSearchStatus.serializer().nullable

    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): ImageSearchStatus? = decoder.decodeOrAbsent(delegate)

    override fun serialize(encoder: Encoder, value: ImageSearchStatus?) = delegate.serialize(encoder, value)
}
