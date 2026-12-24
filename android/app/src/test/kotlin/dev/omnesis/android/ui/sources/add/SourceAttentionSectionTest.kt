// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Each notice above the sources shows its title until it is opened. */
@RunWith(RobolectricTestRunner::class)
class SourceAttentionSectionTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun `a notice opens and closes by its title, on its own`() {
        val mail = SignInAgainGroup("example-mail", "maya@example.com", "studio", listOf("mail:maya"), "mail")
        val bank = SignInAgainGroup("example-bank", "savings", "studio", listOf("bank:savings"), "bank")
        val signedIn = mutableListOf<SignInAgainGroup>()
        compose.setContent {
            OmnesisTheme {
                SourceAttentionSection(
                    SourceAttention(lapsed = listOf(mail, bank)),
                    AttentionNames(mapOf("mail:maya" to "Example Mail", "bank:savings" to "Example Bank"), mapOf("studio" to "Studio")),
                    emptyMap(),
                ) { signedIn += it }
            }
        }
        val title = compose.onNodeWithText("Example Mail", substring = true)
        title.assertIsDisplayed()
        compose.onNodeWithText("Sign in again").assertDoesNotExist()
        compose.onNodeWithText("maya@example.com", substring = true).assertDoesNotExist()

        title.performClick()
        compose.onNodeWithText("maya@example.com", substring = true).assertIsDisplayed()
        compose.onNodeWithText("savings", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Sign in again").performClick()
        compose.runOnIdle { assertEquals(listOf(mail), signedIn) }

        title.performClick()
        compose.onNodeWithText("Sign in again").assertDoesNotExist()
    }
}
