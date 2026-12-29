// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable
import kotlinx.serialization.SerialName
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.JsonClassDiscriminator

/** POST /notes/share. Keep the owner's note separate from everything received from other apps. */
@Serializable
data class ShareNote(
    val id: String,
    val capturedAt: String,
    val surface: String,
    val items: List<ShareItem>,
    val text: String? = null,
    val capturedTimeZoneId: String? = null,
    val capturedUtcOffsetSeconds: Int? = null,
    val appendTo: String? = null,
)

@OptIn(ExperimentalSerializationApi::class)
@JsonClassDiscriminator("kind")
@Serializable
sealed interface ShareItem {
    @Serializable @SerialName("text")
    data class Quote(val text: String) : ShareItem

    @Serializable @SerialName("url")
    data class Link(val url: String, val enrich: LinkDepth, val title: String? = null, val offsetSeconds: Int? = null) : ShareItem

    @Serializable @SerialName("file")
    data class Attachment(
        val name: String,
        val mimeType: String,
        val keepOriginal: Boolean = false,
        val transcribe: Boolean = false,
        val qrText: List<String>? = null,
    ) : ShareItem
}

@Serializable
enum class LinkDepth {
    @SerialName("off") OFF,
    @SerialName("metadata") METADATA,
    @SerialName("full") FULL,
}

@Serializable
data class EnrichShare(val index: Int, val enrich: LinkDepth)

/** GET /notes/share/:id includes items. Initial acceptance and manual enrichment return id and status. */
@Serializable
data class ShareReceipt(
    val id: String,
    val status: String,
    val items: List<ShareResult> = emptyList(),
)

@Serializable
data class ShareResult(
    val kind: String,
    val name: String,
    val status: String,
    val text: String? = null,
    val url: String? = null,
    val hasOriginal: Boolean = false,
    val mimeType: String? = null,
    val pages: Int? = null,
    val fetchedAt: String? = null,
    val offsetSeconds: Int? = null,
    val documentId: String? = null,
    val title: String? = null,
    val enrich: LinkDepth? = null,
    val size: Long? = null,
    val refreshState: String? = null,
    /** The small copy the gateway keeps of a shared picture. */
    @Serializable(with = DocumentPreviewSerializer::class) val preview: DocumentPreview? = null,
)
