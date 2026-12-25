// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.sourcesetup.SignInChallenge
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInRequest
import dev.omnesis.android.transport.sourcesetup.SignInReturn
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException

/** What becomes of a sign-in when the browser comes back to the phone by itself. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SignInReturnFlowTest {
    private val gateway = ScriptedSetupGateway()
    private val browser = FakeSignInBrowser()
    private val url = "https://accounts.example.com/authorize?state=s-1&redirect_uri=http%3A%2F%2Flocalhost%3A3103%2Foauth2callback"
    private val signInPage = "https://signin.example.org/return"

    private fun page(via: String, page: String? = null) = Result.success(
        SignInRecord(
            "awaiting",
            pendingChallenge = SignInRecord.Pending("q", SignInChallenge("redirect", "Sign in", url = url, via = via, page = page), expectsAnswer = true),
        ),
    )

    private lateinit var signIn: SourceSignIn

    /** A sign-in whose page is on the screen. */
    private fun TestScope.started(): Deferred<SourceSignIn.Outcome> {
        if (gateway.records.isEmpty()) gateway.records = listOf(page("loopback"))
        signIn = SourceSignIn(gateway, backgroundScope, browser)
        val run = async { signIn.run(SignInRequest("mail", "studio"), acceptsAuthCode = true) }
        runCurrent()
        return run
    }

    private fun bring(back: SignInReturn) = checkNotNull(browser.comeBackWith)(back)

    @Test
    fun `the page opens once this phone listens, and its code goes to the gateway`() = runTest {
        val run = started()
        assertTrue(signIn.comesBack)
        assertNull(browser.comeBackWith)
        signIn.openPage()
        assertNotNull(browser.comeBackWith)
        assertEquals(url, signIn.opening?.address)
        bring(SignInReturn.Code("c-1", "mail.read"))
        runCurrent()
        assertEquals(1, browser.timesBack)
        assertTrue("code c-1 mail.read" in gateway.calls)
        assertTrue(signIn.hasReturned)
        assertNull(browser.comeBackWith)
        gateway.records = listOf(Result.success(SignInRecord("completed", accountIds = listOf("me"))))
        assertTrue(run.await() is SourceSignIn.Outcome.Finished)
        assertNull(browser.openAppWith)
    }

    @Test
    fun `opening the page again goes on listening`() = runTest {
        started()
        signIn.openPage()
        signIn.openPage()
        assertNotNull(browser.comeBackWith)
        signIn.cancel()
        runCurrent()
        assertNull(browser.comeBackWith)
    }

    @Test
    fun `a code is sent until the gateway hears it`() = runTest {
        started()
        signIn.openPage()
        gateway.failures = mapOf("code" to GatewayException.Network(IOException("gone")))
        bring(SignInReturn.Code("c-1", null))
        runCurrent()
        assertEquals(words(R.string.add_source_unreachable), signIn.answerProblem)
        gateway.failures = emptyMap()
        advanceTimeBy(5_000)
        assertEquals(2, gateway.calls.count { it == "code c-1" })
        assertNull(signIn.answerProblem)
        signIn.cancel()
    }

    @Test
    fun `a code the gateway refuses leaves the page to try again`() = runTest {
        started()
        signIn.openPage()
        gateway.failures = mapOf("code" to GatewayException.ServerError(400, "{}"))
        bring(SignInReturn.Code("c-1", null))
        advanceTimeBy(5_000)
        assertEquals(1, gateway.calls.count { it == "code c-1" })
        assertNotNull(signIn.answerProblem)
        assertFalse(signIn.hasReturned)
        signIn.cancel()
    }

    @Test
    fun `a refusal stops the sign-in and says whose it was`() = runTest {
        for ((denied, reason) in listOf(true to R.string.add_source_declined, false to R.string.add_source_refused_by_provider)) {
            gateway.calls.clear()
            gateway.signInRequests.clear()
            val run = started()
            signIn.openPage()
            // The gateway forgets a sign-in that was cancelled.
            gateway.failures = mapOf("read" to GatewayException.NotFound())
            bring(SignInReturn.Refused(denied))
            assertEquals(SourceSignIn.Outcome.Failed(SignInProblem(words(reason))), run.await())
            runCurrent()
            assertTrue((if (denied) "cancel flow-1 denied" else "cancel flow-1 failed") in gateway.calls)
            gateway.failures = emptyMap()
        }
    }

    @Test
    fun `a taken address starts the sign-in once more for the sign-in page`() = runTest {
        started()
        browser.isAddressTaken = true
        gateway.whileStarting = { gateway.records = listOf(page("page", signInPage)) }
        signIn.openPage()
        runCurrent()
        assertEquals(listOf(null, true), gateway.signInRequests.map { it.signInPage })
        assertTrue(gateway.calls.indexOf("cancel flow-1") < gateway.calls.lastIndexOf("start"))
        assertTrue(signIn.opening!!.address.startsWith("https://signin.example.org/start#to=app&next="))
        assertTrue(signIn.comesBack)
        browser.openAppWith!!("omnesis://sign-in?code=c-0&state=other")
        runCurrent()
        assertTrue(gateway.calls.none { it.startsWith("code") })
        browser.openAppWith!!("omnesis://sign-in?code=c-2&state=s-1")
        runCurrent()
        assertTrue("code c-2" in gateway.calls)
        signIn.cancel()
    }

    @Test
    fun `without a sign-in page a taken address is handed over as before`() = runTest {
        started()
        browser.isAddressTaken = true
        signIn.openPage()
        runCurrent()
        assertEquals(2, gateway.signInRequests.size)
        assertNull(signIn.opening)
        assertFalse(signIn.comesBack)
        signIn.cancel()
    }

    @Test
    fun `an app address is nobody's while this phone listens for the sign-in`() = runTest {
        started()
        signIn.openPage()
        browser.openAppWith!!("omnesis://sign-in?code=c-2&state=s-1")
        runCurrent()
        assertTrue(gateway.calls.none { it.startsWith("code") })
        signIn.cancel()
    }

    @Test
    fun `the listening ends after a quarter of an hour`() = runTest {
        started()
        signIn.openPage()
        advanceTimeBy(15 * 60_000L - 1)
        assertNotNull(browser.comeBackWith)
        advanceTimeBy(2)
        assertNull(browser.comeBackWith)
        signIn.cancel()
    }
}
