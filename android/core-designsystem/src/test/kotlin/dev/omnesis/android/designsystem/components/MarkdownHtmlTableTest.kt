// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.designsystem.components

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownHtmlTableTest {
    @Test fun rows_and_empty_cells_keep_their_columns_without_inventing_a_header() {
        val table = parseMarkdownBlocks("<table><tr><td>Blue pencils</td><td></td><td>12</td></tr><tr><td>Red pencils</td><td>4</td><td></td></tr></table>").single() as MdBlock.Table
        assertTrue(table.headers.isEmpty())
        assertEquals(listOf(listOf("Blue pencils", "", "12"), listOf("Red pencils", "4", "")), table.rows)
        assertTrue(table.literalCells)
    }

    @Test fun structural_groups_headers_case_and_colspan_are_inert() {
        val table = MarkdownHtmlTable.parse("<TABLE class='example'><thead><tr><th colspan=2>Stationery</th><th>Units</th></tr></thead><tbody><tr><td>Ink</td><td>Violet</td><td>3</td></tr></tbody></TABLE>")!!
        assertEquals(listOf("Stationery", "", "Units"), table.headers)
        assertEquals(listOf(listOf("Ink", "Violet", "3")), table.rows)
    }

    @Test fun ordinary_markdown_before_and_after_a_multiline_table_is_preserved() {
        val blocks = parseMarkdownBlocks("# List\n\n<table>\n<tr><td>Paper</td><td>9</td></tr>\n</table >  \n\n- Next")
        assertEquals(3, blocks.size)
        assertEquals(MdBlock.Heading(1, "List"), blocks[0])
        assertTrue(blocks[1] is MdBlock.Table)
        assertEquals(MdBlock.ListItem(false, "•", "Next", 0), blocks[2])
    }

    @Test fun cells_decode_entities_but_keep_unknown_entities_and_markdown_literal() {
        val table = MarkdownHtmlTable.parse("<table><tr><td>&amp; &lt; &gt; &quot; &apos; &nbsp; &#65; &#x1F680; &unknown; &#xD800; &#0;</td><td>**literal** [label](https://example.org) `value`</td></tr></table>")!!
        assertEquals("& < > \" ' \u00a0 A 🚀 &unknown; &#xD800; &#0;", table.rows[0][0])
        assertEquals("**literal** [label](https://example.org) `value`", table.rows[0][1])
        assertTrue(table.literalCells)
        val rendered = markdownTableCell(table.rows[0][1], table.literalCells)
        assertEquals(table.rows[0][1], rendered.text)
        assertTrue(rendered.getLinkAnnotations(0, rendered.length).isEmpty())
        assertTrue(rendered.spanStyles.isEmpty())
        val gfm = markdownTableCell("[label](https://example.org)", false)
        assertEquals(1, gfm.getLinkAnnotations(0, gfm.length).size)
    }

    @Test fun inline_text_tags_and_breaks_do_not_create_links_or_load_resources() {
        val table = MarkdownHtmlTable.parse("<table style='background:url(https://example.org/a)'><tr><td onclick='ignored()'><a href='javascript:ignored()'>Label</a><br/><strong>Next</strong></td><td><span title='a > b'>Value</span></td></tr></table>")!!
        assertEquals(listOf(listOf("Label\nNext", "Value")), table.rows)
        assertTrue(table.literalCells)
    }

    @Test fun paragraph_boundaries_and_explicit_breaks_preserve_reading_order() {
        val table = MarkdownHtmlTable.parse("<table><tr><td><p>Alpha</p>Beta<div>Gamma</div>Delta<p>Epsilon</p><p>Zeta</p></td><td>One<br><br>Two</td></tr></table>")!!
        assertEquals(listOf(listOf("Alpha\nBeta\nGamma\nDelta\nEpsilon\nZeta", "One\n\nTwo")), table.rows)
    }

    @Test fun unsupported_or_malformed_tables_remain_literal_with_no_partial_rows() {
        for (html in listOf(
            "<table><tr><td>One</tr></table>",
            "<table><tr><td colspan='0'>One</td></tr></table>",
            "<table><tr><td colspan='many'>One</td></tr></table>",
            "<table><tr><td colspan='2' colspan='3'>One</td></tr></table>",
            "<table><tr><td rowspan='2'>One</td></tr></table>",
            "<table><tr><td><table><tr><td>Nested</td></tr></table></td></tr></table>",
            "<table><tr><td><script>ignored()</script>Text</td></tr></table>",
            "<table><tr><td><img src='https://example.org/image'>Text</td></tr></table>",
            "<table><tr><td title='unclosed>Text</td></tr></table>",
            "<table><tr><td>Text</td></tr></table> trailing",
        )) {
            assertNull(html, MarkdownHtmlTable.parse(html))
            assertEquals(listOf(MdBlock.Paragraph(html)), parseMarkdownBlocks(html))
        }
    }

    @Test fun fenced_and_inline_code_and_gfm_tables_keep_their_existing_semantics() {
        val html = "<table><tr><td>Sample</td></tr></table>"
        assertEquals(MdBlock.Code("$html\n", true, "html"), parseMarkdownBlocks("```html\n$html\n```").single())
        assertEquals(MdBlock.Paragraph("`$html`"), parseMarkdownBlocks("`$html`").single())
        assertEquals(MdBlock.Table(listOf("Item", "Count"), listOf(listOf("Pins", "2"))), parseMarkdownBlocks("| Item | Count |\n| --- | --- |\n| Pins | 2 |").single())
    }

    @Test fun all_size_and_span_limits_fail_without_truncating_or_shifting_values() {
        for (html in listOf(
            "<table><tr><td>${"&".repeat(MarkdownHtmlTable.maxChars)}</td></tr></table>",
            "<table>${"<tr><td>x</td></tr>".repeat(201)}</table>",
            "<table><tr>${"<td>x</td>".repeat(17)}</tr></table>",
            "<table><tr><td colspan=17>x</td></tr></table>",
            "<table>${("<tr>" + "<td>x</td>".repeat(16) + "</tr>").repeat(129)}</table>",
        )) assertNull(MarkdownHtmlTable.parse(html))
        val boundary = "<table>" + ("<tr>" + "<td>x</td>".repeat(16) + "</tr>").repeat(128) + "</table>"
        assertEquals(128, MarkdownHtmlTable.parse(boundary)!!.rows.size)
        assertEquals(16, MarkdownHtmlTable.parse(boundary)!!.rows.first().size)
        val oversized = "<table><tr><td>${"a".repeat(MarkdownHtmlTable.maxChars)}</td></tr></table>"
        assertEquals(listOf(MdBlock.Paragraph(oversized)), parseMarkdownBlocks(oversized))
    }
}
