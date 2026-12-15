// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import java.time.Instant
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable

/**
 * Items: the separately authored pieces a document's body is made of — one
 * call of a day of calls, one message of a day of a chat. The body stays the
 * single copy of the words; an item is a range of it plus the facts the body
 * cannot carry reliably: a stable id, its own time, its author.
 *
 * Mirrors `packages/types/src/document-items.ts`. Offsets are UTF-16 code
 * units into the document's `content`, which is what a Kotlin `String` index
 * counts.
 */

/** The version of the [DocumentItemsDto] shape this client writes. */
const val DOCUMENT_ITEMS_VERSION = 1

/** Upper bounds a declaration must respect; the gateway drops a declaration past them. */
object DocumentItemLimits {
    /** Items in one document. */
    const val ITEMS = 20_000
    const val ID_CHARS = 256
    const val NAME_CHARS = 256
    const val FINGERPRINT_CHARS = 64
    const val IDENTIFIERS = 8
    const val IDENTIFIER_CHARS = 320
}

/** Flags an item may carry. Mirrors `DOCUMENT_ITEM_FLAGS`. */
object DocumentItemFlags {
    /** The account's owner wrote, or placed, the item. */
    const val FROM_SELF = "fromSelf"
}

/** One identifier of a person, named by its kind (`email`, `phone`, `lid`). */
@Serializable
data class PersonIdentifierDto(
    val kind: String,
    val value: String,
)

/** Who wrote an item, as the source knows them. Mirrors `DocumentItemAuthor`. */
@Serializable
data class DocumentItemAuthorDto(
    /** The name the body shows for this author, when the source has one. */
    val name: String? = null,
    val identifiers: List<PersonIdentifierDto>? = null,
    /** The author is the account's owner. */
    val isSelf: Boolean? = null,
)

/** One item of a document. Mirrors `DocumentItem`. */
@Serializable
data class DocumentItemDto(
    /** The source's own id for the item, unique among every item the source produces. */
    val id: String,
    /** When the item was written, ISO 8601 UTC. */
    val at: String,
    val author: DocumentItemAuthorDto? = null,
    val flags: List<String>? = null,
    /** Everything the body shows for the item, as `[start, end)`. */
    val start: Int,
    val end: Int,
    /** The author's own words inside `[start, end)`. Both absent when the item has no words. */
    val textStart: Int? = null,
    val textEnd: Int? = null,
    /** An opaque value that changes exactly when the item changes. */
    val fingerprint: String,
)

/** What a document says about its items, in body order. Mirrors `DocumentItems`. */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class DocumentItemsDto(
    // The gateway refuses a declaration without its version, and the shared
    // codec leaves default values off the wire.
    @EncodeDefault(EncodeDefault.Mode.ALWAYS)
    val version: Int = DOCUMENT_ITEMS_VERSION,
    val items: List<DocumentItemDto>,
)

/** A finished body and the declaration that describes it. */
data class ItemizedBody(
    val content: String,
    val items: DocumentItemsDto,
)

/**
 * A 106-bit fingerprint of a string, as 27 base-36 characters: the same
 * function, bit for bit, as `itemFingerprint` in `document-items.ts`.
 * Not cryptographic; it tells a changed item from an unchanged one.
 */
fun itemFingerprint(text: String): String {
    val m1 = 2654435761L.toInt()
    val m2 = 1597334677
    val m3 = 2246822507L.toInt()
    val m4 = 3266489909L.toInt()
    var h1 = 0xdeadbeefL.toInt()
    var h2 = 0x41c6ce57
    var h3 = 0x9e3779b9L.toInt()
    var h4 = 0x85ebca6bL.toInt()
    for (char in text) {
        val code = char.code
        h1 = (h1 xor code) * m1
        h2 = (h2 xor code) * m2
        h3 = (h3 xor code) * m3
        h4 = (h4 xor code) * m4
    }
    h1 = ((h1 xor (h1 ushr 16)) * m3) xor ((h2 xor (h2 ushr 13)) * m4)
    h2 = ((h2 xor (h2 ushr 16)) * m3) xor ((h1 xor (h1 ushr 13)) * m4)
    h3 = ((h3 xor (h3 ushr 16)) * m3) xor ((h4 xor (h4 ushr 13)) * m4)
    h4 = ((h4 xor (h4 ushr 16)) * m3) xor ((h3 xor (h3 ushr 13)) * m4)
    fun part(value: Int): String =
        java.lang.Long.toString(value.toLong() and 0xFFFFFFFFL, 36).padStart(7, '0')
    return (part(h1) + part(h2) + part(h3) + part(h4)).take(27)
}

/**
 * Builds a body and its item declaration together, so the offsets cannot
 * drift from the text they describe. Mirrors `ItemizedText` in
 * `document-items.ts`.
 *
 * A renderer appends the body in order. Text outside any item (a title, a
 * totals line, a separator) goes through [append]; each item goes through
 * [item], which records where it landed.
 */
class ItemizedText {
    private val body = StringBuilder()
    private val declared = mutableListOf<DocumentItemDto>()
    private val ids = mutableSetOf<String>()

    /** How long the body is so far, in UTF-16 code units. */
    val size: Int get() = body.length

    /** How many items have been written. */
    val count: Int get() = declared.size

    /** Append text that belongs to no item. */
    fun append(text: String): ItemizedText {
        body.append(text)
        return this
    }

    /** Writes one item's rendering. Only valid during the [item] call that hands it out. */
    inner class Writer internal constructor(private val itemId: String) {
        internal var textStart: Int? = null
        internal var textEnd: Int? = null
        internal val words = StringBuilder()

        /** Text that is part of the item but not the author's words: time, name, markers. */
        fun append(text: String): Writer {
            body.append(text)
            return this
        }

        /** The author's words. Calls must be contiguous: nothing appended between two of them. */
        fun text(text: String): Writer {
            // An empty run holds no words: it neither opens a text range nor
            // counts as a second one.
            if (text.isEmpty()) return this
            val runEnd = textEnd
            check(runEnd == null || runEnd == body.length) { "Item $itemId has two separate runs of text" }
            if (textStart == null) textStart = body.length
            body.append(text)
            textEnd = body.length
            words.append(text)
            return this
        }
    }

    /**
     * Append one item. [write] receives a writer and appends the item's whole
     * rendering through it. An item whose rendering is empty is not declared,
     * and its id stays free.
     *
     * [fingerprintOf] is what the fingerprint is taken over when it should
     * not be the item's words: a call's direction, length and outcome, say.
     */
    fun item(
        id: String,
        at: Instant,
        author: DocumentItemAuthorDto? = null,
        flags: List<String> = emptyList(),
        fingerprintOf: String? = null,
        write: (Writer) -> Unit,
    ): ItemizedText {
        check(id !in ids) { "Item id written twice in one document: $id" }
        val start = body.length
        val writer = Writer(id)
        write(writer)
        val end = body.length
        if (end == start) return this
        ids += id
        declared += DocumentItemDto(
            id = id,
            at = at.toString(),
            author = author,
            flags = flags.distinct().takeIf { it.isNotEmpty() },
            start = start,
            end = end,
            textStart = writer.textStart,
            textEnd = writer.textEnd,
            fingerprint = itemFingerprint(fingerprintOf ?: writer.words.toString()),
        )
        return this
    }

    /** The finished body and the declaration that describes it. */
    fun finish(): ItemizedBody =
        ItemizedBody(content = body.toString(), items = DocumentItemsDto(items = declared.toList()))
}
