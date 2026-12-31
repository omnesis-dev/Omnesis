// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dev.omnesis.android.ui.access.ACCESS_PENDING_BANNER_TITLE
import java.time.Instant
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The menu row that counts what waits for the owner, and where it leads. */
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class HomeScaffoldApprovalsTest {
    @get:Rule(order = 0)
    val hilt = HiltAndroidRule(this)

    @get:Rule(order = 1)
    val hostActivity = HomeScaffoldHostActivityRule()

    @get:Rule(order = 2)
    val compose = createAndroidComposeRule<HomeScaffoldHostActivity>()

    private lateinit var harness: HomeScaffoldHarness

    @Before
    fun setUp() {
        harness = HomeScaffoldHarness(compose)
    }

    @After
    fun tearDown() = harness.close()

    @Test
    fun nothingWaitingLeavesNoRow() {
        harness.pair()
        harness.composeShell()
        harness.waitUntil { harness.gateway.accessOverviewReads() >= 1 }
        openMenu()
        compose.onAllNodesWithTag("menu.approvals").assertCountEquals(0)
    }

    @Test
    fun oneKindAloneOpensWhereItIsDecided() {
        harness.pair()
        harness.gateway.pendingAccessRequestsJson = TWO_REQUESTS
        harness.composeShell()
        harness.waitUntil { bannerShown() }
        openMenu()
        compose.onNodeWithTag("menu.approvals").assertTextContains("2")

        compose.onNodeWithTag("menu.approvals").performClick()
        harness.waitUntil { harness.currentRoute == ACCESS_AUTHORIZATION_ROUTE_PATTERN }
        assertEquals("request-newer", harness.nav.currentBackStackEntry?.arguments?.getString("request"))
    }

    @Test
    fun aDismissedBannerLeavesTheRequestInTheMenu() {
        harness.pair()
        harness.gateway.pendingAccessRequestsJson = TWO_REQUESTS
        harness.composeShell()
        harness.waitUntil { bannerShown() }
        compose.runOnIdle { harness.viewModel.dismissAccessPending() }
        harness.waitUntil { !bannerShown() }
        openMenu()
        compose.onNodeWithTag("menu.approvals").assertTextContains("2")
    }

    @Test
    fun severalKindsOpenThePageThatListsThemWithoutTheirBanners() {
        harness.gateway.statusJson = """{"documents":{"total":0,"bySource":{}},"experimental":false,"tailscaleEmbed":true}"""
        harness.gateway.extraRoutes = { request ->
            if (request.path.orEmpty() == JOIN_REQUESTS) joinRequest() else null
        }
        harness.pair()
        harness.gateway.pendingAccessRequestsJson = TWO_REQUESTS
        harness.composeShell()
        harness.waitUntil { harness.viewModel.pairingPending.value.waitingCount == 1 && bannerShown() }
        openMenu()
        compose.onNodeWithTag("menu.approvals").assertTextContains("3")

        compose.onNodeWithTag("menu.approvals").performClick()
        harness.waitUntil { harness.currentRoute == APPROVALS_ROUTE }
        compose.onAllNodesWithText(ACCESS_PENDING_BANNER_TITLE).assertCountEquals(0)
        compose.onAllNodesWithTag("home.pairingRequestBanner").assertCountEquals(0)
        compose.onNodeWithTag("approvals.access").assertTextContains("2")
        compose.onNodeWithTag("approvals.devices").assertTextContains("1")
        compose.onAllNodesWithTag("approvals.answers").assertCountEquals(0)

        compose.onNodeWithTag("approvals.devices").performClick()
        harness.waitUntil { harness.currentRoute == DEVICES_ROUTE }
    }

    @Test
    fun aListThatCannotBeReadIsSaidUntilItCanBeReadAgain() {
        harness.gateway.statusJson = """{"documents":{"total":0,"bySource":{}},"experimental":false,"tailscaleEmbed":true}"""
        harness.gateway.extraRoutes = { request ->
            if (request.path.orEmpty() == JOIN_REQUESTS) joinRequest() else null
        }
        harness.pair()
        harness.gateway.pendingAccessRequestsJson = TWO_REQUESTS
        harness.composeShell()
        harness.waitUntil { harness.viewModel.pairingPending.value.waitingCount == 1 && bannerShown() }
        openMenu()
        compose.onNodeWithTag("menu.approvals").performClick()
        harness.waitUntil { harness.currentRoute == APPROVALS_ROUTE }
        // This gateway has no route for some of the kinds, which means that none of them waits.
        compose.onAllNodesWithTag("approvals.unread").assertCountEquals(0)

        harness.gateway.accessOverviewFails = true
        compose.runOnIdle { harness.viewModel.refreshAccessPending() }
        harness.waitUntil { unreadShown() }
        compose.onNodeWithTag("approvals.devices").assertTextContains("1")

        harness.gateway.accessOverviewFails = false
        compose.runOnIdle { harness.viewModel.refreshAccessPending() }
        harness.waitUntil { !unreadShown() }
        compose.onNodeWithTag("approvals.access").assertTextContains("2")
    }

    private fun unreadShown(): Boolean =
        compose.onAllNodesWithTag("approvals.unread").fetchSemanticsNodes().isNotEmpty()

    private fun openMenu() {
        compose.onNodeWithContentDescription("Menu").performClick()
        harness.waitUntil { compose.onAllNodesWithTag("menu.audit").fetchSemanticsNodes().isNotEmpty() }
    }

    private fun joinRequest(): MockResponse {
        val now = Instant.now()
        return MockResponse().setHeader("Content-Type", "application/json").setBody(
            """{"requests":[{"id":"join-1","name":"Maya's studio Mac","kind":"collector","machine":"studio-mac","os":"macOS",""" +
                """"login":"maya@example.com","requestedAt":"${now.minusSeconds(60)}","expiresAt":"${now.plusSeconds(600)}"}]}""",
        )
    }

    private fun bannerShown(): Boolean =
        compose.onAllNodesWithText(ACCESS_PENDING_BANNER_TITLE).fetchSemanticsNodes().isNotEmpty()

    private companion object {
        const val JOIN_REQUESTS = "/admin/tailscale/join-requests"
        const val TWO_REQUESTS =
            """[{"id":"request-newer","clientName":"Aurora Planner","userCode":"ABCD-EFGH","createdAt":1782000200000,"expiresAt":2000000000000},""" +
                """{"id":"request-older","clientName":"Northstar Assistant","userCode":"JKLM-NPQR","createdAt":1782000100000,"expiresAt":2000000000000}]"""
    }
}
