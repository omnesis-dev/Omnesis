// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.DeviceRecord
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
        val title = compose.onNodeWithText("Sign in to Example Mail again")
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

    @Test
    fun `a device to pair again leads to pairing that device`() {
        val laptop = DeviceRecord("laptop", "Travel laptop", "collector", revokedAt = 1, needsPairing = true)
        val asked = mutableListOf<DeviceRecord>()
        compose.setContent {
            OmnesisTheme {
                SourceAttentionSection(
                    SourceAttention(reconnects = listOf(ReconnectGroup(laptop, listOf("mail:maya")))),
                    AttentionNames(mapOf("mail:maya" to "Example Mail"), mapOf("laptop" to "Travel laptop")),
                    emptyMap(),
                    onReconnect = { asked += it },
                ) {}
            }
        }
        compose.onNodeWithText("Reconnect Travel laptop").performClick()
        compose.onNodeWithText("Omnesis can’t collect Example Mail there until you do.").assertIsDisplayed()
        compose.onNodeWithText("Reconnect").performClick()
        compose.runOnIdle { assertEquals(listOf(laptop), asked) }
    }
}
