// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonPrimitive

/**
 * A document's items and its place in a split whole as `GET /documents/:id`
 * serves them: the declared facts with each author resolved to a person and
 * each parent in another document resolved to that document.
 *
 * Mirrors `DocumentItemView` and `DocumentContinuationView` in
 * `packages/gateway/src/domain/document-item-view.ts`. Offsets are UTF-16
 * code units into the same response's `content`, which is what a Kotlin
 * `String` index counts.
 *
 * Every field is absent for a document without items and on a gateway that
 * does not serve it. A value this client cannot read decodes as absent, so the
 * document still opens with its plain body.
 */

/** The flags a served item may carry. Mirrors `DOCUMENT_ITEM_FLAGS`; a flag outside this list is kept and ignored. */
object DocumentItemViewFlags {
    const val FROM_SELF = "fromSelf"
    const val MENTIONS_SELF = "mentionsSelf"
    const val REPLIES_TO_SELF = "repliesToSelf"
    const val AUTOMATED = "automated"
    const val EDITED = "edited"
    const val SYSTEM = "system"
}

/** Who wrote an item, with the person the source's handle resolves to. */
@Serializable
data class DocumentItemAuthorView(
    /** The name the body shows for this author. */
    val name: String? = null,
    /** The canonical person. Absent when the handle resolves to nobody. */
    val personId: String? = null,
    val personName: String? = null,
    val isSelf: Boolean = false,
    /** `agent` for a bot, an integration or an assistant; absent for a person. */
    val kind: String? = null,
) {
    val isAgent: Boolean get() = kind == KIND_AGENT

    companion object {
        const val KIND_AGENT = "agent"
    }
}

/** What an item answers. */
@Serializable
data class DocumentItemParentView(
    val id: String,
    /** The document that holds the parent, when it is another one the caller may read. */
    val documentId: String? = null,
    val title: String? = null,
    /** When the parent was written, ISO 8601, where its item is stored and readable. */
    val at: String? = null,
    /** Who wrote the parent, as its source names them, under the same condition. */
    val authorName: String? = null,
)

/** One item of a served document. */
@Serializable
data class DocumentItemView(
    val id: String,
    /** When the item was written, ISO 8601 UTC. */
    val at: String,
    /** Everything the body shows for the item, as `[start, end)`. */
    val start: Int,
    val end: Int,
    /** The author's own words inside `[start, end)`. Both absent, or equal, when the item has no words. */
    val textStart: Int? = null,
    val textEnd: Int? = null,
    /** The words are the transcript of a recording, such as a voice note. */
    val transcribed: Boolean = false,
    val flags: List<String> = emptyList(),
    val author: DocumentItemAuthorView? = null,
    val parent: DocumentItemParentView? = null,
)

/** One stored part of a split document. */
@Serializable
data class DocumentContinuationPart(
    val id: String,
    val part: Int,
)

/** A document's place among the parts of a split whole. */
@Serializable
data class DocumentContinuationView(
    val part: Int,
    val parts: Int,
    /** Every stored part the caller may read, in order, this one included. */
    val documents: List<DocumentContinuationPart> = emptyList(),
)

/**
 * Reads [delegate]'s optional field so that it can never fail the object
 * around it: a value of any other shape decodes as `null`.
 */
internal fun <T : Any> Decoder.decodeOrAbsent(delegate: KSerializer<T?>): T? {
    val input = this as? JsonDecoder ?: return delegate.deserialize(this)
    val element = input.decodeJsonElement()
    return try {
        input.json.decodeFromJsonElement(delegate, element)
    } catch (_: IllegalArgumentException) {
        // SerializationException is an IllegalArgumentException.
        null
    }
}

/** `DocumentDetail.items`: one unreadable item makes the whole list absent, since the rest no longer cover the body. */
object DocumentItemViewsSerializer : KSerializer<List<DocumentItemView>?> {
    private val delegate = ListSerializer(DocumentItemView.serializer()).nullable

    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): List<DocumentItemView>? = decoder.decodeOrAbsent(delegate)

    override fun serialize(encoder: Encoder, value: List<DocumentItemView>?) = delegate.serialize(encoder, value)
}

/** `DocumentDetail.continuation`. */
object DocumentContinuationViewSerializer : KSerializer<DocumentContinuationView?> {
    private val delegate = DocumentContinuationView.serializer().nullable

    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): DocumentContinuationView? = decoder.decodeOrAbsent(delegate)

    override fun serialize(encoder: Encoder, value: DocumentContinuationView?) = delegate.serialize(encoder, value)
}

/** `DocumentDetail.itemNoun`: a value that is not a string decodes as absent. */
object DocumentItemNounSerializer : KSerializer<String?> {
    private val delegate = String.serializer().nullable

    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): String? {
        val input = decoder as? JsonDecoder ?: return delegate.deserialize(decoder)
        val value = input.decodeJsonElement() as? JsonPrimitive ?: return null
        return value.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
    }

    override fun serialize(encoder: Encoder, value: String?) = delegate.serialize(encoder, value)
}
