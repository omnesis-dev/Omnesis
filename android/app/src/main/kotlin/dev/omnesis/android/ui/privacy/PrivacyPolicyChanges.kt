// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy



/**
 * What two texts of a policy say differently, as the owner thinks of it: the rules of its tables that were added,
 * taken away or decided another way, and how much of the text around them changed. iPhone compares them the same way.
 */
internal data class PrivacyPolicyChanges(
    val rules: List<Rule>,
    val addedLines: Int,
    val removedLines: Int,
    /** The texts differ, and nothing above says how: the rules or lines only moved. */
    val onlyMoved: Boolean,
) {
    enum class Kind { ADDED, REMOVED, CHANGED }

    /** [detail] has its decisions, or for a changed rule only those that differ: "Summary: Allow → Deny". */
    data class Rule(val kind: Kind, val name: String, val detail: String)

    /** A rule's name with how many rules of that name came before it. */
    private data class RowId(val name: String, val earlier: Int)

    private class Row(val id: RowId, val columns: List<String>, val cells: List<String>) {
        fun whole(kind: Kind) = Rule(kind, id.name, cells.joinToString(" · "))

        fun changedFrom(old: Row): Rule? {
            if (cells == old.cells) return null
            val parts = (0 until maxOf(cells.size, old.cells.size)).mapNotNull { index ->
                val was = old.cells.getOrElse(index) { "–" }
                val now = cells.getOrElse(index) { "–" }
                val column = columns.getOrNull(index).orEmpty()
                if (was == now) null else (if (column.isEmpty()) "" else "$column: ") + "$was → $now"
            }
            return Rule(Kind.CHANGED, id.name, parts.joinToString("\n"))
        }
    }

    companion object {
        fun between(before: String, after: String): PrivacyPolicyChanges {
            val (old, oldText) = read(before)
            val (new, newText) = read(after)
            val known = old.associateBy { it.id }
            val kept = new.map { it.id }.toSet()
            val rules = old.filter { it.id !in kept }.map { it.whole(Kind.REMOVED) } +
                new.mapNotNull { row -> known[row.id].let { if (it == null) row.whole(Kind.ADDED) else row.changedFrom(it) } }
            val text = PrivacyPolicyDiff.page(oldText, newText)
            return PrivacyPolicyChanges(
                rules, text.added, text.removed,
                onlyMoved = before != after && rules.isEmpty() && text.added == 0 && text.removed == 0,
            )
        }

        /** The rules of every table, and the text without them. */
        private fun read(text: String): Pair<List<Row>, String> {
            val lines = text.split("\n")
            val rows = mutableListOf<Row>()
            val rest = mutableListOf<String>()
            val seen = mutableMapOf<String, Int>()
            var columns: List<String>? = null
            lines.forEachIndexed { index, line ->
                val cells = cells(line)
                val known = columns
                when {
                    cells == null -> { columns = null; rest += line }
                    isRule(cells) -> { columns = lines.getOrNull(index - 1)?.let(::cells); rest += line }
                    known != null -> {
                        val name = cells.first()
                        val earlier = seen.getOrDefault(name, 0)
                        seen[name] = earlier + 1
                        rows += Row(RowId(name, earlier), known.drop(1), cells.drop(1))
                    }
                    else -> rest += line
                }
            }
            return rows to rest.joinToString("\n")
        }

        private fun cells(line: String): List<String>? {
            val trimmed = line.trim()
            if (trimmed.length < 2 || !trimmed.startsWith("|") || !trimmed.endsWith("|")) return null
            return trimmed.drop(1).dropLast(1).split("|").map(String::trim)
        }

        /** The line of dashes under a table's column names. */
        private fun isRule(cells: List<String>): Boolean = cells.all { cell -> cell.isNotEmpty() && cell.all { it in "-:" } }
    }
}
