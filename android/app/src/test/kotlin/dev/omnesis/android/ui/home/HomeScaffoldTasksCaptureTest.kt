// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.lifecycle.Lifecycle
import dagger.hilt.android.testing.BindValue
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dev.omnesis.android.ui.capture.CaptureRouting
import dev.omnesis.android.ui.capture.CaptureSurface
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The Tasks bar's Tell Omnesis button on the real shell: a tap opens the same capture
 * destination as the menu's Tell Omnesis entry, and closing it returns to Tasks.
 */
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class HomeScaffoldTasksCaptureTest {
    @get:Rule(order = 0)
    val hilt = HiltAndroidRule(this)

    @get:Rule(order = 1)
    val hostActivity = HomeScaffoldHostActivityRule()

    @get:Rule(order = 2)
    val compose = createAndroidComposeRule<HomeScaffoldHostActivity>()

    private lateinit var harness: HomeScaffoldHarness

    // Keep the real status lookup and observe just this capture's reply. Other screens read /status too.
    private val discovery by lazy { CaptureRouting(harness.session) }
    @Volatile private var lookup: (suspend () -> Boolean)? = null

    @BindValue
    @JvmField
    val routing = CaptureRouting(
        active = { lookup?.invoke() ?: discovery.active() },
        route = { discovery.route(it) },
        transcribe = { discovery.transcribe(it) },
        routeForOwner = { text, owner -> discovery.routeForOwner(text, owner) },
    )

    @Before
    fun setUp() {
        harness = HomeScaffoldHarness(compose)
        harness.pair()
    }

    @After
    fun tearDown() {
        harness.close()
    }

    @Test
    fun theTasksBarsTellOmnesisButtonOpensCapture() {
        harness.gateway.statusJson = """{
            "documents":{"total":0,"bySource":{}},
            "experimental":true,"labAvailable":true,
            "lab":{"tasks":true},"tasks":{"available":true}
        }"""
        harness.composeShell()
        harness.waitUntil { harness.session.tasksAvailable.value }
        compose.runOnUiThread { harness.nav.navigate("tasks") }
        harness.waitUntil { harness.currentRoute == "tasks" }

        val button = compose.onNodeWithTag("tasks.tellOmnesis")
        button.assertIsDisplayed()
        button.assertContentDescriptionEquals("Tell Omnesis")
        button.performClick()

        harness.waitUntil { harness.currentRoute == CAPTURE_ROUTE }
        assertEquals("tasks", harness.nav.previousBackStackEntry?.destination?.route)
        assertTrue(
            "the capture screen is not headed Tell Omnesis",
            compose.onAllNodes(hasText("Tell Omnesis")).fetchSemanticsNodes().isNotEmpty(),
        )

        compose.onNodeWithContentDescription("Cancel").performClick()
        harness.waitUntil { harness.currentRoute == "tasks" }
        compose.onNodeWithTag("tasks.tellOmnesis").assertIsDisplayed()
    }

    @Test
    fun externalLaunchStartsUnifiedCaptureAndKeepsTheInAppDraftUnderneath() {
        harness.composeShell()
        harness.waitUntil { "/status" in harness.gateway.requestPaths }
        compose.runOnUiThread { harness.nav.navigate("capture?surface=android-app") }
        harness.waitUntil { harness.currentRoute == CAPTURE_ROUTE }
        compose.onNode(hasSetTextAction()).performTextInput("Keep this unfinished note")
        harness.waitUntil { draftIsShown() }
        val previousEntry = harness.nav.currentBackStackEntry!!.id

        compose.runOnUiThread { harness.captureLaunchBus.post(CaptureSurface.TILE) }
        harness.waitUntil { harness.nav.currentBackStackEntry?.id != previousEntry }
        assertEquals("android-tile", harness.nav.currentBackStackEntry?.arguments?.getString("surface"))
        assertTrue(compose.onAllNodes(hasText("Ask")).fetchSemanticsNodes().isNotEmpty())
        assertTrue(compose.onAllNodes(hasText("Tell")).fetchSemanticsNodes().isNotEmpty())

        compose.onNodeWithContentDescription("Cancel").performClick()
        harness.waitUntil { harness.nav.currentBackStackEntry?.id == previousEntry }
        // The navigation entry changes before the closed sheet's own empty field leaves the screen.
        harness.waitUntil { draftIsShown() }
    }

    @Test
    fun externalCaptureUsesTheWatchDecisionGateWithoutASeparatePhoneCapability() {
        harness.gateway.statusJson = """{
            "documents":{"total":0,"bySource":{}},
            "watchCapture":{"supported":true,"enabled":true,"active":true}
        }"""
        harness.composeShell()
        openTile(automatic = true)

        compose.onNodeWithContentDescription("Cancel").performClick()
        harness.waitUntil { harness.currentRoute != CAPTURE_ROUTE && !hasControl("Send") }
        harness.gateway.statusJson = """{
            "documents":{"total":0,"bySource":{}},
            "watchCapture":{"supported":true,"enabled":false,"active":false},
            "capture":{"supported":true,"enabled":true,"active":true}
        }"""
        openTile(automatic = false)
    }

    private fun openTile(automatic: Boolean) {
        val start = CompletableDeferred<Unit>()
        val decision = AtomicReference<Result<Boolean>?>()
        lookup = {
            start.await()
            runCatching { discovery.active() }.also(decision::set).getOrThrow()
        }
        compose.runOnUiThread { harness.captureLaunchBus.post(CaptureSurface.TILE) }
        harness.waitUntil {
            harness.currentRoute == CAPTURE_ROUTE &&
                harness.nav.currentBackStackEntry?.lifecycle?.currentState == Lifecycle.State.RESUMED
        }
        assertEquals(CaptureSurface.TILE, harness.nav.currentBackStackEntry?.arguments?.getString("surface"))
        // Ask/Tell also appears while the answer is pending. Make that order explicit on both visits.
        harness.waitUntil { controlsMatch(automatic = false) }
        start.complete(Unit)
        harness.waitUntil(detail = { "waiting for the tile status" }) { decision.get() != null }
        lookup = null
        assertEquals(automatic, checkNotNull(decision.get()).getOrThrow())
        harness.waitUntil(detail = { "tile status completed, automatic=$automatic" }) { controlsMatch(automatic) }
    }

    private fun controlsMatch(automatic: Boolean): Boolean =
        hasControl("Send") == automatic && hasControl("Ask") != automatic && hasControl("Tell") != automatic

    private fun hasControl(label: String): Boolean =
        compose.onAllNodes(hasText(label)).fetchSemanticsNodes().isNotEmpty()

    private fun draftIsShown(): Boolean =
        compose
            .onAllNodes(hasSetTextAction() and hasText("Keep this unfinished note"))
            .fetchSemanticsNodes()
            .size == 1

    private companion object {
        const val CAPTURE_ROUTE = "capture?surface={surface}"
    }
}
