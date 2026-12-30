// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The words for how two documents are connected. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RelationshipTest {
    @get:Rule val compose = createComposeRule()

    private fun words(vararg linkTypes: String): List<String?> {
        var said = emptyList<String?>()
        compose.setContent { said = linkTypes.map { relationship(it) } }
        compose.waitForIdle()
        return said
    }

    @Test fun a_known_kind_has_its_own_words() =
        assertEquals(listOf("Same picture", "Same thread", "Same item elsewhere"), words("same-picture", "part-of-thread", "same-resource"))

    @Test @Config(sdk = [34], qualifiers = "de") fun they_follow_the_app_language() =
        assertEquals(listOf("Gleiches Bild"), words("same-picture"))

    @Test fun a_kind_the_app_does_not_know_reads_as_its_name_with_spaces() =
        assertEquals(listOf("same place", "email thread"), words("same-place", "email_thread"))

    @Test fun a_plain_reference_says_nothing_more() = assertEquals(listOf(null, null, null), words("references", "url", ""))
}
