// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import dev.omnesis.android.transport.dto.DocumentContinuationView
import dev.omnesis.android.transport.dto.DocumentItemAuthorView
import dev.omnesis.android.transport.dto.DocumentItemParentView
import dev.omnesis.android.transport.dto.DocumentItemView
import dev.omnesis.android.transport.dto.DocumentItemViewFlags
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * A document body cut into the sequence its items describe: the text outside
 * any item, and each item with its facts and the parts of its rendering.
 *
 * Pure and source-agnostic. It reads only the offsets and facts the gateway
 * serves, never which source wrote the text and never what the text says:
 * the one thing it looks for in it is a code fence that opens on the line
 * before an item's words and closes on the line after them.
 */

/** One row of an itemized body. [key] is unique in its document and stable across reloads. */
sealed interface DocumentBodySegment {
    val key: String
}

/** Text that belongs to no item: a title, a totals line, a separator. */
data class OutsideSegment(override val key: String, val text: String) : DocumentBodySegment

/**
 * One item. The source writes an item as a lead (its own label and quoted
 * lines), the author's own words, and a trail (an edit marker, reactions).
 * A row shows either the words under a byline of its own, followed by the
 * trail, or the whole block as the source wrote it; it never shows part of
 * the lead.
 */
data class ItemSegment(
    override val key: String,
    val id: String,
    /** When the item was written; null when the served time is not an instant. */
    val at: Instant?,
    val author: DocumentItemAuthorView?,
    val flags: Set<String>,
    val parent: DocumentItemParentView?,
    /** Everything the source wrote for the item, without the blank lines around it. */
    val block: String,
    /** The author's own words, exactly. Empty when the item has none. */
    val words: String,
    /** The source wrote the words inside a literal fence, so they are not Markdown. */
    val literalWords: Boolean,
    /** The words start partway through a line of the body, so their first line is running text. */
    val wordsStartInline: Boolean,
    /** What the source wrote after the words, without the space around it. Empty when nothing. */
    val trail: String,
    /** The words were spoken, and are the transcript of a recording. */
    val isTranscribed: Boolean = false,
) : DocumentBodySegment {
    val isEdited: Boolean get() = DocumentItemViewFlags.EDITED in flags
    val mentionsSelf: Boolean get() = DocumentItemViewFlags.MENTIONS_SELF in flags
    val isAutomated: Boolean get() = DocumentItemViewFlags.AUTOMATED in flags || author?.isAgent == true

    /**
     * The row is a byline over the words. Any other item, one without an
     * author or one without words, is shown as its whole [block].
     */
    val hasByline: Boolean get() = author != null && words.isNotEmpty()

    /** The start of what the item says, on one line, for a row that points at it. */
    fun excerpt(maxChars: Int = EXCERPT_CHARS): String {
        val line = WHITESPACE.replace(words.ifEmpty { block }, " ").trim()
        if (line.length <= maxChars) return line
        // Never end on half of a surrogate pair.
        val end = if (line[maxChars - 1].isHighSurrogate()) maxChars - 1 else maxChars
        return line.substring(0, end).trimEnd() + "…"
    }
}

private const val EXCERPT_CHARS = 140
private val WHITESPACE = Regex("""\s+""")

/** A body's segments in order, with each item findable by its id. */
class ItemizedDocument(val segments: List<DocumentBodySegment>) {
    private val indexById: Map<String, Int> = buildMap {
        segments.forEachIndexed { index, segment -> if (segment is ItemSegment) put(segment.id, index) }
    }

    /** Where the item [itemId] sits in [segments], or null when the document holds no such item. */
    fun indexOf(itemId: String): Int? = indexById[itemId]

    fun item(itemId: String): ItemSegment? = indexById[itemId]?.let { segments[it] as? ItemSegment }

    val itemCount: Int get() = indexById.size
}

/** What the item an item answers resolves to. [authorName] is who wrote it, as its source names them. */
sealed interface ReplyTarget {
    /** The parent is an item of the same document. */
    data class SameDocument(val item: ItemSegment, val authorName: String?) : ReplyTarget

    /** The parent is an item of another document the reader may open. */
    data class OtherDocument(val documentId: String, val itemId: String, val title: String?, val authorName: String?) : ReplyTarget

    /** The parent cannot be opened: its document is missing, unreadable, or the item is no longer in this one. */
    data object Unavailable : ReplyTarget
}

/** The target of [item]'s parent, or null when the item answers nothing. */
fun ItemizedDocument.replyTarget(item: ItemSegment): ReplyTarget? {
    val parent = item.parent ?: return null
    val authorName = parent.authorName?.takeIf { it.isNotBlank() }
    val documentId = parent.documentId
    if (documentId != null) return ReplyTarget.OtherDocument(documentId, parent.id, parent.title?.takeIf { it.isNotBlank() }, authorName)
    val same = item(parent.id)
    return if (same != null && same.id != item.id) ReplyTarget.SameDocument(same, authorName) else ReplyTarget.Unavailable
}

/** Which items state their date beside their time, and whether that date needs its year. */
data class ItemDates(val dated: Set<String>, val withYear: Boolean)

/**
 * The items whose row carries its date in [zone]: every item when the
 * document's items fall on more than one day, and otherwise any item written
 * on another day than the item before it. The year is stated when the items
 * fall in more than one.
 */
fun ItemizedDocument.itemDates(zone: ZoneId): ItemDates {
    val days = segments.filterIsInstance<ItemSegment>().mapNotNull { item -> item.at?.let { item.id to it.atZone(zone).toLocalDate() } }
    val distinct = days.mapTo(HashSet()) { it.second }
    val dated = HashSet<String>()
    var previous = days.firstOrNull()?.second
    for ((id, day) in days) {
        if (distinct.size > 1 || day != previous) dated += id
        previous = day
    }
    return ItemDates(dated, withYear = distinct.mapTo(HashSet()) { it.year }.size > 1)
}

/** The stored, readable parts on either side of a part of a split document. */
data class PartNeighbours(val previous: String?, val next: String?)

/** The documents holding the part before and the part after this one, where the reader may open them. */
fun DocumentContinuationView.neighbours(): PartNeighbours = PartNeighbours(
    previous = documents.firstOrNull { it.part == part - 1 }?.id,
    next = documents.firstOrNull { it.part == part + 1 }?.id,
)

/**
 * Cut [content] by [items]. Returns null, so the caller renders the plain
 * body, when there are no items or when any of them cannot be trusted: a range
 * outside the body, out of order or overlapping, empty, splitting a surrogate
 * pair, a words range outside its item, reversed or half declared, or an id
 * used twice. A words range that is empty is an item without words.
 */
fun itemizeDocument(content: String, items: List<DocumentItemView>?): ItemizedDocument? {
    if (items.isNullOrEmpty()) return null
    val segments = ArrayList<DocumentBodySegment>(items.size * 2 + 1)
    val ids = HashSet<String>(items.size * 2)
    var cursor = 0
    for (item in items) {
        if (item.start < cursor || item.end <= item.start || item.end > content.length) return null
        if (splitsCharacter(content, item.start) || splitsCharacter(content, item.end)) return null
        val textStart = item.textStart
        val textEnd = item.textEnd
        if ((textStart == null) != (textEnd == null)) return null
        if (textStart != null && textEnd != null) {
            if (textStart < item.start || textEnd < textStart || textEnd > item.end) return null
            if (splitsCharacter(content, textStart) || splitsCharacter(content, textEnd)) return null
        }
        if (!ids.add(item.id)) return null
        if (item.start > cursor) outside(content, cursor, item.start)?.let(segments::add)
        segments += itemSegment(content, item)
        cursor = item.end
    }
    if (cursor < content.length) outside(content, cursor, content.length)?.let(segments::add)
    return ItemizedDocument(segments)
}

/** True when cutting [text] at [index] would separate the two halves of a surrogate pair. */
private fun splitsCharacter(text: String, index: Int): Boolean =
    index > 0 && index < text.length && text[index - 1].isHighSurrogate() && text[index].isLowSurrogate()

private fun outside(content: String, start: Int, end: Int): OutsideSegment? {
    val text = content.substring(start, end)
    return if (text.isBlank()) null else OutsideSegment(key = "text:$start", text = text.trim('\n'))
}

private fun itemSegment(content: String, item: DocumentItemView): ItemSegment {
    val textStart = item.textStart ?: item.end
    val textEnd = item.textEnd ?: item.end
    val after = content.substring(textEnd, item.end)
    val closing = if (textEnd > textStart) closingFenceLength(content.substring(item.start, textStart), after) else null
    return ItemSegment(
        key = "item:${item.id}",
        id = item.id,
        at = parseItemInstant(item.at),
        author = item.author,
        flags = item.flags.toSet(),
        parent = item.parent,
        block = content.substring(item.start, item.end).trim('\n'),
        words = content.substring(textStart, textEnd),
        literalWords = closing != null,
        wordsStartInline = textStart > 0 && content[textStart - 1] != '\n',
        trail = after.substring(closing ?: 0).trim(),
        isTranscribed = item.transcribed,
    )
}

/** The text before an item's words ends by opening a Markdown code fence. Group 1 is the fence. */
private val OPENING_FENCE = Regex("""(?:^|\n) {0,3}(`{3,}|~{3,})[^\n`]*\n\z""")

/**
 * When [before] ends by opening a Markdown code fence and [after] starts by
 * closing it, the length of that closing line in [after]; otherwise null.
 * Words inside a fence are literal text, and its closing line is no trail.
 */
private fun closingFenceLength(before: String, after: String): Int? {
    val mark = OPENING_FENCE.find(before)?.groupValues?.get(1) ?: return null
    val closing = Regex("""^\n {0,3}${Regex.escape(mark.take(1))}{${mark.length},}[ \t]*(?:\n|\z)""").find(after)
    return closing?.value?.length
}

/** An item's served time as an instant, tolerating an offset form. */
internal fun parseItemInstant(iso: String?): Instant? {
    if (iso.isNullOrBlank()) return null
    return runCatching { Instant.parse(iso) }.getOrNull()
        ?: runCatching { ZonedDateTime.parse(iso).toInstant() }.getOrNull()
}
