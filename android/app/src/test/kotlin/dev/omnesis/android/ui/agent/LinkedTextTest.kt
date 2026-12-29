// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.LinkAnnotation
import org.junit.Assert.assertEquals
import org.junit.Test

class LinkedTextTest {
    @Test fun findsTheWebAddressesInPlainText() {
        val cases = listOf(
            "https://example.com/a?s=12" to listOf("https://example.com/a?s=12" to "https://example.com/a?s=12"),
            "See https://example.com/a. Then (www.example.org/b_(c))." to listOf(
                "https://example.com/a" to "https://example.com/a",
                "www.example.org/b_(c)" to "https://www.example.org/b_(c)",
            ),
            "notes.md, maya@example.com, javascript:alert(1), www., https://" to emptyList(),
            "https://example.com@example.org/login" to emptyList(),
            "" to emptyList(),
        )
        for ((text, links) in cases) {
            assertEquals(text, links, findTextLinks(text).map { text.substring(it.range) to it.url })
        }
    }

    @Test fun keepsEveryWordAndLinksOnlyTheAddress() {
        val text = "Watch https://example.com/video. Then rest."
        val linked = linkedText(text, Color.Blue)
        assertEquals(text, linked.text)
        val link = linked.getLinkAnnotations(0, linked.length).single()
        assertEquals("https://example.com/video", (link.item as LinkAnnotation.Url).url)
        assertEquals("https://example.com/video", linked.text.substring(link.start, link.end))
    }
}
