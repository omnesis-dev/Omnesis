// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.LargeTest
import java.time.Duration
import java.time.Instant
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What the app says about how current each source is, and the answers it takes about a phone that
 * went quiet.
 *
 * `scripts/run-mobile-journeys.sh android` gives this class a gateway of its own, on which
 * `packages/collector/src/e2e/source-dates-stage.ts` put a mail source that stopped with a watch
 * waiting on it, and two sources that an old phone has sent nothing to for weeks. Each test has a
 * source to itself.
 */
@RunWith(AndroidJUnit4::class)
@LargeTest
class SourceDatesJourneyTest : JourneyTest() {
    private val photos = PhonePhotos(device)

    @After
    fun leaveThePhoneAsItWas() = photos.deleteAll()

    @Test
    fun aSourceThatStoppedSaysWhichWatchWaitsForIt() {
        launchPaired()
        openSource("example-mail")
        shows(STOPPED)
        tapNode(hasText("See all 2 notices"))
        shows("Holding up 1 watch")
        shows("“Tell me if Jamie has not confirmed” has passed a deadline")
        device.pressBack()
        goes("Holding up 1 watch")

        tapNode(hasText("About this source"))
        shows("Everything through ")
        assertFalse("a source that vouches is said to prove nothing", onScreen(hasText(PROVES_NOTHING)))
    }

    @Test
    fun aQuietPhoneThatStillCountsIsReportedAsStopped() {
        launchPaired()
        openSource("Android Call Log")
        shows(QUIET)
        shows("On old phone")
        tapNode(button("Keep waiting"))
        shows(STOPPED)
        goes(QUIET)
        assertEquals(listOf("stopped"), gateway.noticeKinds("android-call-log:local"))
    }

    /** Answers in the notice sheet of the phone itself, then changes the answer there. */
    @Test
    fun aQuietPhoneIsSetAsideAndCountedAgain() {
        launchPaired()
        openSource("android-app-usage")
        shows(QUIET)
        tapNode(hasContentDescription("1 warning for old phone"))
        shows("OLD PHONE")
        tapLast(button("Stop waiting"))
        shows(SET_ASIDE)
        goes(QUIET)
        assertEquals(listOf("set-aside"), gateway.noticeKinds("android-app-usage:local"))
        device.pressBack()
        goes("OLD PHONE")

        tapNode(hasText("About this source"))
        shows("Omnesis is not waiting for this device.")
        device.pressBack()

        tapNode(button("Wait for it again"))
        shows(STOPPED)
        goes(SET_ASIDE)
        assertEquals(listOf("stopped"), gateway.noticeKinds("android-app-usage:local"))
    }

    /** The one source here that this phone reads: its own report reaches the gateway and comes back as a date. */
    @Test
    fun thisPhoneReportsWhenItLastLookedAtItsPhotos() {
        val before = Instant.now().minus(CLOCK_DIFFERENCE)
        photos.add("dated.jpg", photos.jpeg(640, 480))
        launchAtPhoneSetup()
        addPhotosInPhoneSetup()
        // A phone gives a date once it has read its library to the end.
        repeat(3) { syncPhotos() }
        var checked: Instant? = null
        waitUntil(PAIRING_TIMEOUT_MS, { "the phone never reported on its photos" }) {
            checked = gateway.checkedThrough("photos:local")
            checked != null
        }
        assertTrue("the photos were last looked at before the test: $checked", checked!! > before)

        reopen()
        openSource("Photos")
        tapNode(hasText("About this source"))
        shows("Last looked ")
        shows(PROVES_NOTHING)
    }

    private fun openSource(name: String) {
        tap("menu.toggle")
        tap("menu.sources")
        tapNode(hasText(name))
        shows("About this source")
    }

    private fun button(name: String) = hasText(name) and hasClickAction() and isEnabled()

    private fun shows(text: String) = waitFor(hasText(text, substring = true), "“$text” never appeared")

    private fun goes(text: String) =
        waitUntil(STEP_TIMEOUT_MS, { "“$text” stayed" }) { !onScreen(hasText(text, substring = true)) }

    private companion object {
        const val STOPPED = "It has stopped reporting"
        const val QUIET = "Is this device still in use?"
        const val SET_ASIDE = "Not waiting for this device"
        const val PROVES_NOTHING = "This source can be read, but it can’t prove that nothing is missing."

        /** How far apart the phone's and the gateway's clocks may be. */
        val CLOCK_DIFFERENCE: Duration = Duration.ofMinutes(2)
    }
}
