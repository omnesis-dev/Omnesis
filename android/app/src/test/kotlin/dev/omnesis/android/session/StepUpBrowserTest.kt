// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.session

import android.net.Uri
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.http.GatewayStepUpException
import dev.omnesis.android.ui.privacy.watchApprovalErrorMessage
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StepUpBrowserTest {
    private val opened = mutableListOf<Uri>()
    private val browser = StepUpBrowser { opened += it; true }
    private val page = "https://gateway.example.com/portal/step-up#ceremony-1"

    private suspend fun failure(block: suspend () -> Unit): GatewayStepUpException.Reason? = try {
        block()
        null
    } catch (error: GatewayStepUpException) {
        error.reason
    }

    @Test
    fun the_pages_return_address_ends_the_wait() = runTest {
        val wait = async(start = CoroutineStart.UNDISPATCHED) { browser.confirm(page, "omnesis-step-up") }
        assertEquals(listOf(Uri.parse(page)), opened)
        browser.hostPaused()
        assertTrue(browser.returned("omnesis-step-up://done?ceremony=ceremony-1"))
        browser.hostResumed()
        assertEquals("omnesis-step-up://done?ceremony=ceremony-1", wait.await())
    }

    @Test
    fun coming_back_without_the_return_address_cancels() = runTest {
        val wait = async(start = CoroutineStart.UNDISPATCHED) { failure { browser.confirm(page, "omnesis-step-up") } }
        browser.hostPaused()
        browser.hostResumed()
        assertEquals(GatewayStepUpException.Reason.CANCELLED, wait.await())
    }

    @Test
    fun a_resume_before_the_page_showed_does_not_cancel() = runTest {
        val wait = async(start = CoroutineStart.UNDISPATCHED) { browser.confirm(page, "omnesis-step-up") }
        browser.hostResumed()
        assertTrue(wait.isActive)
        browser.returned("omnesis-step-up://done?ceremony=ceremony-1")
        assertEquals("omnesis-step-up://done?ceremony=ceremony-1", wait.await())
    }

    @Test
    fun another_address_or_nobody_waiting_is_ignored() {
        assertFalse(browser.returned("omnesis-step-up://done?ceremony=nobody-waits"))
        assertFalse(browser.returned("https://gateway.example.com/done?ceremony=x"))
    }

    @Test
    fun no_browser_is_an_unexpected_failure() = runTest {
        val none = StepUpBrowser { false }
        assertEquals(GatewayStepUpException.Reason.UNEXPECTED, failure { none.confirm(page, "omnesis-step-up") })
    }

    @Test
    fun closing_the_page_says_nothing_and_every_other_failure_says_what_to_do() {
        assertNull(watchApprovalErrorMessage(GatewayStepUpException(GatewayStepUpException.Reason.CANCELLED)))
        assertEquals(
            "Your passkey didn't confirm this change. Try again.",
            watchApprovalErrorMessage(GatewayStepUpException(GatewayStepUpException.Reason.NOT_CONFIRMED)),
        )
        assertTrue(
            watchApprovalErrorMessage(GatewayStepUpException(GatewayStepUpException.Reason.UNAVAILABLE))!!
                .startsWith("Security lock is on."),
        )
        assertEquals(
            "Confirm it's you. This change needs your fingerprint on your gateway's page.",
            watchApprovalErrorMessage(GatewayException.ServerError(428, "", code = "STEP_UP_REQUIRED")),
        )
        assertEquals(
            "The request could not be resolved. Refresh and try again.",
            watchApprovalErrorMessage(IllegalStateException("fictional")),
        )
    }
}
