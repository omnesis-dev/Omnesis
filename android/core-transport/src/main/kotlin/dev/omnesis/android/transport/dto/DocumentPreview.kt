// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/**
 * The small picture the gateway keeps for a document, as search results,
 * document reads, attachments and recent documents name it. The image itself
 * is read at [url], which is a path on the paired gateway.
 */
@Serializable
data class DocumentPreview(
    val url: String,
    val contentType: String = "",
    val width: Int = 0,
    val height: Int = 0,
    /** Changes whenever the picture is replaced, so a cached copy can tell it is out of date. */
    val capturedAt: String = "",
) {
    /** Width over height, or null when the gateway reported no usable size. */
    val aspectRatio: Float?
        get() = if (width > 0 && height > 0) width.toFloat() / height else null
}

/** An optional [DocumentPreview]: anything unreadable, or one without a url, decodes as absent. */
object DocumentPreviewSerializer : KSerializer<DocumentPreview?> {
    private val delegate = DocumentPreview.serializer().nullable

    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): DocumentPreview? =
        decoder.decodeOrAbsent(delegate)?.takeIf { it.url.isNotBlank() }

    override fun serialize(encoder: Encoder, value: DocumentPreview?) = delegate.serialize(encoder, value)
}

/** `POST /documents/bulk`. A [summary] has display fields only: no text, and no description of the picture. */
@Serializable
@OptIn(ExperimentalSerializationApi::class)
data class DocumentSummariesBody(
    val ids: List<String>,
    @EncodeDefault val summary: Boolean,
)

/** The reply to [DocumentSummariesBody]: documents the caller cannot read are left out. */
@Serializable
data class DocumentSummariesResponse(val docs: Map<String, DocumentSummary> = emptyMap())

@Serializable
data class DocumentSummary(
    val id: String = "",
    @Serializable(with = DocumentPreviewSerializer::class)
    val preview: DocumentPreview? = null,
    @Serializable(with = DocumentCaptionSerializer::class)
    val caption: DocumentCaption? = null,
)

/** `PUT /documents/preview`: the picture of one document, named as its own push named it. */
@Serializable
data class DocumentPreviewUpload(
    val providerId: String,
    val sourceId: String,
    val externalId: String,
    val contentType: String,
    val width: Int,
    val height: Int,
    val capturedAt: String,
    /** The encoded picture as unwrapped base64. */
    val image: String,
)

/** `DELETE /documents/previews`. */
@Serializable
data class DeletePreviewsResponse(val deleted: Int = 0)
