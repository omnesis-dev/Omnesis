// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/** What a model wrote about a picture. It is shown apart from the document's own text. */
@Serializable
data class DocumentCaption(
    val text: String = "",
    val model: String = "",
    val createdAt: String = "",
)

/** An optional [DocumentCaption]: anything unreadable, or one without words, decodes as absent. */
object DocumentCaptionSerializer : KSerializer<DocumentCaption?> {
    private val delegate = DocumentCaption.serializer().nullable

    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): DocumentCaption? =
        decoder.decodeOrAbsent(delegate)?.takeIf { it.text.isNotBlank() }

    override fun serialize(encoder: Encoder, value: DocumentCaption?) = delegate.serialize(encoder, value)
}

/**
 * Whether a model describes the pictures the gateway keeps: `imageCaptions` on `GET /status`,
 * whose presence says the gateway can, and the whole reply of `GET /admin/image-captions`, which
 * alone carries [model], [recipient], [describeExisting], [again], [retriesFailed] and [sources].
 */
@Serializable
data class ImageCaptionsStatus(
    /** `off` (no model assigned), `describing`, `ready` or `unavailable`; see [phase]. */
    val state: String = "",
    /** Of [images], how many have a description. */
    val described: Int = 0,
    /** Pictures that can have a description. */
    val images: Int = 0,
    /** Pictures the model read and had nothing to say about. They get no description and are not waited for. */
    val nothing: Int = 0,
    /** Why it cannot run, as a sentence, when [phase] is [Phase.UNAVAILABLE]. */
    val reason: String? = null,
    /** Names [reason] when it is one the app says in its own words. */
    val reasonCode: String? = null,
    val model: String? = null,
    /** The host name of the machine the pictures are sent to, when it is not this gateway. */
    val recipient: String? = null,
    /** Whether pictures from before the model was assigned are described too. */
    val describeExisting: Boolean = true,
    val waiting: Int = 0,
    /** Of [waiting], the ones being described again. Each keeps its earlier description until the new one is written. */
    val again: Int = 0,
    val failed: Int = 0,
    /** The gateway can try the [failed] ones again on their own; one that does not say so would describe every picture. */
    val retriesFailed: Boolean = false,
    /** The sources the pictures come from, the largest first. A gateway that does not say sends none. */
    val sources: List<String> = emptyList(),
) {
    /** Pictures the model answered or failed on, so it reaches [total] also when some got no description. */
    val done: Int get() = described + nothing + failed

    /** The pictures the model is asked to describe: while only new ones are described, the others are left out. */
    val total: Int get() = if (waiting > 0) done + waiting else images

    /** How far through [total] the model is, from 0 to 1. */
    val share: Float get() = if (total == 0) 0f else (done.toFloat() / total).coerceIn(0f, 1f)

    /** [share] in whole percent, rounded down. */
    val percent: Int get() = wholePercent(done, total)

    enum class Phase { OFF, DESCRIBING, READY, UNAVAILABLE, UNKNOWN }

    val phase: Phase
        get() = when (state) {
            "off" -> Phase.OFF
            "describing" -> Phase.DESCRIBING
            "ready" -> Phase.READY
            "unavailable" -> Phase.UNAVAILABLE
            else -> Phase.UNKNOWN
        }
}

/** `StatusSnapshot.imageCaptions`: an unreadable value decodes as absent, never costing the whole status. */
object ImageCaptionsStatusSerializer : KSerializer<ImageCaptionsStatus?> {
    private val delegate = ImageCaptionsStatus.serializer().nullable

    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): ImageCaptionsStatus? = decoder.decodeOrAbsent(delegate)

    override fun serialize(encoder: Encoder, value: ImageCaptionsStatus?) = delegate.serialize(encoder, value)
}

/** `PATCH /admin/config` body for `inference.imageCaptions.describeExisting`, with an assignment when a model is chosen. */
@Serializable
data class ImageCaptionsConfigBody(val inference: Inference) {
    constructor(describeExisting: Boolean, assignments: Map<String, String>? = null) :
        this(Inference(assignments, ImageCaptions(describeExisting)))

    @Serializable
    data class Inference(val assignments: Map<String, String>? = null, val imageCaptions: ImageCaptions)

    @Serializable
    data class ImageCaptions(val describeExisting: Boolean)
}
