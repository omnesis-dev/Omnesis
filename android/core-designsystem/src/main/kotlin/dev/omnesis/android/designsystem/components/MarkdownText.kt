// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.designsystem.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.theme.OmTheme

/**
 * A lightweight Markdown renderer for agent/assistant and document text: headings,
 * bold/italic, inline code + fenced code blocks, lists, blockquotes, rules, links and
 * GFM tables. Simple embedded HTML tables use bounded, inert text cells; unsupported
 * HTML stays literal. No HTML engine or resource loading is involved. Block parsing is
 * memoised on the source string so streaming re-composition stays cheap.
 *
 * The inline scanner ([parseInline]) and block splitter ([parseMarkdownBlocks]) are pure
 * and unit-tested; only the rendering is Compose.
 */
@Composable
fun MarkdownText(
    markdown: String,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    style: TextStyle = LocalTextStyle.current,
    /**
     * The face headings are set in. Headings size themselves off their level
     * rather than off [style], so a caller setting the body in a non-default
     * face passes the face here too and the block reads as one rather than
     * splitting into two typefaces at every heading.
     */
    headingFontFamily: FontFamily? = null,
    copyableCode: Boolean = false,
    plainValueFences: Boolean = false,
    /**
     * The source starts partway through a line of a larger text, so its first
     * line is running text even when it opens like a heading or a list.
     */
    inlineStart: Boolean = false,
    /**
     * The text is somebody else's and the reader must see what it really
     * carries: every link states its destination beside its label, only a web
     * link is tappable, and characters that reorder text are dropped, so that
     * neither a label nor a direction override can disguise a destination.
     */
    spellOutLinks: Boolean = false,
    /**
     * Shares the width between the columns of a small table instead of letting it scroll sideways, for a text whose
     * every column matters. Larger text sizes still scroll, so that no word is cut in two.
     */
    fitTables: Boolean = false,
) {
    val blocks = remember(markdown, inlineStart, spellOutLinks) {
        parseMarkdownBlocks(if (spellOutLinks) markdown.replace(BIDI_CONTROLS, "") else markdown, inlineStart)
    }
    val linkColor = MaterialTheme.colorScheme.primary
    fun inline(text: String) = parseInline(text, linkColor, spellOutLinks)
    Column(modifier) {
        blocks.forEachIndexed { i, block ->
            if (i > 0) Spacer(Modifier.padding(top = blockGap(block)))
            when (block) {
                is MdBlock.Heading -> MarkdownInlineText(
                    text = inline(block.text),
                    copyableCode = copyableCode,
                    style = headingStyle(block.level).let {
                        if (headingFontFamily == null) it else it.copy(fontFamily = headingFontFamily)
                    },
                    color = color,
                )

                is MdBlock.Paragraph -> MarkdownInlineText(
                    text = inline(block.text),
                    copyableCode = copyableCode,
                    style = style,
                    color = color,
                )

                is MdBlock.ListItem -> Row(Modifier.fillMaxWidth()) {
                    Spacer(Modifier.width((12 * block.indent).dp))
                    Text(block.marker, style = style, color = OmTheme.colors.textMuted, modifier = Modifier.alignByBaseline())
                    Spacer(Modifier.width(6.dp))
                    MarkdownInlineText(inline(block.text), copyableCode = copyableCode, style = style, color = color, modifier = Modifier.alignByBaseline())
                }

                is MdBlock.Code -> if (plainValueFences && block.isPlainValue) {
                    MarkdownInlineText(
                        text = copyValueText(block.code),
                        copyableCode = copyableCode && block.closed,
                        style = style,
                        color = color,
                    )
                } else Surface(
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(Modifier.padding(10.dp)) {
                        if (copyableCode && block.closed) {
                            CopyMarkdownButton(block.code, Modifier.align(Alignment.End), label = "code block")
                        }
                        Text(text = block.code.removeSuffix("\n"), style = style.copy(fontFamily = FontFamily.Monospace))
                    }
                }

                is MdBlock.Quote -> Row(Modifier.fillMaxWidth()) {
                    Surface(
                        color = OmTheme.colors.borderLight,
                        modifier = Modifier.width(3.dp).padding(end = 0.dp),
                    ) { Spacer(Modifier.width(3.dp)) }
                    Spacer(Modifier.width(8.dp))
                    MarkdownInlineText(
                        text = inline(block.text),
                        copyableCode = copyableCode,
                        style = style.copy(fontStyle = FontStyle.Italic),
                        color = OmTheme.colors.textSecondary,
                    )
                }

                is MdBlock.Table -> MarkdownTable(block, style, color, ::inline, copyableCode, fitTables)

                MdBlock.Rule -> HorizontalDivider(Modifier.padding(vertical = 2.dp))
            }
        }
    }
}

/**
 * A Markdown or inert HTML table rendered as a fixed-column grid in a horizontal scroll,
 * so a wide table clips to the viewport rather than widening the whole transcript (the iOS
 * SQL-card approach). The header row is emphasised; rows are separated by hairlines.
 */
@Composable
private fun MarkdownTable(table: MdBlock.Table, textStyle: TextStyle, color: Color, inline: (String) -> AnnotatedString, copyableCode: Boolean, fit: Boolean) {
    val cols = maxOf(table.headers.size, table.rows.maxOfOrNull { it.size } ?: 0).coerceAtLeast(1)
    val fits = fit && cols <= MAX_FITTED_COLUMNS && LocalDensity.current.fontScale <= MAX_FITTED_FONT_SCALE
    val baseStyle = if (fits) MaterialTheme.typography.bodySmall else textStyle
    val border = MaterialTheme.colorScheme.outlineVariant
    Column(
        Modifier
            .clip(RoundedCornerShape(8.dp))
            .border(1.dp, border, RoundedCornerShape(8.dp))
            .then(if (fits) Modifier.fillMaxWidth() else Modifier.horizontalScroll(rememberScrollState())),
    ) {
        if (table.headers.isNotEmpty()) TableRowView(table.headers, cols, baseStyle.copy(fontWeight = FontWeight.SemiBold), color, inline, MaterialTheme.colorScheme.surfaceVariant, copyableCode, table.literalCells, fits)
        table.rows.forEachIndexed { index, row ->
            if (index > 0 || table.headers.isNotEmpty()) HorizontalDivider(color = border)
            TableRowView(row, cols, baseStyle, color, inline, Color.Transparent, copyableCode, table.literalCells, fits)
        }
    }
}

@Composable
private fun TableRowView(cells: List<String>, cols: Int, style: TextStyle, color: Color, inline: (String) -> AnnotatedString, bg: Color, copyableCode: Boolean, literalCells: Boolean, fits: Boolean) {
    Row(Modifier.background(bg)) {
        for (c in 0 until cols) {
            MarkdownInlineText(
                text = markdownTableCell(cells.getOrElse(c) { "" }, literalCells, inline),
                copyableCode = copyableCode,
                style = style,
                color = color,
                modifier = (if (fits) Modifier.weight(if (c == 0) FITTED_FIRST_COLUMN else 1f) else Modifier.width(TableCellWidth)).padding(horizontal = if (fits) 6.dp else 8.dp, vertical = 6.dp),
            )
        }
    }
}

internal fun markdownTableCell(text: String, literal: Boolean, inline: (String) -> AnnotatedString = { parseInline(it) }): AnnotatedString =
    if (literal) AnnotatedString(text) else inline(text)

private val TableCellWidth: Dp = 124.dp
private const val MAX_FITTED_COLUMNS = 4

/** The first column names the row, so it takes more of the width than the others. */
private const val FITTED_FIRST_COLUMN = 1.4f
private const val MAX_FITTED_FONT_SCALE = 1.15f

@Composable
private fun headingStyle(level: Int): TextStyle = when (level) {
    1 -> MaterialTheme.typography.titleLarge
    2 -> MaterialTheme.typography.titleMedium
    else -> MaterialTheme.typography.titleSmall
}.copy(fontWeight = FontWeight.SemiBold)

private fun blockGap(block: MdBlock) = when (block) {
    // iOS renders a list as one block with VStack(spacing: 4) between items;
    // here each item is its own block, so the gap between consecutive items is 4.dp.
    is MdBlock.ListItem -> 4.dp
    // iOS MarkdownView stacks blocks with VStack(spacing: 10).
    else -> 10.dp
}

// --- pure parsing (unit-tested) ---

sealed interface MdBlock {
    data class Heading(val level: Int, val text: String) : MdBlock
    data class Paragraph(val text: String) : MdBlock
    data class ListItem(val ordered: Boolean, val marker: String, val text: String, val indent: Int) : MdBlock
    data class Code(val code: String, val closed: Boolean = true, val info: String = "") : MdBlock {
        val isPlainValue: Boolean
            get() = info.isBlank() || info.split(Regex("\\s+"))[0].lowercase() in setOf("text", "plain", "plaintext", "txt")
    }
    data class Quote(val text: String) : MdBlock
    data class Table(val headers: List<String>, val rows: List<List<String>>, val literalCells: Boolean = false) : MdBlock
    data object Rule : MdBlock
}

private val ORDERED = Regex("""^(\s*)(\d+)[.)]\s+(.*)$""")
private val BULLET = Regex("""^(\s*)[-*+]\s+(.*)$""")
private val HEADING = Regex("""^(#{1,6})\s+(.*)$""")
private val FENCE = Regex("""^ {0,3}(`{3,}|~{3,})(.*)$""")
private val HTML_TABLE_END = Regex("""</table\s*>\s*$""", RegexOption.IGNORE_CASE)
private val TABLE_SEP_CELL = Regex("""^:?-+:?$""")

/** A GFM table separator row: pipe-delimited cells of dashes (with optional `:` alignment). */
private fun isTableSeparator(line: String): Boolean {
    val t = line.trim()
    if (!t.contains("|") || !t.contains("-")) return false
    val cells = splitTableRow(line)
    return cells.isNotEmpty() && cells.all { TABLE_SEP_CELL.matches(it.replace(" ", "")) }
}

/** Split a GFM table row into trimmed cells, dropping the optional leading/trailing pipes. */
private fun splitTableRow(line: String): List<String> {
    var s = line.trim()
    if (s.startsWith("|")) s = s.substring(1)
    if (s.endsWith("|")) s = s.dropLast(1)
    return s.split("|").map { it.trim() }
}

/**
 * Split a Markdown source into block-level elements. Soft-wraps inside a paragraph are preserved.
 * With [inlineStart] the first line opens a paragraph whatever it starts with.
 */
fun parseMarkdownBlocks(md: String, inlineStart: Boolean = false): List<MdBlock> {
    val out = mutableListOf<MdBlock>()
    val lines = md.replace("\r\n", "\n").split("\n")
    val paragraph = StringBuilder()

    fun flushParagraph() {
        if (paragraph.isNotEmpty()) {
            out.add(MdBlock.Paragraph(paragraph.toString().trimEnd('\n')))
            paragraph.clear()
        }
    }

    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val trimmed = line.trim()

        if (i == 0 && inlineStart && trimmed.isNotEmpty()) {
            paragraph.append(trimmed)
            i++
            continue
        }

        // Only a matching fence of at least the opening length closes the block.
        val fence = FENCE.matchEntire(line)
        if (fence != null && !(fence.groupValues[1][0] == '`' && fence.groupValues[2].contains('`'))) {
            flushParagraph()
            val marker = fence.groupValues[1]
            val body = StringBuilder()
            val indent = line.takeWhile { it == ' ' }.length
            i++
            var closed = false
            while (i < lines.size) {
                val closing = FENCE.matchEntire(lines[i])
                if (closing != null && closing.groupValues[1][0] == marker[0] &&
                    closing.groupValues[1].length >= marker.length && closing.groupValues[2].isBlank()) {
                    closed = true
                    i++
                    break
                }
                val content = lines[i].drop(minOf(indent, lines[i].takeWhile { it == ' ' }.length))
                body.append(content)
                if (i < lines.lastIndex) body.append('\n')
                i++
            }
            out.add(MdBlock.Code(body.toString(), closed, fence.groupValues[2].trim()))
            continue
        }

        if (MarkdownHtmlTable.starts(line)) {
            flushParagraph()
            // Consume the candidate once, including unsupported tables, without rescanning its rows.
            val html = StringBuilder()
            while (i < lines.size && html.length + lines[i].length + 1 <= MarkdownHtmlTable.maxChars) {
                if (html.isNotEmpty()) html.append('\n')
                html.append(lines[i++])
                if (HTML_TABLE_END.containsMatchIn(lines[i - 1])) break
            }
            if (html.isEmpty()) html.append(lines[i++])
            out.add(MarkdownHtmlTable.parse(html.toString()) ?: MdBlock.Paragraph(html.toString()))
            continue
        }

        if (trimmed.isEmpty()) {
            flushParagraph()
            i++
            continue
        }

        if (trimmed == "---" || trimmed == "***" || trimmed == "___") {
            flushParagraph()
            out.add(MdBlock.Rule)
            i++
            continue
        }

        val heading = HEADING.matchEntire(line)
        if (heading != null) {
            flushParagraph()
            out.add(MdBlock.Heading(heading.groupValues[1].length, heading.groupValues[2].trim()))
            i++
            continue
        }

        val bullet = BULLET.matchEntire(line)
        if (bullet != null) {
            flushParagraph()
            val indent = bullet.groupValues[1].length / 2
            out.add(MdBlock.ListItem(ordered = false, marker = "•", text = bullet.groupValues[2].trim(), indent = indent))
            i++
            continue
        }

        val ordered = ORDERED.matchEntire(line)
        if (ordered != null) {
            flushParagraph()
            val indent = ordered.groupValues[1].length / 2
            out.add(MdBlock.ListItem(ordered = true, marker = "${ordered.groupValues[2]}.", text = ordered.groupValues[3].trim(), indent = indent))
            i++
            continue
        }

        if (trimmed.startsWith(">")) {
            flushParagraph()
            out.add(MdBlock.Quote(trimmed.removePrefix(">").trim()))
            i++
            continue
        }

        // GFM table: a pipe-bearing header row immediately followed by a `---|---`
        // separator row. Subsequent pipe rows are the body until a blank/non-pipe line.
        if (trimmed.contains("|") && i + 1 < lines.size && isTableSeparator(lines[i + 1])) {
            flushParagraph()
            val headers = splitTableRow(line)
            i += 2 // consume header + separator
            val rows = mutableListOf<List<String>>()
            while (i < lines.size && lines[i].trim().isNotEmpty() && lines[i].contains("|")) {
                rows.add(splitTableRow(lines[i]))
                i++
            }
            out.add(MdBlock.Table(headers, rows))
            continue
        }

        if (paragraph.isNotEmpty()) paragraph.append('\n')
        paragraph.append(trimmed)
        i++
    }
    flushParagraph()
    return out
}

private fun backtickRun(text: String, start: Int): Int {
    var end = start
    while (end < text.length && text[end] == '`') end++
    return end - start
}

/** The embeddings, overrides and isolates that change the order text is drawn in. */
private val BIDI_CONTROLS = Regex("[\\u202A-\\u202E\\u2066-\\u2069]")
private val WEB_LINK = Regex("""^https?://.+""", RegexOption.IGNORE_CASE)
private val INLINE_LINK = Regex("""\[([^\]]+)]\(([^)\s]+)\)""")

/**
 * Render inline Markdown spans (bold, italic, inline code, links) into an [AnnotatedString].
 * A single left-to-right pass; unmatched markers are emitted literally so partial streamed
 * tokens never throw. With [spellOutLinks] a link is followed by its destination unless its label
 * already is that destination, and one that is not a web link is only text.
 */
fun parseInline(text: String, linkColor: Color = Color.Unspecified, spellOutLinks: Boolean = false): AnnotatedString = buildAnnotatedString {
    var i = 0
    val n = text.length
    while (i < n) {
        val c = text[i]
        when {
            c == '\\' && i + 1 < n && text[i + 1] in "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~" -> {
                append(text[i + 1]); i += 2
            }

            c == '`' -> {
                val length = backtickRun(text, i)
                var end = i + length
                var match = -1
                while (end < n) {
                    if (text[end] != '`') { end++; continue }
                    val run = backtickRun(text, end)
                    if (run == length) { match = end; break }
                    end += run
                }
                if (match >= 0) {
                    var value = text.substring(i + length, match).replace("\r\n", " ").replace('\n', ' ').replace('\r', ' ')
                    if (value.startsWith(" ") && value.endsWith(" ") && value.any { it != ' ' }) {
                        value = value.substring(1, value.length - 1)
                    }
                    pushStringAnnotation(CopyCodeAnnotation, value)
                    withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(value) }
                    pop()
                    i = match + length
                } else {
                    append(text.substring(i, i + length)); i += length
                }
            }

            c == '*' && i + 1 < n && text[i + 1] == '*' -> {
                val end = text.indexOf("**", i + 2)
                if (end > i) {
                    withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(parseInline(text.substring(i + 2, end), linkColor, spellOutLinks)) }
                    i = end + 2
                } else {
                    append(c); i++
                }
            }

            (c == '*' || c == '_') -> {
                val end = text.indexOf(c, i + 1)
                if (end > i && end != i + 1) {
                    withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(parseInline(text.substring(i + 1, end), linkColor, spellOutLinks)) }
                    i = end + 1
                } else {
                    append(c); i++
                }
            }

            c == '[' -> {
                val m = INLINE_LINK.matchAt(text, i)
                if (m != null) {
                    val label = m.groupValues[1]
                    val url = m.groupValues[2]
                    val labelText = parseInline(label, linkColor, spellOutLinks)
                    if (!spellOutLinks || WEB_LINK.matches(url)) {
                        withLink(LinkAnnotation.Url(url)) {
                            withStyle(SpanStyle(color = linkColor, fontWeight = FontWeight.Medium)) { append(labelText) }
                        }
                    } else {
                        append(labelText)
                    }
                    if (spellOutLinks && labelText.text != url) append(" ($url)")
                    i = m.range.last + 1
                } else {
                    append(c); i++
                }
            }

            else -> {
                append(c); i++
            }
        }
    }
}

internal const val CopyCodeAnnotation = "markdown-copy-code"
