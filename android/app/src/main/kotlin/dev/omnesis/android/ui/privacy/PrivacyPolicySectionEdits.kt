// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Column
import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Credentials
import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Decision
import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Row
import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Section

// What can be changed about a policy read as sections. Each edit answers with the whole policy, so the rest of it is
// carried over character for character.

/** The answers one cell can be given, always including the one it has. */
internal fun PrivacyPolicySections.choices(row: Row, column: Column): List<Decision> = Decision.entries.filter { decision ->
    when {
        decision == row[column] -> true
        !column.takes(decision) -> false
        !row.isCredentials -> true
        column == Column.EXACT -> decision == Decision.APPROVE || decision == Decision.DENY
        else -> decision != Decision.APPROVE || asksForCredentials
    }
}

/**
 * The policy with one cell of its table changed and nothing else, or null when that cannot be done: no such row, an
 * answer the column does not have, or a credentials cell that would contradict the clause, which is changed with
 * [settingCredentialApproval] instead.
 */
internal fun PrivacyPolicySections.setting(label: String, column: Column, decision: Decision): String? {
    val row = rows?.firstOrNull { it.label == policyLabel(label) } ?: return null
    if (decision !in choices(row, column)) return null
    val next = text.writing(row, mapOf(column to decision))
    val contradicts = row.isCredentials && credentialsAgree && !PrivacyPolicySections(next).credentialsAgree
    return if (contradicts) null else next
}

/**
 * The policy with credentials asked about, or blocked outright, everywhere it says so: the clause the gateway follows,
 * the sentence that describes it, and the credentials row. Null when the words cannot be found where they can be changed
 * safely.
 */
internal fun PrivacyPolicySections.settingCredentialApproval(asks: Boolean): String? {
    if (rows == null) return null
    val row = credentialsRow
    val decisions = when {
        row == null -> emptyMap()
        !asks -> Column.entries.associateWith { column ->
            if (column == Column.EXACT || row[column] == Decision.APPROVE) Decision.DENY else row[column]
        }
        row.decisions.values.all { it == Decision.DENY } -> Column.entries.associateWith { Decision.APPROVE }
        else -> mapOf(Column.EXACT to Decision.APPROVE)
    }
    val answered = if (row == null) text else text.writing(row, decisions)
    val next = if (asks) {
        filingClause(answered.replaceOnce(Credentials.DENY_SENTENCE, Credentials.APPROVAL_SENTENCE))
    } else {
        droppingClause(answered).replaceOnce(Credentials.APPROVAL_SENTENCE, Credentials.DENY_SENTENCE)
    }
    val result = PrivacyPolicySections(next)
    return next.takeIf { result.rows != null && result.asksForCredentials == asks && result.credentialsAgree }
}

/**
 * What putting typed words in place of a section comes to. [asks] is set when the edit itself turns the asking about
 * credentials on or off, because it adds or removes the clause; [together] is then the text with everything else that
 * speaks of credentials brought into line.
 */
internal data class PolicySectionEdit(val text: String, val asks: Boolean? = null, val together: String? = null)

/** Puts [typed] in place of [section], or null when [text] no longer holds that section where it was read. */
internal fun editPolicySection(text: String, section: Section, typed: String): PolicySectionEdit? {
    val next = replacePolicySection(text, section, typed) ?: return null
    val asks = PrivacyPolicySections.asksForCredentials(next)
    if (asks == PrivacyPolicySections.asksForCredentials(text)) return PolicySectionEdit(next)
    return PolicySectionEdit(next, asks, PrivacyPolicySections(next).settingCredentialApproval(asks))
}

internal fun replacePolicySection(text: String, section: Section, typed: String): String? {
    if (!text.startsWith(section.text, section.start)) return null
    return text.substring(0, section.start) + keepingLineEndings(section.body, typed, text) + text.substring(section.bodyEnd)
}

private fun String.writing(row: Row, decisions: Map<Column, Decision>): String =
    // From the last cell to the first, so the places of the others stay true.
    Column.entries.reversed().fold(this) { text, column ->
        val decision = decisions[column]
        if (decision == null || decision == row[column]) text
        else text.replaceRange(row.cells.getValue(column), decision.words)
    }

private fun String.replaceOnce(search: String, replacement: String): String {
    val at = indexOf(search)
    return if (at == -1) this else replaceRange(at, at + search.length, replacement)
}

/** The lines from the approval heading up to the next heading. */
private fun approvalSection(lines: List<String>): IntRange? {
    val heading = lines.indexOfFirst { it.trimPolicySpace() == Credentials.HEADING }
    if (heading == -1) return null
    var end = heading + 1
    while (end < lines.size && !isPolicyHeading(lines[end])) end += 1
    return heading until end
}

/** Adds the clause after the approval requirements already there, or under a new heading at the end. */
private fun filingClause(text: String): String {
    if (PrivacyPolicySections.asksForCredentials(text)) return text
    val lines = text.split('\n')
    val section = approvalSection(lines)
    if (section == null) {
        val cr = if ("\r\n" in text) "\r" else ""
        val written = lines.dropLastWhile { it.trimPolicySpace().isEmpty() }
        return (written + listOf(cr, Credentials.HEADING + cr, cr, Credentials.CLAUSE + cr, "")).joinToString("\n")
    }
    val cr = if (lines[section.first].endsWith("\r")) "\r" else ""
    var at = section.last + 1
    while (at > section.first + 1 && lines[at - 1].trimPolicySpace().isEmpty()) at -= 1
    return (lines.take(at) + (Credentials.CLAUSE + cr) + lines.drop(at)).joinToString("\n")
}

/** Takes the clause out, and its section with it when that held nothing else. */
private fun droppingClause(text: String): String {
    val lines = text.split('\n')
    val kept = lines.filter { line -> line.removeSuffix("\r").let { it != Credentials.CLAUSE && it != Credentials.LEGACY_CLAUSE } }
    if (kept.size == lines.size) return text
    val section = approvalSection(kept)
    if (section == null || section.drop(1).any { kept[it].trimPolicySpace().isNotEmpty() }) return kept.joinToString("\n")
    val before = kept.take(section.first).dropLastWhile { it.trimPolicySpace().isEmpty() }
    val after = kept.drop(section.last + 1).ifEmpty { listOf("") }
    return (before + after).joinToString("\n")
}

private val LINE_ENDING = Regex("\\r\\n|\\r|\\n")

private class PolicyLine(val words: String, val ending: String)

private fun linesWithEndings(text: String): List<PolicyLine> {
    val lines = mutableListOf<PolicyLine>()
    var start = 0
    LINE_ENDING.findAll(text).forEach { match ->
        lines += PolicyLine(text.substring(start, match.range.first), match.value)
        start = match.range.last + 1
    }
    lines += PolicyLine(text.substring(start), "")
    return lines
}

/**
 * [original] as retyped in a text field. A field may hand every line ending back as the same character, so the lines that
 * still say what they said keep the ending they had, and a text nobody changed comes back unchanged.
 */
internal fun keepingLineEndings(original: String, typed: String, document: String = original): String {
    val before = linesWithEndings(original)
    val after = linesWithEndings(typed)
    val shorter = minOf(before.size, after.size)
    var head = 0
    while (head < shorter && before[head].words == after[head].words) head += 1
    var tail = 0
    while (tail < shorter - head && before[before.size - 1 - tail].words == after[after.size - 1 - tail].words) tail += 1
    val usual = LINE_ENDING.find(document)?.value ?: "\n"
    return after.withIndex().joinToString("") { (index, line) ->
        val fromEnd = after.size - index
        val same = when {
            index < head -> before[index]
            fromEnd <= tail -> before[before.size - fromEnd]
            else -> null
        }
        when {
            index == after.size - 1 -> line.words
            else -> line.words + (same?.ending?.ifEmpty { null } ?: usual)
        }
    }
}
