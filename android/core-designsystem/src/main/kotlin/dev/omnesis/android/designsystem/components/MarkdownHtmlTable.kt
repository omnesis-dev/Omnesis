// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.designsystem.components

/** Inert table text only: no HTML layout, URL annotations, Markdown interpretation or resource loading. */
internal object MarkdownHtmlTable {
    const val maxChars = 65_536
    private const val maxRows = 200
    private const val maxColumns = 16
    private const val maxCells = 2_048
    private val inlineTags = setOf("b", "strong", "i", "em", "u", "s", "span", "a", "code", "p", "div")
    private val whitespace = Regex("\\s+")
    private val sections = setOf("thead", "tbody", "tfoot")
    private val entities = mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to "\u00a0")

    fun starts(line: String): Boolean = line.trimStart().let {
        it.startsWith("<table", ignoreCase = true) && it.getOrNull(6).let { c -> c == '>' || c?.isWhitespace() == true }
    }

    /** Unsupported or malformed structures remain literal rather than losing cells or moving their values. */
    fun parse(html: String): MdBlock.Table? {
        if (html.length > maxChars) return null
        val stack = mutableListOf<String>()
        val rows = mutableListOf<List<String>>()
        var headers = emptyList<String>()
        var row = mutableListOf<String>()
        var allHeaders = true
        var cell: StringBuilder? = null
        var span = 1
        var cells = 0
        var rowCount = 0
        var ended = false
        var i = 0
        while (i < html.length) {
            if (html[i] != '<') {
                val end = html.indexOf('<', i).let { if (it < 0) html.length else it }
                val text = html.substring(i, end)
                if (cell != null) cell.append(text.replace(whitespace, " "))
                else if (text.isNotBlank()) return null
                i = end
                continue
            }
            val tag = tag(html, i) ?: return null
            i = tag.end
            if (ended) return null
            val name = tag.name
            if (tag.closing) {
                if (tag.attributes.isNotEmpty() || tag.selfClosing || stack.lastOrNull() != name) return null
                stack.removeAt(stack.lastIndex)
                when (name) {
                    "td", "th" -> {
                        val value = cell ?: return null
                        cells += span
                        if (cells > maxCells || row.size + span > maxColumns) return null
                        row.add(decodeEntities(value.toString().trim()))
                        repeat(span - 1) { row.add("") }
                        cell = null
                    }
                    "tr" -> {
                        if (row.isEmpty() || ++rowCount > maxRows) return null
                        if (rowCount == 1 && allHeaders) headers = row.toList() else rows.add(row.toList())
                        row = mutableListOf()
                        allHeaders = true
                    }
                    "p", "div" -> if (cell?.isNotEmpty() == true && cell.last() != '\n') cell.append('\n')
                    "table" -> ended = true
                }
                continue
            }
            if (tag.selfClosing && name != "br") return null
            val parent = stack.lastOrNull()
            when {
                name == "table" -> if (parent != null || rowCount != 0) return null
                name in sections -> if (parent != "table") return null
                name == "tr" -> if (parent != "table" && parent !in sections) return null
                name == "td" || name == "th" -> {
                    if (parent != "tr" || cell != null) return null
                    span = tag.attributes["colspan"]?.toIntOrNull() ?: if ("colspan" in tag.attributes) return null else 1
                    if (span !in 1..maxColumns || tag.attributes["rowspan"]?.let { it.toIntOrNull() != 1 } == true) return null
                    cell = StringBuilder()
                    allHeaders = allHeaders && name == "th"
                }
                name == "br" -> {
                    if (cell == null) return null
                    cell.append('\n')
                }
                name in inlineTags -> {
                    if (cell == null) return null
                    if ((name == "p" || name == "div") && cell.isNotEmpty() && cell.last() != '\n') cell.append('\n')
                }
                else -> return null
            }
            if (name != "br") stack.add(name)
        }
        return if (ended && stack.isEmpty() && rowCount > 0) MdBlock.Table(headers, rows, literalCells = true) else null
    }

    private data class Tag(val name: String, val closing: Boolean, val selfClosing: Boolean, val attributes: Map<String, String>, val end: Int)

    /** Quote-aware linear scanner; attributes are parsed only for numeric spans and never interpreted. */
    private fun tag(html: String, start: Int): Tag? {
        var i = start + 1
        val closing = html.getOrNull(i) == '/'
        if (closing) i++
        val nameStart = i
        while (html.getOrNull(i)?.isLetter() == true) i++
        if (i == nameStart) return null
        val name = html.substring(nameStart, i).lowercase()
        val attributes = mutableMapOf<String, String>()
        while (i < html.length) {
            val beforeWhitespace = i
            while (html.getOrNull(i)?.isWhitespace() == true) i++
            if (html.getOrNull(i) == '>') return Tag(name, closing, false, attributes, i + 1)
            if (html.getOrNull(i) == '/' && html.getOrNull(i + 1) == '>') return Tag(name, closing, true, attributes, i + 2)
            if (i == beforeWhitespace) return null
            val attrStart = i
            while (html.getOrNull(i)?.let { it.isLetterOrDigit() || it in "-_:" } == true) i++
            if (i == attrStart) return null
            val attr = html.substring(attrStart, i).lowercase()
            val attributeEnd = i
            while (html.getOrNull(i)?.isWhitespace() == true) i++
            var value = ""
            if (html.getOrNull(i) == '=') {
                i++
                while (html.getOrNull(i)?.isWhitespace() == true) i++
                val quote = html.getOrNull(i)
                if (quote == '\'' || quote == '"') {
                    val end = html.indexOf(quote, i + 1)
                    if (end < 0) return null
                    value = html.substring(i + 1, end)
                    i = end + 1
                } else {
                    val valueStart = i
                    while (html.getOrNull(i)?.let { !it.isWhitespace() && it != '>' } == true) i++
                    if (i == valueStart) return null
                    value = html.substring(valueStart, i)
                }
            }
            else i = attributeEnd
            if (attributes.put(attr, value) != null) return null
        }
        return null
    }

    private fun decodeEntities(text: String): String = buildString {
        var i = 0
        while (i < text.length) {
            if (text[i] == '&') {
                val end = ((i + 2)..minOf(i + 12, text.lastIndex)).firstOrNull { text[it] == ';' }
                if (end != null) {
                    val key = text.substring(i + 1, end)
                    val number = when {
                        key.startsWith("#x", true) -> key.substring(2).toIntOrNull(16)
                        key.startsWith('#') -> key.substring(1).toIntOrNull()
                        else -> null
                    }
                    val replacement = entities[key] ?: number?.takeIf { it in 1..0x10ffff && it !in 0xd800..0xdfff }?.let { String(Character.toChars(it)) }
                    if (replacement != null) { append(replacement); i = end + 1; continue }
                }
            }
            append(text[i++])
        }
    }
}
