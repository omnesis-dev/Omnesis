// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import android.Manifest
import android.content.Intent
import android.os.Build
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.IdlingResource
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import dev.omnesis.android.DebugPairingSeed
import dev.omnesis.android.MainActivity
import java.util.UUID
import java.util.regex.Pattern
import kotlinx.coroutines.test.StandardTestDispatcher
import org.junit.After
import org.junit.Rule
import org.junit.rules.RuleChain
import org.junit.rules.TestRule

/** What every journey needs: the gateway, the app paired to it, and steps that wait for what they act on. */
abstract class JourneyTest {
    // The default unconfined dispatcher can run a frame on the worker
    // publishing a status update, racing Android's layout pass. Queue
    // effects for the test clock, which advances on the UI thread.
    @OptIn(ExperimentalTestApi::class)
    protected val compose: ComposeTestRule = createEmptyComposeRule(effectContext = StandardTestDispatcher()).apply {
        // On Compose 1.7 a queued effect (e.g. ScrollBy) can be pending
        // before any frame is requested. Run due work before Compose's
        // own idle check, without moving virtual time or skipping frames.
        registerIdlingResource(object : IdlingResource {
            override val isIdleNow: Boolean
                get() {
                    mainClock.advanceTimeBy(0L)
                    return true
                }
        })
    }

    @get:Rule
    val rules: TestRule = RuleChain
        .outerRule(notificationPermission())
        .around(JourneyFailureCapture(compose))
        .around(compose)

    protected val gateway = JourneyGateway.fromInstrumentationArguments()
    protected val device: UiDevice = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    protected var scenario: ActivityScenario<MainActivity>? = null

    @After
    fun closeApp() {
        try {
            scenario?.close()
        } finally {
            scenario = null
            // Lifecycle observers must detach on main, before rule teardown
            // drains the scheduler on the instrumentation thread.
            compose.mainClock.advanceTimeBy(0L)
        }
    }

    /**
     * Launches the app paired through the DEBUG seam, which runs the real code exchange. The
     * seed is handed over in the app's own process, where this instrumentation runs.
     */
    protected fun launchAtPhoneSetup() {
        val pairing = gateway.mintPairing("Journey Android ${UUID.randomUUID().toString().take(8)}")
        DebugPairingSeed.offer(gateway.url, pairing.code, gateway.fingerprint)
        openApp()
        waitFor(hasText("Connection verified"), "the seeded pairing never reached phone setup", PAIRING_TIMEOUT_MS)
    }

    /** Closes the app and opens it again, still paired, where it starts. */
    protected fun reopen() {
        closeApp()
        openApp()
        waitForTag("agentComposer")
    }

    private fun openApp() {
        val intent = Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java)
        scenario = ActivityScenario.launch(intent)
    }

    protected fun launchPaired() {
        launchAtPhoneSetup()
        skipPhoneSetup()
    }

    protected fun skipPhoneSetup() {
        tap("phoneSetup.choose")
        tap("phoneSetup.skip")
    }

    /** Turns Photos on and allows every photo in Android's own question, then goes to Settings. */
    protected fun addPhotosInPhoneSetup() {
        tap("phoneSetup.choose")
        tapNode(hasText("Photos") and isToggleable())
        tapNode(hasText("Set up 1"))
        tapNode(hasText("Agree & continue"))
        val allow = By.res(Pattern.compile(".*permissioncontroller:id/permission_allow(_all)?_button"))
        tapSystem(allow, "Android never asked for the photos", PAIRING_TIMEOUT_MS)
        waitFor(hasText("Photos are on"), "Photos did not turn on", PAIRING_TIMEOUT_MS)
        tapNode(hasText("Finish"))
        tapNode(hasText("Start asking"))
        waitForTag("agentComposer")
        tap("menu.toggle")
        tap("menu.settings")
    }

    /** One sync asked for on the Settings page, seen through to its end. */
    protected fun syncPhotos() {
        val ready = hasContentDescription("Sync Photos") and isEnabled()
        tapNode(ready)
        waitFor(ready, "the photos never finished syncing", PAIRING_TIMEOUT_MS)
    }

    protected fun tap(tag: String) {
        waitForTag(tag)
        compose.onAllNodesWithTag(tag).onFirst().performClick()
    }

    /** Taps the first node [matcher] finds, scrolling its page to it. */
    protected fun tapNode(matcher: SemanticsMatcher) {
        waitFor(matcher, "${matcher.description} never appeared")
        val node = compose.onAllNodes(matcher).onFirst()
        // A node outside a scrolling page is already in view.
        runCatching { node.performScrollTo() }
        node.performClick()
    }

    /** Taps the last node [matcher] finds: a sheet repeats a button of the page beneath it. */
    protected fun tapLast(matcher: SemanticsMatcher) {
        waitFor(matcher, "${matcher.description} never appeared")
        compose.onAllNodes(matcher).onLast().performClick()
    }

    protected fun waitForTag(tag: String) = waitFor(hasTestTag(tag), "$tag never appeared")

    /**
     * Waits until a node matching [matcher] is on screen. While a system window
     * such as a permission dialog covers the app there is no Compose hierarchy to
     * search, which counts as "not yet" rather than as a failure.
     */
    protected fun waitFor(matcher: SemanticsMatcher, failure: String, timeoutMs: Long = STEP_TIMEOUT_MS) =
        waitUntil(timeoutMs, { failure }) { onScreen(matcher) }

    /** Waits through Compose, whose test clock stands still otherwise and leaves the app's screens as they were. */
    protected fun waitUntil(timeoutMs: Long, failure: () -> String, condition: () -> Boolean) {
        try {
            compose.waitUntil(timeoutMs, condition)
        } catch (timeout: ComposeTimeoutException) {
            throw AssertionError(failure(), timeout)
        }
    }

    /** Taps what Android itself shows: a permission question, its photo picker, its settings. */
    protected fun tapSystem(
        selector: BySelector,
        failure: String = "Android never showed $selector",
        timeoutMs: Long = STEP_TIMEOUT_MS,
    ) {
        waitUntil(timeoutMs, { failure }) {
            // A system app that stalled while the emulator booted leaves its "isn't responding" window over everything else.
            device.findObject(By.res("android:id/aerr_wait"))?.click()
            device.hasObject(selector)
        }
        device.findObject(selector).click()
    }

    /** Taps [selector] until [next] shows: Android's settings drop a tap that lands while their page is still being drawn. */
    protected fun tapSystemUntil(selector: BySelector, next: BySelector) {
        tapSystem(selector)
        waitUntil(STEP_TIMEOUT_MS, { "tapping $selector never led to $next" }) {
            device.wait(Until.hasObject(next), SETTINGS_PAGE_MS) ||
                try {
                    device.findObject(selector)?.click()
                    false
                } catch (_: StaleObjectException) {
                    false
                }
        }
    }

    protected fun onScreen(matcher: SemanticsMatcher): Boolean =
        runCatching { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }.getOrDefault(false)

    private fun notificationPermission(): TestRule =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            GrantPermissionRule.grant(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            RuleChain.emptyRuleChain()
        }

    protected companion object {
        const val STEP_TIMEOUT_MS = 30_000L
        const val PAIRING_TIMEOUT_MS = 60_000L
        private const val SETTINGS_PAGE_MS = 3_000L
    }
}
