// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.SelfCandidate
import java.io.IOException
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

@OptIn(ExperimentalCoroutinesApi::class)
class SelfCandidateViewModelTest {
    @Before fun setUp() { Dispatchers.setMain(UnconfinedTestDispatcher()) }
    @After fun tearDown() { Dispatchers.resetMain() }

    private class Gateway(
        var offer: () -> SelfCandidate? = { SelfCandidate("maya.reeves@example.com") },
        var onChoose: () -> Unit = {},
    ) : SelfCandidateGateway {
        val dismissed = mutableSetOf<String>()
        val chosen = mutableListOf<String>()
        override suspend fun candidate() = offer()
        override suspend fun choose(email: String) { onChoose(); chosen += email }
        override fun isDismissed(email: String) = email in dismissed
        override fun dismiss(email: String) { dismissed += email }
    }

    @Test
    fun accepting_records_the_address_and_confirms_it() {
        val gateway = Gateway()
        val vm = SelfCandidateViewModel(gateway)
        assertEquals("maya.reeves@example.com", vm.state.value.candidate?.email)
        var saved = false
        vm.accept { saved = true }
        assertTrue(saved)
        assertEquals(listOf("maya.reeves@example.com"), gateway.chosen)
        assertEquals("maya.reeves@example.com", vm.state.value.savedEmail)
        vm.dismiss()
        assertEquals(SelfCandidateState(), vm.state.value)
        assertTrue("closing the confirmation refuses nothing", gateway.dismissed.isEmpty())
    }

    @Test
    fun a_refused_offer_stays_away_but_another_address_is_offered() {
        val gateway = Gateway()
        val vm = SelfCandidateViewModel(gateway)
        vm.dismiss()
        vm.load()
        assertNull(vm.state.value.candidate)
        gateway.offer = { SelfCandidate("maya@example.org") }
        vm.load()
        assertEquals("maya@example.org", vm.state.value.candidate?.email)
    }

    @Test
    fun a_failed_choice_keeps_the_offer_and_never_claims_success() {
        for (error in listOf(
            GatewayException.NotFound(),
            GatewayException.ServerError(409, "This setting is managed for this gateway.", "MANAGED_SETTING"),
        )) {
            val vm = SelfCandidateViewModel(Gateway(onChoose = { throw error }))
            vm.accept { throw AssertionError("not saved") }
            assertEquals(error, vm.state.value.error)
            assertEquals("maya.reeves@example.com", vm.state.value.candidate?.email)
            assertNull(vm.state.value.savedEmail)
            assertFalse(vm.state.value.saving)
        }
    }

    @Test
    fun a_gateway_that_cannot_offer_shows_nothing() {
        for (error in listOf(GatewayException.NotFound(), GatewayException.Forbidden(), IOException("offline"))) {
            assertEquals(SelfCandidateState(), SelfCandidateViewModel(Gateway(offer = { throw error })).state.value)
        }
        assertEquals(SelfCandidateState(), SelfCandidateViewModel(Gateway(offer = { null })).state.value)
    }
}
