// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.ui.privacy.PrivacyPolicyDiff.Kind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Runs on Android's own classes: the words come from its text rules. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PrivacyPolicyDiffTest {
    @Test fun keepsLineNumbersWhileMarkingAddedAndRemovedLines() {
        val rows = PrivacyPolicyDiff.lines("first\nold\nlast", "first\nnew\nlast")
        assertEquals(listOf(Kind.SAME, Kind.REMOVE, Kind.ADD, Kind.SAME), rows.map { it.kind })
        assertEquals(listOf(1, 2, null, 3), rows.map { it.oldLine })
        assertEquals(listOf(1, null, 2, 3), rows.map { it.newLine })
        assertNotNull(rows[1].spans)
        assertNull(rows[0].spans)
    }

    @Test fun twoDifferentWordsNeverShareAMarkedLetter() {
        val spans = PrivacyPolicyDiff.words("Approval required: health, home.", "Allowed when asked: wealth, home.")
        assertEquals(listOf(" ", ": ", ", home."), spans.filter { it.kind == Kind.SAME }.map { it.value })
        assertEquals(setOf("Approval", "required", "health"), spans.filter { it.kind == Kind.REMOVE }.map { it.value }.toSet())
        assertEquals(
            "a word with an apostrophe is one word",
            listOf(" share it"),
            PrivacyPolicyDiff.words("don’t share it", "do share it").filter { it.kind == Kind.SAME }.map { it.value },
        )
    }

    @Test fun rowsShowOnlyTheirOwnSideOfAReplacement() {
        val (removed, added) = PrivacyPolicyDiff.lines("share the city", "share the country")
        assertEquals("share the city", removed.visibleSpans!!.joinToString("") { it.value })
        assertEquals("share the country", added.visibleSpans!!.joinToString("") { it.value })
        assertTrue(removed.visibleSpans!!.none { it.kind == Kind.ADD })
    }

    @Test fun collapsesLongUnchangedRunsButKeepsContext() {
        val common = (1..20).map { "line $it" }
        val rows = PrivacyPolicyDiff.compact(
            (common + "old" + common).joinToString("\n"),
            (common + "new" + common).joinToString("\n"),
        )
        assertEquals(listOf(16, 16), rows.filterIsInstance<PrivacyPolicyDiff.Row.Omitted>().map { it.count })
        assertEquals(
            listOf("line 1", "line 2", "line 19", "line 20", "old", "new", "line 1", "line 2", "line 19", "line 20"),
            rows.filterIsInstance<PrivacyPolicyDiff.Row.Changed>().map { it.line.text },
        )
    }

    @Test fun pagesALargeDiffWithoutHidingChangedRows() {
        val before = (0 until 16_000).joinToString("\n") { "before $it" }.take(64_000)
        val after = (0 until 16_000).joinToString("\n") { "after $it" }.take(64_000)
        val first = PrivacyPolicyDiff.page(before, after)
        assertTrue(first.totalPages > 1)
        assertEquals(
            PrivacyPolicyDiff.compact(before, after),
            (0 until first.totalPages).flatMap { PrivacyPolicyDiff.page(before, after, it).rows },
        )
        assertEquals("a page past the end is clamped", first.totalPages - 1, PrivacyPolicyDiff.page(before, after, 999).page)
    }

    @Test fun preservesEmojiInTheBoundedFallback() {
        val before = "🙂".repeat(250) + "old" + "🚀".repeat(250)
        val after = "🙂".repeat(250) + "new" + "🚀".repeat(250)
        val spans = PrivacyPolicyDiff.words(before, after)
        assertEquals(before, spans.filter { it.kind != Kind.ADD }.joinToString("") { it.value })
        assertEquals(after, spans.filter { it.kind != Kind.REMOVE }.joinToString("") { it.value })
    }

    @Test fun identicalTextsHaveNoChanges() {
        val page = PrivacyPolicyDiff.page("one\ntwo", "one\ntwo")
        assertEquals(0 to 0, page.added to page.removed)
    }
}
