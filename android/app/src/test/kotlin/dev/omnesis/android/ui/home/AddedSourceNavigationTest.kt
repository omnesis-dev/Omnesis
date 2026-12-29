// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Where picking a source in the catalogue leads, on the real graph, and the way on to another account. */
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class AddedSourceNavigationTest {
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
        harness.gateway.extraRoutes = { request ->
            when (request.path?.substringBefore('?')) {
                "/admin/source-descriptors" -> """{"items":[${type("journal", "Example Journal")},${type("mail", "Example Mail")},${type("tasks", "Example Tasks")}]}"""
                "/admin/sources" -> """{"items":[${source("journal:diary")},${source("mail:maya@example.com")},${source("mail:team@example.org", enabled = false)}]}"""
                "/admin/devices" -> """{"items":[{"id":"studio","name":"Studio desktop","kind":"collector","online":true},
                    {"id":"laptop","name":"Travel laptop","kind":"collector","online":true}]}"""
                else -> null
            }?.let { MockResponse().setHeader("Content-Type", "application/json").setBody(it) }
        }
        harness.pair()
        harness.composeShell()
        compose.runOnIdle { harness.nav.navigate("sources/add") }
    }

    @After
    fun tearDown() = harness.close()

    /** A type two computers can read, so that its setup opens on the choice between them. */
    private fun type(id: String, name: String) = """{"id":"$id","name":"$name","description":"","authType":"local",
        "provider":{"id":"$id","name":"$name"},"devices":[{"id":"studio","name":"Studio desktop"},{"id":"laptop","name":"Travel laptop"}]}"""

    private fun source(id: String, enabled: Boolean = true) = """{"id":"$id","type":"${id.substringBefore(':')}",
        "accountId":"${id.substringAfter(':')}","deviceId":"studio","enabled":$enabled,"multiDeviceMode":"exclusive"}"""

    private fun shows(text: String) = compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()

    private fun tap(text: String) {
        harness.waitUntil { shows(text) }
        compose.onNodeWithText(text, substring = true).performScrollTo().performClick()
    }

    private fun assertOnPageOf(sourceId: String) {
        harness.waitUntil { harness.currentRoute == "source/{id}" }
        assertEquals(sourceId, harness.nav.currentBackStackEntry?.arguments?.getString("id"))
    }

    private fun back() = compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }

    @Test
    fun aTypeWithOneSourceOpensItsPageWhichOffersAnotherAccount() {
        tap("Example Journal")
        assertOnPageOf("journal:diary")

        tap("Add another account")
        harness.waitUntil { shows("Which computer should read Example Journal?") }

        back()
        assertOnPageOf("journal:diary")
        back()
        harness.waitUntil { shows("Example Tasks") }
    }

    @Test
    fun aTypeWithSeveralSourcesListsThemAndThenOffersAnother() {
        tap("2 accounts added")
        harness.waitUntil { shows("team@example.org") && shows("Paused") }

        tap("Add another account")
        harness.waitUntil { shows("Which computer should read Example Mail?") }
        back()
        tap("maya@example.com")
        assertOnPageOf("mail:maya@example.com")

        back()
        harness.waitUntil { shows("team@example.org") }
        back()
        harness.waitUntil { shows("Example Tasks") }
    }

    @Test
    fun aTypeThatIsNotAddedYetOpensItsSetup() {
        tap("Example Tasks")
        harness.waitUntil { shows("Which computer should read Example Tasks?") }
        back()
        harness.waitUntil { shows("Example Journal") }
    }

    @Test
    fun aWaitingDecisionOpensOnlyOnceTheSetupIsClosed() {
        tap("Example Tasks")
        harness.waitUntil { shows("Which computer should read Example Tasks?") }
        harness.gateway.heldApprovalId = "approval-held"
        harness.background()
        harness.foreground()
        harness.waitUntil { harness.viewModel.pendingApprovalToPresent.value != null }
        assertEquals(emptyList<String>(), harness.approvalsOpened)
        assertTrue(shows("Which computer should read Example Tasks?"))

        harness.offerProbe.mark()
        back()
        // Whether the setup is still on screen or the catalogue is back tells a setup that never
        // closed from a shell that missed it closing; the shell's compositions since Back, and
        // the gate it last composed, tell a shell that never recomposed from a stale read (#2354).
        harness.waitUntil({ "setupShown=${shows("Which computer should read Example Tasks?")} catalogueShown=${shows("Example Journal")}" }) {
            harness.currentApprovalId == "approval-held"
        }
    }
}
