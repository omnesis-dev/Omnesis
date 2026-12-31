// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import android.icu.text.BreakIterator
import java.util.Locale

/**
 * A line-by-line comparison of two privacy policy texts, the same one the web portal shows before
 * a policy is saved: removed lines, added lines and unchanged context, with the changed words
 * of a replaced line marked, unchanged runs collapsed to a count and long results split into pages.
 *
 * The comparison is a longest-common-subsequence diff bounded in size, so a whole 64 000-character
 * policy that changed everywhere still compares in bounded time: past the bound the common start
 * and end are kept and everything between them reads as removed then added.
 */
internal object PrivacyPolicyDiff {
    enum class Kind { SAME, ADD, REMOVE }

    /** A run of text inside a changed line. */
    data class Span(val kind: Kind, val value: String)

    /**
     * [spans] is set on a removed line paired with the added line that replaced it, and on that
     * added line: the word comparison of the pair.
     */
    data class Line(
        val kind: Kind,
        val oldLine: Int?,
        val newLine: Int?,
        val text: String,
        val spans: List<Span>? = null,
    ) {
        /** The spans a row of this line shows: its own changes and the unchanged words. */
        val visibleSpans: List<Span>? get() = spans?.filter { it.kind == Kind.SAME || it.kind == kind }
    }

    sealed interface Row {
        data class Changed(val line: Line) : Row

        /** Unchanged lines left out between context lines. */
        data class Omitted(val count: Int) : Row
    }

    data class Page(val rows: List<Row>, val page: Int, val totalPages: Int, val added: Int, val removed: Int)

    const val MAX_LINE_CELLS = 250_000
    const val MAX_WORD_CELLS = 40_000
    const val CONTEXT_LINES = 2
    const val PAGE_SIZE = 1000

    /** Every line of [after] against [before]. */
    fun lines(before: String, after: String): List<Line> {
        val changes = sequence(before.split("\n"), after.split("\n"), MAX_LINE_CELLS)
        val rows = mutableListOf<Line>()
        var oldLine = 1
        var newLine = 1
        var index = 0
        while (index < changes.size) {
            val change = changes[index]
            if (change.kind == Kind.SAME) {
                rows += Line(Kind.SAME, oldLine++, newLine++, change.value)
                index += 1
                continue
            }
            val removed = mutableListOf<String>()
            val added = mutableListOf<String>()
            while (index < changes.size && changes[index].kind != Kind.SAME) {
                (if (changes[index].kind == Kind.REMOVE) removed else added) += changes[index].value
                index += 1
            }
            val paired = minOf(removed.size, added.size)
            for (pair in 0 until paired) {
                val spans = words(removed[pair], added[pair])
                rows += Line(Kind.REMOVE, oldLine++, null, removed[pair], spans)
                rows += Line(Kind.ADD, null, newLine++, added[pair], spans)
            }
            removed.drop(paired).forEach { rows += Line(Kind.REMOVE, oldLine++, null, it) }
            added.drop(paired).forEach { rows += Line(Kind.ADD, null, newLine++, it) }
        }
        return rows
    }

    /** The comparison with unchanged runs longer than the context collapsed; every changed line stays. */
    fun compact(before: String, after: String): List<Row> {
        val all = lines(before, after)
        val rows = mutableListOf<Row>()
        var index = 0
        while (index < all.size) {
            if (all[index].kind != Kind.SAME) {
                rows += Row.Changed(all[index++])
                continue
            }
            val start = index
            while (index < all.size && all[index].kind == Kind.SAME) index += 1
            val run = all.subList(start, index)
            if (run.size <= CONTEXT_LINES * 2 + 1) {
                run.mapTo(rows, Row::Changed)
            } else {
                run.take(CONTEXT_LINES).mapTo(rows, Row::Changed)
                rows += Row.Omitted(run.size - CONTEXT_LINES * 2)
                run.takeLast(CONTEXT_LINES).mapTo(rows, Row::Changed)
            }
        }
        return rows
    }

    /** One page of the collapsed comparison. A page out of range is clamped. */
    fun page(before: String, after: String, page: Int = 0): Page {
        val rows = compact(before, after)
        val totalPages = maxOf(1, (rows.size + PAGE_SIZE - 1) / PAGE_SIZE)
        val current = page.coerceIn(0, totalPages - 1)
        fun count(kind: Kind) = rows.count { it is Row.Changed && it.line.kind == kind }
        return Page(
            rows = rows.drop(current * PAGE_SIZE).take(PAGE_SIZE),
            page = current,
            totalPages = totalPages,
            added = count(Kind.ADD),
            removed = count(Kind.REMOVE),
        )
    }

    /** One replaced line compared word by word, so that two different words never share a stray letter. */
    fun words(before: String, after: String): List<Span> =
        merged(sequence(tokens(before), tokens(after), MAX_WORD_CELLS))

    private data class Change<T>(val kind: Kind, val value: T)

    /** The words, spaces and signs of a text. */
    private fun tokens(text: String): List<String> = buildList {
        val boundaries = BreakIterator.getWordInstance(Locale.ENGLISH).apply { setText(text) }
        var start = boundaries.first()
        while (true) {
            val end = boundaries.next()
            if (end == BreakIterator.DONE) break
            add(text.substring(start, end))
            start = end
        }
    }

    private fun <T> sequence(before: List<T>, after: List<T>, maxCells: Int): List<Change<T>> {
        lcs(before, after, maxCells)?.let { return it }
        var prefix = 0
        while (prefix < before.size && prefix < after.size && before[prefix] == after[prefix]) prefix += 1
        var suffix = 0
        while (suffix < before.size - prefix && suffix < after.size - prefix &&
            before[before.size - 1 - suffix] == after[after.size - 1 - suffix]
        ) suffix += 1
        return before.take(prefix).map { Change(Kind.SAME, it) } +
            before.subList(prefix, before.size - suffix).map { Change(Kind.REMOVE, it) } +
            after.subList(prefix, after.size - suffix).map { Change(Kind.ADD, it) } +
            before.takeLast(suffix).map { Change(Kind.SAME, it) }
    }

    /**
     * The longest-common-subsequence edit script, or null when the table would exceed [maxCells].
     * Ties prefer a removal first, so a replaced line reads as its old text then its new text.
     */
    private fun <T> lcs(before: List<T>, after: List<T>, maxCells: Int): List<Change<T>>? {
        val rows = before.size
        val columns = after.size
        if (rows.toLong() * columns > maxCells) return null
        val width = columns + 1
        val table = IntArray((rows + 1) * width)
        for (left in rows - 1 downTo 0) {
            for (right in columns - 1 downTo 0) {
                val offset = left * width + right
                table[offset] = if (before[left] == after[right]) {
                    table[(left + 1) * width + right + 1] + 1
                } else {
                    maxOf(table[(left + 1) * width + right], table[offset + 1])
                }
            }
        }
        val changes = ArrayList<Change<T>>(rows + columns)
        var left = 0
        var right = 0
        while (left < rows && right < columns) {
            changes += when {
                before[left] == after[right] -> Change(Kind.SAME, before[left++]).also { right += 1 }
                table[(left + 1) * width + right] >= table[left * width + right + 1] -> Change(Kind.REMOVE, before[left++])
                else -> Change(Kind.ADD, after[right++])
            }
        }
        while (left < rows) changes += Change(Kind.REMOVE, before[left++])
        while (right < columns) changes += Change(Kind.ADD, after[right++])
        return changes
    }

    /** Adjacent words of one kind joined, so changed words side by side are one highlighted run. */
    private fun merged(changes: List<Change<String>>): List<Span> {
        val spans = mutableListOf<Span>()
        var index = 0
        while (index < changes.size) {
            val kind = changes[index].kind
            val value = StringBuilder()
            while (index < changes.size && changes[index].kind == kind) value.append(changes[index++].value)
            spans += Span(kind, value.toString())
        }
        return spans
    }
}
