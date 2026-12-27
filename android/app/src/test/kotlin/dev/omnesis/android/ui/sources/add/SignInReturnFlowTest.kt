// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import android.content.ContextWrapper
import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.sourcesetup.SignInChallenge
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInRequest
import dev.omnesis.android.transport.sourcesetup.SignInReturn
import dev.omnesis.android.transport.sourcesetup.SignInStep
import dev.omnesis.android.transport.sourcesetup.SignInWay
import kotlinx.coroutines.CompletableDeferred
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
import java.io.IOException

/** What becomes of a sign-in when the browser comes back to the phone by itself. */
@OptIn(ExperimentalCoroutinesApi::class)
class SignInReturnFlowTest {
    private val gateway = ScriptedSetupGateway()
    private val browser = FakeSignInBrowser()
    private val url = "https://accounts.example.com/authorize?state=s-1&redirect_uri=http%3A%2F%2Flocalhost%3A3103%2Foauth2callback"
    private val signInPage = "https://signin.example.org/return"

    private val gatewayUrl = "https://accounts.example.com/authorize?state=s-1&redirect_uri=https%3A%2F%2Fgateway.example.org%2Foauth%2Fcallback"

    private fun page(via: String, page: String? = null, url: String = this.url, otherWay: List<String>? = null, catchable: Boolean = true, ways: List<SignInWay> = emptyList()) = Result.success(
        SignInRecord(
            "awaiting",
            pendingChallenge = SignInRecord.Pending(
                "q",
                SignInChallenge("redirect", "Sign in", url = url, via = via, page = page, otherWay = otherWay, catchable = catchable, ways = ways),
                expectsAnswer = true,
            ),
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

    /** Opens the sign-in's page over the app, as the screen does. */
    private suspend fun TestScope.browse() {
        if (signIn.opening == null) signIn.openPage()
        signIn.show(checkNotNull(signIn.opening), ContextWrapper(null))
        runCurrent()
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
    fun `a sign-in the gateway does not let come back is left to the phone's browser`() = runTest {
        gateway.records = listOf(page("loopback", catchable = false))
        started()
        assertFalse(signIn.comesBack)
        assertNull(signIn.otherWay)
        assertTrue((signIn.step as SignInStep.Page).finishesOnCollector)
        assertNull(signIn.opening)
        assertNull(browser.comeBackWith)
        signIn.cancel()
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
        assertTrue(signIn.isCodeWaiting)
        assertNull(signIn.answerProblem)
        gateway.failures = emptyMap()
        advanceTimeBy(5_000)
        assertEquals(2, gateway.calls.count { it == "code c-1" })
        assertFalse(signIn.isCodeWaiting)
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
        val problems = mapOf(
            true to SignInProblem(words(R.string.add_source_cancelled_title), isDeclined = true),
            false to SignInProblem(words(R.string.add_source_refused_by_provider)),
        )
        for ((denied, problem) in problems) {
            gateway.calls.clear()
            gateway.signInRequests.clear()
            val run = started()
            signIn.openPage()
            // The gateway forgets a sign-in that was cancelled.
            gateway.failures = mapOf("read" to GatewayException.NotFound())
            bring(SignInReturn.Refused(denied))
            assertEquals(SourceSignIn.Outcome.Failed(problem), run.await())
            runCurrent()
            assertTrue((if (denied) "cancel flow-1 denied" else "cancel flow-1 failed") in gateway.calls)
            gateway.failures = emptyMap()
        }
    }

    @Test
    fun `a taken address starts the sign-in again on the way the gateway names`() = runTest {
        gateway.records = listOf(page("loopback", otherWay = listOf("localhost")))
        started()
        browser.isAddressTaken = true
        gateway.whileStarting = { gateway.records = listOf(page("page", signInPage)) }
        signIn.openPage()
        runCurrent()
        assertEquals(listOf(null, listOf("localhost")), gateway.signInRequests.map { it.returns.skip })
        assertTrue(gateway.calls.indexOf("cancel flow-1") < gateway.calls.lastIndexOf("start"))
        assertTrue(signIn.opening!!.address.startsWith("https://signin.example.org/start#to=app&next="))
        assertTrue(signIn.comesBack)
        assertNull(signIn.otherWay)
        browser.openAppWith!!("omnesis://sign-in?code=c-0&state=other")
        runCurrent()
        assertTrue(gateway.calls.none { it.startsWith("code") })
        browser.openAppWith!!("omnesis://sign-in?code=c-2&state=s-1")
        runCurrent()
        assertTrue("code c-2" in gateway.calls)
        signIn.cancel()
    }

    @Test
    fun `with no other way a taken address is handed over`() = runTest {
        started()
        browser.isAddressTaken = true
        signIn.openPage()
        runCurrent()
        assertEquals(1, gateway.signInRequests.size)
        assertNull(signIn.opening)
        assertFalse(signIn.comesBack)
        signIn.cancel()
    }

    @Test
    fun `a gateway that names the same way again is not asked for ever`() = runTest {
        gateway.records = listOf(page("loopback", otherWay = listOf("localhost")))
        started()
        browser.isAddressTaken = true
        signIn.openPage()
        advanceTimeBy(30_000)
        assertEquals(2, gateway.signInRequests.size)
        assertNull(signIn.otherWay)
        assertFalse(signIn.comesBack)
        signIn.cancel()
    }

    @Test
    fun `another way is tried when the person asks for it, each from where the last left off`() = runTest {
        gateway.records = listOf(page("loopback", otherWay = listOf("localhost")))
        started()
        browse()
        signIn.isInFront()
        assertNotNull(browser.comeBackWith)
        val further = listOf("localhost", "https://gateway.example.org/oauth/callback")
        gateway.whileStarting = { gateway.records = listOf(page("gateway", url = gatewayUrl, otherWay = further)) }
        signIn.goAnotherWay()
        assertNull(browser.comeBackWith)
        runCurrent()
        assertTrue("cancel flow-1" in gateway.calls)
        assertEquals(gatewayUrl, signIn.opening?.address)
        gateway.whileStarting = { gateway.records = listOf(page("page", signInPage)) }
        signIn.goAnotherWay()
        runCurrent()
        assertEquals(listOf(null, listOf("localhost"), further), gateway.signInRequests.map { it.returns.skip })
        assertNull(signIn.otherWay)
        signIn.goAnotherWay()
        runCurrent()
        assertEquals(3, gateway.signInRequests.size)
        signIn.cancel()
    }

    /** The ways of a sign-in on [current], as the gateway lists them each time. */
    private fun ways(current: SignInWay.Kind) = listOf(
        SignInWay(SignInWay.Kind.LOOPBACK, "http://localhost:3103/oauth2callback", listOf("gateway", "page")),
        SignInWay(SignInWay.Kind.GATEWAY, "https://gateway.example.org/oauth/callback", listOf("localhost", "page")),
        SignInWay(SignInWay.Kind.PAGE, signInPage, listOf("localhost", "gateway")),
    ).map { it.copy(isCurrent = it.kind == current) }

    @Test
    fun `a way picked from the list starts the sign-in over on it, and opens it`() = runTest {
        gateway.records = listOf(page("loopback", otherWay = listOf("localhost"), ways = ways(SignInWay.Kind.LOOPBACK)))
        started()
        browse()
        signIn.isInFront()
        assertTrue(signIn.isAwaitingReturn)
        val listed = (signIn.step as SignInStep.Page).ways
        signIn.goThrough(listed[0])
        runCurrent()
        assertEquals("the way in use is not started again", 1, gateway.signInRequests.size)
        gateway.whileStarting = { gateway.records = listOf(page("page", signInPage, ways = ways(SignInWay.Kind.PAGE))) }
        signIn.goThrough(listed[2])
        assertFalse(signIn.isAwaitingReturn)
        assertNull(browser.comeBackWith)
        runCurrent()
        assertTrue("cancel flow-1" in gateway.calls)
        assertEquals(listOf("localhost", "gateway"), gateway.signInRequests.last().returns.skip)
        assertTrue(signIn.opening!!.address.startsWith("https://signin.example.org/start#"))
        gateway.whileStarting = { gateway.records = listOf(page("loopback", ways = ways(SignInWay.Kind.LOOPBACK))) }
        signIn.goThrough((signIn.step as SignInStep.Page).ways[0])
        runCurrent()
        assertEquals("every way stays open to be picked", listOf("gateway", "page"), gateway.signInRequests.last().returns.skip)
        assertNotNull(browser.comeBackWith)
        signIn.cancel()
    }

    @Test
    fun `a picked address that is taken leaves the list for the collector's computer`() = runTest {
        gateway.records = listOf(page("page", signInPage, ways = ways(SignInWay.Kind.PAGE)))
        started()
        assertTrue(signIn.catchesLoopback)
        browser.isAddressTaken = true
        gateway.whileStarting = { gateway.records = listOf(page("loopback", ways = ways(SignInWay.Kind.LOOPBACK))) }
        signIn.goThrough((signIn.step as SignInStep.Page).ways[0])
        runCurrent()
        assertEquals(2, gateway.signInRequests.size)
        assertFalse(signIn.comesBack)
        assertFalse(signIn.catchesLoopback)
        assertEquals(3, (signIn.step as SignInStep.Page).ways.size)
        signIn.cancel()
    }

    @Test
    fun `a sign-in that ends on the gateway takes the browser away`() = runTest {
        val finished = Result.success(SignInRecord("completed", accountIds = listOf("me")))
        val refused = Result.success(SignInRecord("error", errorMessage = "Declined"))
        for ((index, end) in listOf(finished, refused).withIndex()) {
            gateway.records = listOf(page("gateway", url = gatewayUrl, otherWay = listOf("localhost")))
            val run = started()
            assertTrue(signIn.comesBack)
            browse()
            assertNull(browser.comeBackWith)
            advanceTimeBy(60_000)
            assertEquals(index, browser.timesBack)
            gateway.records = listOf(end)
            assertEquals(end == finished, run.await() is SourceSignIn.Outcome.Finished)
            assertEquals(index + 1, browser.timesBack)
        }
    }

    @Test
    fun `the browser goes once, as soon as the gateway has the code`() = runTest {
        gateway.records = listOf(page("gateway", url = gatewayUrl, otherWay = listOf("localhost")))
        val run = started()
        browse()
        gateway.records = listOf(Result.success(SignInRecord("completing")))
        advanceTimeBy(5_000)
        assertEquals(1, browser.timesBack)
        gateway.records = listOf(Result.success(SignInRecord("completed", accountIds = listOf("me"))))
        run.await()
        assertEquals(1, browser.timesBack)
    }

    @Test
    fun `closing the browser early goes on waiting for the gateway`() = runTest {
        gateway.records = listOf(page("gateway", url = gatewayUrl, otherWay = listOf("localhost")))
        val run = started()
        browse()
        signIn.isInFront()
        advanceTimeBy(60_000)
        assertTrue(signIn.step is SignInStep.Page)
        browse()
        signIn.isInFront()
        gateway.records = listOf(Result.success(SignInRecord("completed", accountIds = listOf("me"))))
        assertTrue(run.await() is SourceSignIn.Outcome.Finished)
        assertEquals(0, browser.timesBack)
    }

    @Test
    fun `a gateway page that never had another way is left to the person`() = runTest {
        gateway.records = listOf(page("gateway", url = gatewayUrl))
        val run = started()
        assertFalse(signIn.comesBack)
        browse()
        assertEquals(gatewayUrl, (signIn.step as SignInStep.Page).url)
        gateway.records = listOf(Result.success(SignInRecord("completed", accountIds = listOf("me"))))
        assertTrue(run.await() is SourceSignIn.Outcome.Finished)
    }

    @Test
    fun `what a sign-in brings back after it was left is nobody's`() = runTest {
        val late = listOf(SignInReturn.Code("c-1", null), SignInReturn.Refused(denied = true))
        for (back in late) {
            gateway.calls.clear()
            gateway.signInRequests.clear()
            gateway.whileStarting = {}
            gateway.records = listOf(page("loopback", otherWay = listOf("localhost")))
            val run = started()
            browse()
            signIn.isInFront()
            val comeBack = checkNotNull(browser.comeBackWith)
            val timesBack = browser.timesBack
            gateway.whileStarting = { gateway.records = listOf(page("gateway", url = gatewayUrl)) }
            signIn.goAnotherWay()
            assertNull("the address is let go of", browser.comeBackWith)
            comeBack(back)
            runCurrent()
            comeBack(back)
            runCurrent()
            assertEquals("the browser stays on the new page", timesBack, browser.timesBack)
            assertTrue(gateway.calls.none { it.startsWith("code") || it.startsWith("cancel flow-2") })
            assertFalse(signIn.hasReturned)
            assertTrue(signIn.comesBack)
            gateway.records = listOf(Result.success(SignInRecord("completed", accountIds = listOf("me"))))
            assertTrue(run.await() is SourceSignIn.Outcome.Finished)
        }
    }

    @Test
    fun `a code that is still being sent is not carried over to another way`() = runTest {
        gateway.records = listOf(page("loopback", otherWay = listOf("localhost")))
        started()
        signIn.openPage()
        gateway.failures = mapOf("code" to GatewayException.Network(IOException("gone")))
        bring(SignInReturn.Code("c-1", null))
        runCurrent()
        assertTrue(signIn.isCodeWaiting)
        gateway.whileStarting = { gateway.records = listOf(page("page", signInPage)) }
        signIn.goAnotherWay()
        assertFalse(signIn.hasReturned || signIn.isCodeWaiting)
        gateway.failures = emptyMap()
        advanceTimeBy(30_000)
        assertEquals(1, gateway.calls.count { it == "code c-1" })
        browser.openAppWith!!("omnesis://sign-in?code=c-2&state=s-1")
        runCurrent()
        assertTrue("code c-2" in gateway.calls)
        signIn.cancel()
    }

    @Test
    fun `a refused code of a sign-in that was left says nothing about the next one`() = runTest {
        gateway.records = listOf(page("loopback", otherWay = listOf("localhost")))
        started()
        signIn.openPage()
        val answered = CompletableDeferred<Unit>()
        gateway.whileSendingCode = { answered.await() }
        gateway.failures = mapOf("code" to GatewayException.ServerError(400, "{}"))
        bring(SignInReturn.Code("c-1", null))
        runCurrent()
        gateway.whileStarting = { gateway.records = listOf(page("page", signInPage)) }
        signIn.goAnotherWay()
        runCurrent()
        answered.complete(Unit)
        runCurrent()
        assertTrue("code c-1" in gateway.calls)
        assertNull(signIn.answerProblem)
        assertNull(signIn.note)
        signIn.cancel()
    }

    @Test
    fun `a sign-in that finished while another way was asked for is not started again`() = runTest {
        gateway.records = listOf(page("gateway", url = gatewayUrl, otherWay = listOf("localhost")))
        val run = started()
        gateway.records = listOf(Result.success(SignInRecord("completed", accountIds = listOf("me"))))
        gateway.whileReading = { signIn.goAnotherWay() }
        assertTrue(run.await() is SourceSignIn.Outcome.Finished)
        assertEquals(1, gateway.signInRequests.size)
        assertTrue(gateway.calls.none { it.startsWith("cancel") })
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
