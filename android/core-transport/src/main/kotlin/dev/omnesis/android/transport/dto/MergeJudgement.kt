// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement

/**
 * What the gateway's merge judge decided about a pair of people, as it rides on a
 * merge candidate and on a merge-rule source. [lane] and [verdict] are open
 * strings: a gateway may name one this build does not know.
 */
@Serializable
data class MergeJudgement(
    val id: String,
    val lane: String? = null,
    val verdict: String? = null,
    /** Absent when the judge could not answer. */
    val score: Double? = null,
    val threshold: Double? = null,
    val modelId: String? = null,
    /** False while the judge only observes and nothing is acted on. */
    val enforced: Boolean? = null,
    /** Epoch milliseconds. */
    val createdAt: Long? = null,
)

/** Reads a row's optional judgement; one this build cannot read is null for that row alone. */
object LenientMergeJudgementSerializer : KSerializer<MergeJudgement?> {
    private val delegate = MergeJudgement.serializer().nullable

    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): MergeJudgement? {
        val input = decoder as? JsonDecoder ?: return delegate.deserialize(decoder)
        val element = input.decodeJsonElement()
        return try {
            input.json.decodeFromJsonElement(delegate, element)
        } catch (_: IllegalArgumentException) {
            // SerializationException is an IllegalArgumentException.
            null
        }
    }

    override fun serialize(encoder: Encoder, value: MergeJudgement?) = delegate.serialize(encoder, value)
}

/** `GET /people/merge-judge/decisions/:id` — the request and answer behind one judgement. */
@Serializable
data class MergeDecisionInspection(
    val input: MergeDecisionInput? = null,
    /** The ledger row's own copy, served where the exact capture is gone. */
    val retained: MergeDecisionRetained? = null,
)

@Serializable
data class MergeDecisionInput(
    /** `available`, `oversized`, or another word for a capture that cannot be shown. */
    val availability: String = "",
    val request: JsonElement? = null,
    val response: JsonElement? = null,
    val error: JsonElement? = null,
)

@Serializable
data class MergeDecisionRetained(
    val request: JsonElement? = null,
    val response: JsonElement? = null,
    /** `redacted` when source text was removed from the kept request. */
    val requestFidelity: String? = null,
)
