// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import org.junit.Assert.assertEquals
import org.junit.Test

class PolicyTextUnderTitleTest {
    @Test
    fun aHeadingThatRepeatsThePageTitleIsLeftOut() {
        assertEquals("Share summaries.", policyTextUnderTitle("# Everyday policy\n\nShare summaries.", "Everyday Policy"))
        assertEquals("", policyTextUnderTitle("# Everyday policy", "Everyday policy"))
    }

    @Test
    fun anyOtherOpeningStays() {
        for (text in listOf("# Travel rules\n\nAsk first.", "## Everyday policy\nAsk first.", "Everyday policy\nAsk first.", "")) {
            assertEquals(text, policyTextUnderTitle(text, "Everyday policy"))
        }
    }
}
