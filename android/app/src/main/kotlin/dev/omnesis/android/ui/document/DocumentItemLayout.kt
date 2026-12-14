// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import dev.omnesis.android.transport.dto.DocumentContinuationView
import dev.omnesis.android.transport.dto.DocumentItemAuthorView
import dev.omnesis.android.transport.dto.DocumentItemParentView
import dev.omnesis.android.transport.dto.DocumentItemView
import dev.omnesis.android.transport.dto.DocumentItemViewFlags
import java.time.Instant
import java.time.ZoneOffset
import java.time.ZonedDateTime

/**
 * A document body cut into the sequence its items describe: the text outside
 * any item, and each item with its facts and the parts of its rendering.
 *
 * Pure and source-agnostic. It reads only the offsets and facts the gateway
 * serves and the shape of the text between them, never which source wrote it.
 */

/** One row of an itemized body. [key] is unique in its document and stable across reloads. */
sealed interface DocumentBodySegment {
    val key: String
}

/** Text that belongs to no item: a title, a totals line, a separator. */
data class OutsideSegment(override val key: String, val text: String) : DocumentBodySegment

/**
 * One item. The source renders an item as a lead-in (a time, a name, a quoted
 * line, a media placeholder), the author's own words, and a tail (an edit
 * marker, reactions). The words are shown as they are; the lead-in and tail
 * are shown without what the row already states natively.
 */
data class ItemSegment(
    override val key: String,
    val id: String,
    /** When the item was written; null when the served time is not an instant. */
    val at: Instant?,
    val author: DocumentItemAuthorView?,
    val flags: Set<String>,
    val parent: DocumentItemParentView?,
    /** Quoted lines the source put before the item, as the Markdown it wrote. */
    val quotes: String,
    /** What the lead-in says beyond the author's name and the time, as plain text. Empty when nothing. */
    val details: String,
    /** The author's own words. Empty when the item has none. */
    val words: String,
    /** The source wrote the words inside a literal fence, so they are not Markdown. */
    val literalWords: Boolean,
    /** What the tail says, as plain text. Empty when nothing. */
    val trailer: String,
) : DocumentBodySegment {
    val isSystem: Boolean get() = DocumentItemViewFlags.SYSTEM in flags
    val isEdited: Boolean get() = DocumentItemViewFlags.EDITED in flags
    val mentionsSelf: Boolean get() = DocumentItemViewFlags.MENTIONS_SELF in flags
    val isAutomated: Boolean get() = DocumentItemViewFlags.AUTOMATED in flags || author?.isAgent == true
}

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

/** What the item an item answers resolves to. */
sealed interface ReplyTarget {
    /** The parent is an item of the same document. */
    data class SameDocument(val item: ItemSegment) : ReplyTarget

    /** The parent is an item of another document the reader may open. */
    data class OtherDocument(val documentId: String, val itemId: String, val title: String?, val at: String?) : ReplyTarget

    /** The parent cannot be opened: its document is missing, unreadable, or the item is no longer in this one. */
    data class Unavailable(val at: String?) : ReplyTarget
}

/** The target of [item]'s parent, or null when the item answers nothing. */
fun ItemizedDocument.replyTarget(item: ItemSegment): ReplyTarget? {
    val parent = item.parent ?: return null
    val documentId = parent.documentId
    if (documentId != null) return ReplyTarget.OtherDocument(documentId, parent.id, parent.title?.takeIf { it.isNotBlank() }, parent.at)
    val same = item(parent.id)
    return if (same != null && same.id != item.id) ReplyTarget.SameDocument(same) else ReplyTarget.Unavailable(parent.at)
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
 * pair, a words range outside its item or half declared, or an id used twice.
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
            if (textStart < item.start || textEnd <= textStart || textEnd > item.end) return null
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
    val leadIn = content.substring(item.start, textStart)
    val tail = content.substring(textEnd, item.end)
    val at = parseItemInstant(item.at)
    val minute = at?.atOffset(ZoneOffset.UTC)?.minute
    val name = item.author?.name?.takeIf { it.isNotBlank() }

    val quotes = ArrayList<String>()
    val details = ArrayList<String>()
    var fences = 0
    for (line in leadIn.split('\n')) {
        when {
            line.isBlank() -> Unit
            FENCE_LINE.matches(line) -> fences++
            line.trimStart().startsWith(">") -> quotes += line.trimStart()
            else -> cleanDecorationLine(line, name, minute).takeIf { it.isNotEmpty() }?.let(details::add)
        }
    }
    val trailer = tail.split('\n')
        .filterNot { it.isBlank() || FENCE_LINE.matches(it) }
        .map { cleanDecorationLine(it, authorName = null, minuteOfHour = null) }
        .filter { it.isNotEmpty() }

    return ItemSegment(
        key = "item:${item.id}",
        id = item.id,
        at = at,
        author = item.author,
        flags = item.flags.toSet(),
        parent = item.parent,
        quotes = quotes.joinToString("\n"),
        details = details.joinToString("\n"),
        words = content.substring(textStart, textEnd),
        literalWords = fences % 2 == 1,
        trailer = trailer.joinToString("\n"),
    )
}

/** An item's served time as an instant, tolerating an offset form. */
internal fun parseItemInstant(iso: String?): Instant? {
    if (iso.isNullOrBlank()) return null
    return runCatching { Instant.parse(iso) }.getOrNull()
        ?: runCatching { ZonedDateTime.parse(iso).toInstant() }.getOrNull()
}

/** A line that only opens or closes a code fence. */
private val FENCE_LINE = Regex("""^\s*(?:`{3,}|~{3,})[^`]*$""")

/** A clock time such as `08:16`, `8:16:02` or `8:16 PM`. Group 1 is the minutes. */
private val CLOCK = Regex("""(?<![\d:.])\d{1,2}:(\d{2})(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\b\.?)?(?![\d:])""")

private val BLOCK_MARKER = Regex("""^\s*(?:#{1,6}\s+|[-*+]\s+)""")
private val STRONG_MARKER = Regex("""\*\*|__""")
private val EDGE_EMPHASIS = Regex("""(?<![\p{L}\p{N}])[*_]+|[*_]+(?![\p{L}\p{N}])""")
private val EMPTY_BRACKETS = Regex("""\(\s*\)|\[\s*]""")
private val SPACE_INSIDE_OPENING = Regex("""([(\[])\s+""")
private val SPACE_INSIDE_CLOSING = Regex("""\s+([)\]])""")
private val WHITESPACE = Regex("""\s+""")

/** Characters a source puts between the parts of a lead-in. Alone, they say nothing. */
private const val SEPARATORS = ":·•—–-,;|"

/**
 * One line of an item's lead-in or tail, as plain text, without what the row
 * states natively: [authorName] where it stands as a whole word, the first
 * clock time whose minutes are those of the item's own time in some time
 * zone ([minuteOfHour] is the item's UTC minute), Markdown block and emphasis
 * markers, and the separators left standing alone. Returns an empty string
 * when nothing that says something remains.
 */
internal fun cleanDecorationLine(line: String, authorName: String?, minuteOfHour: Int?): String {
    var text = BLOCK_MARKER.replaceFirst(line, "")
    if (authorName != null) text = removeWholeWord(text, authorName)
    if (minuteOfHour != null) {
        // Time zones sit a multiple of fifteen minutes from UTC.
        val clock = CLOCK.findAll(text).firstOrNull { (it.groupValues[1].toInt() - minuteOfHour).mod(15) == 0 }
        if (clock != null) text = text.removeRange(clock.range)
    }
    text = STRONG_MARKER.replace(text, "")
    text = EDGE_EMPHASIS.replace(text, "")
    repeat(2) { text = EMPTY_BRACKETS.replace(text, " ") }
    text = SPACE_INSIDE_OPENING.replace(text, "$1")
    text = SPACE_INSIDE_CLOSING.replace(text, "$1")

    val kept = ArrayList<String>()
    for (token in WHITESPACE.split(text.trim())) {
        if (token.isEmpty()) continue
        val separator = token.all { it in SEPARATORS }
        when {
            !separator -> kept += token
            // A separator opens nothing and follows no other separator, and a colon or comma left alone joins nothing.
            kept.isEmpty() || kept.last().all { it in SEPARATORS } || token.all { it in ":,;" } -> Unit
            else -> kept += token
        }
    }
    while (kept.isNotEmpty() && kept.last().all { it in SEPARATORS }) kept.removeAt(kept.lastIndex)
    val cleaned = kept.joinToString(" ").trimEnd(':', ',', ';').trimStart(':', ',', ';').trim()
    return if (saysSomething(cleaned)) cleaned else ""
}

/** Remove the first occurrence of [word] in [text] that is not part of a longer word. */
private fun removeWholeWord(text: String, word: String): String {
    var from = 0
    while (true) {
        val at = text.indexOf(word, from)
        if (at < 0) return text
        val end = at + word.length
        val before = if (at > 0) text.codePointBefore(at) else null
        val after = if (end < text.length) text.codePointAt(end) else null
        val joined = (before != null && Character.isLetterOrDigit(before) && Character.isLetterOrDigit(word.codePointAt(0))) ||
            (after != null && Character.isLetterOrDigit(after) && Character.isLetterOrDigit(word.codePointBefore(word.length)))
        if (!joined) return text.removeRange(at, end)
        from = at + 1
    }
}

/** A letter, a digit or a pictograph: something other than punctuation, arrows and spacing. */
private fun saysSomething(text: String): Boolean {
    var index = 0
    while (index < text.length) {
        val codePoint = text.codePointAt(index)
        if (Character.isLetterOrDigit(codePoint) || Character.getType(codePoint) == Character.OTHER_SYMBOL.toInt()) return true
        index += Character.charCount(codePoint)
    }
    return false
}
