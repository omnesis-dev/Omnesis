// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.signin

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.LargeTest
import androidx.test.uiautomator.By
import dev.omnesis.android.journeys.JourneyGateway
import dev.omnesis.android.signin.Phone.Companion.APP
import dev.omnesis.android.signin.Phone.Companion.CHROME
import dev.omnesis.android.signin.Phone.Companion.OPEN
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.BeforeClass
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket

/**
 * Signs in to a source in Chrome and comes back to the app, against a provider that gives real
 * codes and checks them. Its sign-ins end on `http://localhost:3103`, on this phone.
 */
@RunWith(AndroidJUnit4::class)
@LargeTest
class SignInReturnTest {
    @get:Rule
    val onFailure = object : TestWatcher() {
        override fun failed(e: Throwable, description: Description) {
            phone.shot("failed-${description.methodName}")
        }
    }

    @Before
    fun openTheSetup() {
        phone.close()
        // Closing a Custom Tab leaves Chrome and its pool of localhost connections alive.
        // Start each journey with a fresh browser process. Retries within it share the same one.
        phone.shell("am force-stop $CHROME")
        gateway.removeSource("example-files:$ACCOUNT")
        phone.device.setOrientationNatural()
        phone.openSources()
        startAdding()
    }

    @After
    fun letThePhoneTurn() {
        phone.device.unfreezeRotation()
    }

    /** From the list of sources to the sign-in's own page. */
    private fun startAdding() {
        phone.tap(By.pkg(APP).desc("Add a source"))
        chooseFiles()
    }

    private fun chooseFiles() {
        phone.see(By.pkg(APP).clazz("android.widget.EditText")).text = "Files"
        phone.tap("Example Files")
        phone.tap("study computer")
        phone.see(OPEN)
        phone.isInSetup = true
    }

    private fun assertAdded() {
        phone.see("Connected as $ACCOUNT", Phone.LONG_MS)
        phone.seeNoTab()
    }

    /** Asks the address the sign-in ends on for [target]; answers the status line. */
    private fun ask(target: String): String = Socket(InetAddress.getByName("127.0.0.1"), PORT).use { socket ->
        socket.soTimeout = 10_000
        socket.getOutputStream().write("GET $target HTTP/1.1\r\nHost: localhost:$PORT\r\nConnection: close\r\n\r\n".toByteArray())
        socket.getInputStream().bufferedReader().readLine().orEmpty()
    }

    private fun <T> withPortTaken(action: () -> T): T {
        val held = listOf("127.0.0.1", "::1").mapNotNull { runCatching { ServerSocket(PORT, 1, InetAddress.getByName(it)) }.getOrNull() }
        check(held.isNotEmpty()) { "port $PORT could not be taken" }
        try {
            return action()
        } finally {
            held.forEach(ServerSocket::close)
        }
    }

    @Test
    fun approvingInTheBrowserAddsTheAccount() {
        phone.shot("1-page")
        phone.tap(OPEN)
        phone.seeConsent()
        phone.shot("2-consent")
        phone.tapOnPage("Approve")
        assertAdded()
        phone.shot("3-added")
    }

    @Test
    fun decliningSaysSoAndCanBeTriedAgain() {
        phone.tap(OPEN)
        phone.tapOnPage("Decline")
        phone.see("Sign-in cancelled", Phone.LONG_MS)
        phone.seeNoTab()
        assertTrue("the declined sign-in still holds the address", runCatching { ask("/") }.isFailure)
        phone.shot("declined")
        phone.tap("Try again")
        phone.tap(OPEN)
        phone.seeConsent()
        assertTrue("the retry is not listening on localhost", ask("/").contains("404"))
        phone.tapOnPage("Approve")
        assertAdded()
    }

    /** Approves a sign-in that comes back through the sign-in page. */
    private fun approveThroughThePage() {
        phone.tapOnPage("Approve")
        // Chrome may hold the way back to the app until it is tapped.
        if (phone.look(By.pkg(APP).textContains("Connected as"), 10_000) == null) {
            phone.shot("page-route-waiting")
            phone.tap(By.pkg(CHROME).text("open Omnesis"))
        }
        assertAdded()
    }

    @Test
    fun aTakenPortGoesThroughTheSignInPage() = withPortTaken {
        phone.tap(OPEN)
        phone.seeConsent()
        phone.shot("page-route-consent")
        approveThroughThePage()
    }

    @Test
    fun anotherWayGoesThroughTheSignInPage() {
        phone.tap(OPEN)
        phone.seeConsent()
        phone.leavePage()
        phone.tap("It did not come back?")
        phone.tapInList("Omnesis sign-in page")
        phone.seeConsent()
        assertTrue("the address is still held", runCatching { ask("/") }.isFailure)
        approveThroughThePage()
    }

    @Test
    fun closingTheBrowserKeepsTheSignInOpen() {
        phone.tap(OPEN)
        phone.seeConsent()
        phone.leavePage()
        phone.see(OPEN)
        phone.shot("back-without-signing-in")
        phone.tap(OPEN)
        phone.tapOnPage("Approve")
        assertAdded()
    }

    @Test
    fun aCancelledSignInFreesTheAddressForTheNext() {
        phone.tap(OPEN)
        phone.seeConsent()
        phone.leavePage()
        phone.see(OPEN)
        assertTrue(ask("/").contains("404"))
        phone.isInSetup = false
        phone.device.pressBack()
        phone.see(By.pkg(APP).text("Example Files"))
        assertTrue("the address is still held", runCatching { ask("/") }.isFailure)
        chooseFiles()
        phone.tap(OPEN)
        phone.tapOnPage("Approve")
        assertAdded()
    }

    @Test
    fun anotherRequestToTheAddressIsIgnored() {
        phone.tap(OPEN)
        phone.seeConsent()
        assertTrue(ask("/oauth2callback?code=another&state=another").contains("404"))
        assertTrue(ask("/favicon.ico").contains("404"))
        phone.tapOnPage("Approve")
        assertAdded()
    }

    @Test
    fun theAddressCanStillBePasted() {
        phone.tap(OPEN)
        phone.copyAddressOf("Approve")
        phone.leavePage()
        phone.tap("It did not come back?")
        phone.tapInList("Paste it yourself")
        phone.paste()
        // The list of ways shows the start of the same address.
        phone.see(By.pkg(APP).clazz("android.widget.EditText").textStartsWith("http://localhost:$PORT/"))
        phone.shot("pasted")
        phone.tap("Continue")
        assertAdded()
    }

    @Test
    fun turningThePhoneMeanwhileChangesNothing() {
        phone.tap(OPEN)
        phone.seeConsent()
        phone.device.setOrientationLeft()
        phone.tapOnPage("Approve")
        assertAdded()
    }

    @Test
    fun theSignInOutlivesItsScreen() {
        phone.keepActivities(false)
        try {
            phone.tap(OPEN)
            phone.tapOnPage("Approve")
            assertAdded()
        } finally {
            phone.keepActivities(true)
        }
    }

    /** `am kill` ends any process Android considers in the background, as it does by itself when memory is short. */
    @Test
    fun thePhoneKeepsTheAppRunningBehindTheBrowser() {
        phone.tap(OPEN)
        phone.seeConsent()
        val process = phone.appProcess
        // Past the time after which Android freezes what is in the background.
        Thread.sleep(30_000)
        phone.shell("am kill $APP")
        Thread.sleep(2_000)
        assertEquals(process, phone.appProcess)
        phone.tapOnPage("Approve")
        assertAdded()
    }

    /** Android does not freeze the app while the browser holds on to it; this is the case where it does all the same. */
    @Test
    fun anAppThatWasFrozenAnswersOnceItRunsAgain() {
        phone.tap(OPEN)
        phone.seeConsent()
        phone.pauseApp(true)
        try {
            phone.tapOnPage("Approve")
            assertNull("the app was not frozen", phone.look(By.pkg(APP).textContains("Example Files"), 5_000))
        } finally {
            phone.pauseApp(false)
        }
        assertAdded()
    }

    /** The code is good for one sign-in only, so it waits on the phone until the gateway can have it. */
    @Test
    fun aGatewayOutOfReachGetsTheCodeLater() {
        phone.tap(OPEN)
        phone.seeConsent()
        phone.connect(false)
        try {
            phone.tapOnPage("Approve")
            phone.see("Omnesis can’t be reached right now", Phone.LONG_MS)
            phone.seeNoTab()
            phone.shot("gateway-out-of-reach")
        } finally {
            phone.connect(true)
        }
        assertAdded()
    }

    @Test
    fun signingInAgainComesBackToo() {
        phone.tap(OPEN)
        phone.tapOnPage("Approve")
        assertAdded()
        phone.close()
        phone.openSources()
        phone.tapInList("Example Files")
        phone.tapInList("Sign in again")
        phone.see(OPEN)
        phone.isInSetup = true
        phone.tap(OPEN)
        phone.tapOnPage("Approve")
        phone.see("Signed in to Files again.", Phone.LONG_MS)
        phone.seeNoTab()
        phone.shot("signed-in-again")
    }

    companion object {
        private const val ACCOUNT = "maya.files@example.com"
        private const val PORT = 3103
        private lateinit var gateway: JourneyGateway
        private lateinit var phone: Phone

        @BeforeClass
        @JvmStatic
        fun pairThePhone() {
            gateway = JourneyGateway.fromInstrumentationArguments()
            phone = Phone(gateway)
            try {
                phone.pair()
            } catch (error: Throwable) {
                phone.shot("failed-pairing")
                throw error
            }
        }
    }
}
