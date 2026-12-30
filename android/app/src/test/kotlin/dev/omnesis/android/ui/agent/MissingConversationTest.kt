// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.GatewayException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException

/** The page of a conversation that was deleted, here or on another device. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MissingConversationTest {
    @get:Rule val compose = createComposeRule()

    private val gone = AgentCoordinator.UiState(sessionId = "s-gone", hasClient = true, fatalError = GatewayException.NotFound())

    @Test
    fun only_a_conversation_the_gateway_does_not_have_is_missing() {
        assertTrue(gone.conversationMissing)
        assertFalse(gone.copy(sessionId = null).conversationMissing)
        assertFalse(gone.copy(fatalError = GatewayException.Network(IOException("offline"))).conversationMissing)
        assertFalse(gone.copy(fatalError = null).conversationMissing)
    }

    @Test
    fun it_says_so_and_leads_on_to_a_new_one() {
        var started = 0
        compose.setContent {
            OmnesisTheme {
                AgentContent(
                    state = gone, catalog = SourceCatalog(),
                    onOpenMenu = {}, onSend = { _, _ -> }, onStop = {}, onRetry = {}, onNewConversation = { started += 1 },
                    onFlushEphemeral = {}, onOpenDocument = {},
                )
            }
        }
        compose.onNodeWithText("This conversation is no longer in your library").assertExists()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNodeWithText("Start a new conversation").performClick()
        assertEquals(1, started)
    }
}
