// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.ApprovalHookGrant
import dev.omnesis.android.transport.dto.ApprovalHookSettings
import dev.omnesis.android.transport.http.GatewayStepUpException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The approval hook: the consent it needs, the credential shown once, and a gateway that has none. */
@OptIn(ExperimentalCoroutinesApi::class)
class ApprovalHookViewModelTest {
    private val address = "https://approvals.example.org/hook"
    private val gateway = FakeHookGateway()

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() = Dispatchers.resetMain()

    private fun open() = ApprovalHookViewModel(gateway).also { it.load() }

    @Test fun turningItOnShowsTheCredentialUntilItIsSaved() {
        val vm = open()
        assertTrue(vm.state.value.editing)
        vm.change(vm.state.value.form.url(" $address ").publicKey("PEM"))
        assertFalse("the owner has not said the service is trusted", vm.state.value.canSubmit)
        vm.change(vm.state.value.form.copy(trusted = true))
        vm.save()
        assertEquals("save $address PEM", gateway.requests.last())
        assertEquals("credential-1", vm.state.value.credential)
        vm.load()
        assertEquals("a refresh keeps it", "credential-1", vm.state.value.credential)
        assertFalse(vm.state.value.toString().contains("credential-1"))
        vm.forgetCredential()
        assertNull(vm.state.value.credential)
        assertFalse(vm.state.value.editing)
    }

    @Test fun changingWhereDetailsGoTakesBackTheConsent() {
        val complete = ApprovalHookForm().url(address).signed(false).copy(trusted = true)
        assertTrue(complete.isComplete)
        assertFalse(complete.url("$address/next").trusted)
        assertFalse(complete.signed(true).trusted)
        assertFalse("only HTTPS", complete.url("http://approvals.example.org").copy(trusted = true).isComplete)
        assertFalse(complete.url("not an address").copy(trusted = true).isComplete)
    }

    @Test fun aRefreshNeverReplacesAFormBeingFilledIn() {
        val vm = open()
        vm.change(vm.state.value.form.url(address))
        vm.load()
        assertEquals(address, vm.state.value.form.url)
    }

    @Test fun closingThePasskeyPageChangesNothingAndIsNotAnError() {
        gateway.settings = ApprovalHookSettings(true, address, "PEM")
        val vm = open()
        gateway.refusal = GatewayStepUpException(GatewayStepUpException.Reason.CANCELLED)
        vm.rotate()
        assertNull(vm.state.value.notice)
        assertNull(vm.state.value.credential)
        assertTrue(vm.state.value.settings!!.enabled)
        assertFalse(vm.state.value.busy)
    }

    @Test fun turningItOffForgetsTheService() {
        gateway.settings = ApprovalHookSettings(true, address, null)
        val vm = open()
        assertFalse(vm.state.value.form.signed)
        vm.disable()
        assertEquals(ApprovalHookSettings(false), vm.state.value.settings)
        assertEquals(PolicyNotice(R.string.approval_hook_turned_off, failed = false), vm.state.value.notice)
    }

    @Test fun aGatewayWithoutHooksSaysSo() {
        gateway.readFailure = GatewayException.NotFound()
        val vm = open()
        assertTrue(vm.state.value.unsupported)
        assertNull(vm.state.value.error)
    }

    @Test fun refusalsAreExplained() {
        fun said(error: Throwable) = (approvalHookFailure(error) as PolicyMessage.Own).id
        assertEquals(R.string.approval_hook_locked, said(GatewayException.Forbidden("locked", "STEP_UP_UNAVAILABLE")))
        assertEquals(R.string.approval_hook_https_required, said(GatewayException.ServerError(400, "x", "HTTPS_REQUIRED")))
        assertEquals(
            PolicyMessage.Gateway("The key is not an Ed25519 public key."),
            approvalHookFailure(GatewayException.ServerError(400, "The key is not an Ed25519 public key.", "INVALID")),
        )
    }
}

private class FakeHookGateway : ApprovalHookGateway {
    var settings = ApprovalHookSettings(false)
    var refusal: Exception? = null
    var readFailure: Exception? = null
    val requests = mutableListOf<String>()

    private fun grant(): ApprovalHookGrant {
        refusal?.let { throw it }
        return ApprovalHookGrant(settings.enabled, settings.url, settings.publicKey, "credential-${requests.size}")
    }

    override suspend fun read(): ApprovalHookSettings = readFailure?.let { throw it } ?: settings
    override suspend fun save(url: String, publicKey: String?): ApprovalHookGrant {
        requests += "save $url $publicKey"
        settings = ApprovalHookSettings(true, url, publicKey)
        return grant()
    }
    override suspend fun rotate(): ApprovalHookGrant { requests += "rotate"; return grant() }
    override suspend fun disable() { settings = ApprovalHookSettings(false) }
}
