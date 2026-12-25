// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import java.text.Normalizer

/**
 * A privacy policy read as sections, so it can be edited a part at a time.
 *
 * The whole text stays the only thing a policy is. Sections are consecutive ranges of it that together cover every
 * character, so putting them back together gives the same text, and an edit replaces only the characters it is about.
 *
 * The rules table and the credentials clause follow the gateway's grammar
 * (`packages/gateway/src/privacy/policy-schema.ts`). The portal, the iPhone and Mac, and the Linux and Windows apps
 * each carry the same reader, and all of them are held to `wire-fixtures/privacy-policy-sections.json`.
 */
internal class PrivacyPolicySections(val text: String) {
    enum class Column(val key: String) { EXISTENCE("existence"), SUMMARY("summary"), EXACT("exact") }

    /** [words] is what the table says, which is the same in every language. */
    enum class Decision(val key: String, val words: String) {
        ALLOW("allow", "Allow"),
        REDUCE("reduce", "Release with reductions"),
        APPROVE("approve", "Approval required"),
        DENY("deny", "Deny"),
    }

    /** One kind of information. [cells] is where each answer stands in the policy. */
    data class Row(val label: String, val decisions: Map<Column, Decision>, val cells: Map<Column, IntRange>) {
        val isCredentials: Boolean get() = label == Credentials.ROW_LABEL

        operator fun get(column: Column): Decision = decisions.getValue(column)
    }

    /** A range of the policy: the rules table, or a part written in words. [bodyEnd] is where the blank lines after it begin. */
    data class Section(
        val isTable: Boolean,
        val title: String?,
        val preview: String,
        val start: Int,
        val bodyEnd: Int,
        val end: Int,
        val text: String,
    ) {
        /** The words of the section as its page shows them, without the blank lines after them. */
        val body: String get() = text.substring(0, bodyEnd - start)

        /** Whether it holds the clause that decides what happens to credentials. */
        val holdsCredentialClause: Boolean get() = !isTable && asksForCredentials(text)

        /** Whether it says what happens to credentials, without deciding it. */
        val describesCredentials: Boolean
            get() = !isTable && (Credentials.DENY_SENTENCE in text || Credentials.APPROVAL_SENTENCE in text)
    }

    /**
     * The exact words the gateway looks for. While the clause is in a policy, an answer holding a password, code or key
     * waits for the owner's approval; once it is gone or reworded, such an answer is blocked and cannot be approved.
     */
    object Credentials {
        const val ROW_LABEL = "Passwords, authentication codes, tokens, private keys, and recovery codes"
        const val HEADING = "## Always requires approval"
        const val CLAUSE =
            "- **Credential release**: Approval is required for every request; a prior approval never applies to a later release."

        /** An earlier wording, which the gateway turns into [CLAUSE] when it saves. */
        const val LEGACY_CLAUSE =
            "- **Credential release**: Approval is required for every request, and standing allowances never apply."
        const val DENY_SENTENCE = "Credentials are blocked outright and cannot be released even with approval."
        const val APPROVAL_SENTENCE = "Credentials are held for your approval of the exact answer, one request at a time."
    }

    private val table = readTable(text)

    /** The rules table, or null when there is none, several, or one that cannot be read; the policy is then edited as text only. */
    val rows: List<Row>? get() = table?.rows
    val sections: List<Section> = readSections(text, table)
    val credentialsRow: Row? = rows?.firstOrNull { it.isCredentials }

    /** Whether the policy asks before a credential is released, rather than blocking it. */
    val asksForCredentials: Boolean = asksForCredentials(text)

    /**
     * Whether the table and the written rules say the same about credentials as the gateway does. The gateway follows the
     * clause alone.
     */
    val credentialsAgree: Boolean = run {
        val row = credentialsRow
        if (asksForCredentials) {
            (row == null || row[Column.EXACT] == Decision.APPROVE) && Credentials.DENY_SENTENCE !in text
        } else {
            val promises = row != null &&
                (row[Column.EXACT] != Decision.DENY || row.decisions.containsValue(Decision.APPROVE))
            !promises && Credentials.APPROVAL_SENTENCE !in text
        }
    }

    companion object {
        fun asksForCredentials(text: String): Boolean = Credentials.CLAUSE in text || Credentials.LEGACY_CLAUSE in text
    }
}

private class PolicyTable(val start: Int, val end: Int, val rows: List<PrivacyPolicySections.Row>)

/** The characters the gateway takes for white space, which are not the ones the platform does. */
private const val SPACE_CLASS = "\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF"
private const val SPACES = "\t\n\u000B\u000C\r \u00A0\u1680\u2028\u2029\u202F\u205F\u3000\uFEFF"

private fun Char.isPolicySpace() = this in SPACES || this in '\u2000'..'\u200A'

internal fun String.trimPolicySpace(): String = trim { it.isPolicySpace() }

private const val TABLE_HEADER = "| Information | Existence | Summary | Exact or original |"
private const val TABLE_CELLS = 4
private val SEPARATOR_CELL = Regex("[$SPACE_CLASS]*:?-{3,}:?[$SPACE_CLASS]*")
private val HEADING = Regex("\\A[$SPACE_CLASS]{0,3}#{1,6}[$SPACE_CLASS]")
private val FENCE = Regex(" {0,3}(`{3,}|~{3,})([^\\n\\r\\u2028\\u2029]*)")
private val FENCE_START = Regex("\\A(`{3}|~{3})")
private val LIST_MARK = Regex("\\A([-*+]|[0-9]+[.)]) +")

internal fun isPolicyHeading(line: String): Boolean = HEADING.containsMatchIn(line)

/** The cells of a table row with where each stands in the line, or null when it is not a row. */
private fun splitRow(line: String): List<Pair<String, Int>>? {
    val cells = line.split('|')
    if (cells.size != TABLE_CELLS + 2 || cells.first().isNotEmpty() || cells.last().trimPolicySpace().isNotEmpty()) return null
    var at = 1
    return cells.subList(1, cells.size - 1).map { cell -> (cell to at).also { at += cell.length + 1 } }
}

private fun readRow(line: String, lineStart: Int): PrivacyPolicySections.Row? {
    val cells = splitRow(line) ?: return null
    val label = policyLabel(cells[0].first.trimPolicySpace())
    if (label.isEmpty()) return null
    val decisions = mutableMapOf<PrivacyPolicySections.Column, PrivacyPolicySections.Decision>()
    val places = mutableMapOf<PrivacyPolicySections.Column, IntRange>()
    PrivacyPolicySections.Column.entries.forEachIndexed { index, column ->
        val (cell, at) = cells[index + 1]
        val word = cell.trimPolicySpace()
        val decision = PrivacyPolicySections.Decision.entries.firstOrNull { it.words.lowercase() == word.lowercase() }
        if (decision == null || !column.takes(decision)) return null
        val start = lineStart + at + cell.indexOf(word)
        decisions[column] = decision
        places[column] = start until start + word.length
    }
    return PrivacyPolicySections.Row(label, decisions, places)
}

/** Whether something exists is a yes or a no: there is nothing to reduce. */
internal fun PrivacyPolicySections.Column.takes(decision: PrivacyPolicySections.Decision): Boolean =
    this != PrivacyPolicySections.Column.EXISTENCE || decision != PrivacyPolicySections.Decision.REDUCE

internal fun policyLabel(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFC)

private fun readTable(text: String): PolicyTable? {
    val start = text.indexOf(TABLE_HEADER)
    if (start == -1 || text.indexOf(TABLE_HEADER, start + TABLE_HEADER.length) != -1) return null
    val lines = text.substring(start).split('\n')
    if (lines.size < 3) return null
    if (splitRow(lines[1])?.all { (cell, _) -> SEPARATOR_CELL.matches(cell) } != true) return null
    val rows = mutableListOf<PrivacyPolicySections.Row>()
    var end = start + lines[0].length + 1 + lines[1].length
    for (line in lines.drop(2)) {
        if (!line.startsWith("|")) break
        val row = readRow(line, end + 1)
        if (row == null || rows.any { it.label == row.label }) return null
        rows += row
        end += 1 + line.length
    }
    return if (rows.isEmpty()) null else PolicyTable(start, end, rows)
}

/** Where each heading outside a code fence starts. */
private fun headingStarts(text: String): List<Int> {
    val starts = mutableListOf<Int>()
    var fence: String? = null
    var at = 0
    for (line in text.split('\n')) {
        val mark = FENCE.matchEntire(line.removeSuffix("\r"))?.destructured
        val open = fence
        if (open != null) {
            if (mark != null) {
                val (sign, rest) = mark
                if (sign[0] == open[0] && sign.length >= open.length && rest.trimPolicySpace().isEmpty()) fence = null
            }
        } else if (mark != null && !(mark.component1()[0] == '`' && '`' in mark.component2())) {
            fence = mark.component1()
        } else if (isPolicyHeading(line)) {
            starts += at
        }
        at += line.length + 1
    }
    return starts
}

private fun Char.isBlankCharacter() = this == ' ' || this == '\t' || this == '\r' || this == '\n'

private fun String.isBlankLines() = all { it.isBlankCharacter() }

/** Where a section's own words end and the blank lines that set it apart begin. */
private fun bodyLength(text: String): Int {
    val trailing = text.indexOfLast { !it.isBlankCharacter() } + 1
    return (trailing until text.length).firstOrNull { text[it] == '\r' || text[it] == '\n' } ?: text.length
}

/** The first lines under a section's heading, without their Markdown marks. */
private fun previewOf(lines: List<String>): String = lines
    .map { it.trimPolicySpace() }
    .filter { it.isNotEmpty() && !FENCE_START.containsMatchIn(it) }
    .take(3)
    .joinToString(" ") { it.replaceFirst(LIST_MARK, "").replace("**", "") }
    .replace('\r', ' ')

private fun describeSection(text: String, start: Int, end: Int, first: Boolean): PrivacyPolicySections.Section {
    val own = text.substring(start, end)
    val all = own.split('\n')
    val lines = all.drop(minOf(all.indexOfFirst { !it.isBlankLines() }.let { if (it == -1) all.size else it }, all.size - 1))
    val heading = lines.first().takeIf(::isPolicyHeading)?.trimPolicySpace()
    // The policy's own title says nothing about what its first section holds.
    val isTitle = first && heading != null && !heading.startsWith("##")
    return PrivacyPolicySections.Section(
        isTable = false,
        title = if (isTitle) null else heading?.trimStart('#')?.trimEnd('#')?.trimPolicySpace(),
        preview = previewOf(if (heading == null) lines else lines.drop(1)),
        start = start,
        bodyEnd = start + bodyLength(own),
        end = end,
        text = own,
    )
}

private fun readSections(text: String, table: PolicyTable?): List<PrivacyPolicySections.Section> {
    val cuts = sortedSetOf(0, text.length)
    headingStarts(text).filterTo(cuts) { table == null || it < table.start || it > table.end }
    if (table != null) {
        cuts += table.start
        val written = (table.end until text.length).firstOrNull { !text[it].isBlankCharacter() } ?: text.length
        cuts += maxOf(table.end, text.substring(0, written).lastIndexOf('\n') + 1)
    }
    class Piece(val start: Int, var end: Int, var isTable: Boolean)

    val pieces = mutableListOf<Piece>()
    cuts.zipWithNext { start, end ->
        val before = pieces.lastOrNull()
        val isTable = start == table?.start
        // Blank lines belong to the section they follow, or to the first one there is.
        if (before != null && text.substring(start, end).isBlankLines()) {
            before.end = end
        } else if (before != null && text.substring(before.start, before.end).isBlankLines()) {
            before.end = end
            before.isTable = isTable
        } else {
            pieces += Piece(start, end, isTable)
        }
    }
    return pieces.mapIndexed { index, piece ->
        if (piece.isTable && table != null) {
            PrivacyPolicySections.Section(true, null, "", piece.start, table.end, piece.end, text.substring(piece.start, piece.end))
        } else {
            describeSection(text, piece.start, piece.end, first = index == 0)
        }
    }
}
