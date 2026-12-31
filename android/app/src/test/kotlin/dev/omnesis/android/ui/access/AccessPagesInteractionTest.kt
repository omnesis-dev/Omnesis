// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.AccessHostIdentity
import dev.omnesis.android.transport.dto.AccessLevelSummary
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** What the owner taps on the pages of a connection, its agent host and the connect guide, and what each tap asks for. */
@RunWith(RobolectricTestRunner::class)
class AccessPagesInteractionTest {
    @get:Rule val compose = createComposeRule()
    private val fixtures = AgentAccessFixtures
    private val asked = mutableListOf<String>()

    private val actions = object : AccessConnectionActions {
        override fun remove(alsoDelete: AccessLevelSummary?) { asked += "remove, level ${alsoDelete?.name}" }
        override fun setAgent(person: String, agent: String, levelId: String?) { asked += "$agent for $person gets $levelId" }
    }

    private fun show(state: AccessConnectionState) = compose.setContent {
        OmnesisTheme { AccessConnectionScreen(state, actions, onClose = {}, now = fixtures.NOW, onOpenPolicy = { id, name -> asked += "policy $id $name" }) }
    }

    private fun connection(id: String, hosts: AccessHostIdentity = fixtures.hosts()) =
        AccessConnectionState(id, fixtures.overview, hosts, ownerActions = true, watches = true)

    private fun assertAsked(vararg expected: String) = compose.runOnIdle { assertEquals(expected.toList(), asked) }

    @Test fun removingAConnectionKeepsItsLevelUnlessTheOwnerSaysOtherwise() {
        show(connection("riverside", AccessHostIdentity()))
        compose.onNodeWithText("Remove connection…").performScrollTo().performClick()
        compose.onNode(isToggleable() and hasText("Notes capture", substring = true)).assertIsOff()
        assertAsked()
        compose.onNodeWithText("Remove connection").performClick()
        assertAsked("remove, level null")
    }

    @Test fun aReviewedConnectionOpensItsPolicy() {
        show(connection("aurora"))
        compose.onNodeWithText("Privacy policy").performScrollTo().performClick()
        assertAsked("policy policy-everyday Everyday privacy")
    }

    @Test fun aConnectionNothingReviewsHasNoPolicy() {
        show(connection("riverside"))
        compose.onNodeWithText("Privacy policy").assertDoesNotExist()
    }

    @Test fun theLevelNothingElseUsesCanGoToo() {
        show(connection("riverside", AccessHostIdentity()))
        compose.onNodeWithText("Remove connection…").performScrollTo().performClick()
        compose.onNode(isToggleable() and hasText("Notes capture", substring = true)).performClick()
        compose.onNodeWithText("Remove connection").performClick()
        assertAsked("remove, level Notes capture")
    }

    @Test fun anAgentsAccessIsSavedOnlyOnceItChanged() {
        val host = fixtures.hosts().bindings[0]
        val agent = host.agents[0]
        val change = AccessHostChange.Agent(host.people.first { it.person == agent.person }, agent)
        show(connection("aurora").copy(page = AccessConnectionState.Page.CHANGE, change = change))
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithText("No access").performScrollTo().performClick()
        compose.onNodeWithText("Save").performClick()
        assertAsked("instance:researcher-1 for maya@example.com gets null")
    }

    @Test fun aGuideWithoutAnAddressLeadsToConnectivity() {
        val overview = fixtures.overview.copy(oauth = null)
        compose.setContent {
            OmnesisTheme {
                AgentConnectScreen(
                    AgentConnectState().read(overview), object : AgentConnectActions {}, onClose = {},
                    onReview = { asked += "review $it" }, onConnectivity = { asked += "connectivity" },
                )
            }
        }
        compose.onNodeWithText("Connectivity").performScrollTo().performClick()
        compose.onNodeWithText("Enter code").performScrollTo().performClick()
        assertAsked("connectivity", "review null")
    }
}
