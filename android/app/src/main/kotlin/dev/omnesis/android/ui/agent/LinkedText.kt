// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink

/** A web address found in plain text: where it is written and what it opens. */
internal data class TextLink(val range: IntRange, val url: String)

private val webAddress = Regex("""\b(?:https?://|www\.(?=[\p{L}\p{N}]))[^\s<>"“”]+""", RegexOption.IGNORE_CASE)

/**
 * The web addresses written in [text], starting with `http://`, `https://` or `www.`. One that
 * carries a user name can pass for another site, so it stays text.
 */
internal fun findTextLinks(text: String): List<TextLink> =
    webAddress.findAll(text).mapNotNull { match ->
        val shown = withoutTrailingPunctuation(match.value)
        val url = if (shown.startsWith("www.", ignoreCase = true)) "https://$shown" else shown
        val authority = url.substringAfter("://").takeWhile { it !in "/?#" }
        if (authority.isEmpty() || '@' in authority) return@mapNotNull null
        TextLink(match.range.first until match.range.first + shown.length, url)
    }.toList()

/** A sentence's own punctuation is not part of the address it ends with. */
private fun withoutTrailingPunctuation(address: String): String {
    var link = address
    while (link.isNotEmpty()) {
        val closesNothing = link.last() == ')' && link.count { it == ')' } > link.count { it == '(' }
        if (!closesNothing && link.last() !in ".,;:!?'\"*_~") break
        link = link.dropLast(1)
    }
    return link
}

/** [text] with its web addresses as tinted, underlined, tappable links. */
internal fun linkedText(text: String, accent: Color): AnnotatedString =
    buildAnnotatedString {
        val style = TextLinkStyles(SpanStyle(color = accent, textDecoration = TextDecoration.Underline))
        var end = 0
        for (link in findTextLinks(text)) {
            append(text.substring(end, link.range.first))
            withLink(LinkAnnotation.Url(link.url, style)) { append(text.substring(link.range)) }
            end = link.range.last + 1
        }
        append(text.substring(end))
    }
