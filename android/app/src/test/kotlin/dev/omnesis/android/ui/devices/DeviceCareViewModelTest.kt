// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.DeviceDoctorState
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.DeviceRevocationImpact
import dev.omnesis.android.transport.dto.FleetUpdateOutcome
import dev.omnesis.android.transport.dto.FleetUpdateResponse
import dev.omnesis.android.transport.dto.ManagedInstallation
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DeviceCareViewModelTest {
    private val dispatcher = StandardTestDispatcher()

    @Before fun setup() = Dispatchers.setMain(dispatcher)
    @After fun cleanup() = Dispatchers.resetMain()

    private class Gateway : DeviceCareGateway {
        var missing = false
        var revokeFailure: Exception? = null
        var trustFailure: Exception? = null
        var outcome = FleetUpdateOutcome("studio", "studio-mac", "dispatched")
        var overlapping: CompletableDeferred<List<DeviceDoctorEntry>>? = null
        val calls = mutableListOf<String>()

        private fun <T> serve(value: T): T = if (missing) throw GatewayException.NotFound() else value

        override suspend fun updateTarget() = serve("0.10.0")
        override suspend fun requestUpdate(deviceIds: List<String>): FleetUpdateResponse {
            calls += "update $deviceIds"
            return serve(FleetUpdateResponse("0.10.0", listOf(outcome)))
        }
        override suspend fun health() = overlapping?.await() ?: serve(listOf(DeviceDoctorEntry("studio", state = DeviceDoctorState.Complete)))
        override suspend fun runHealth(deviceIds: List<String>?): List<DeviceDoctorEntry> {
            calls += "health $deviceIds"
            return serve(listOf(DeviceDoctorEntry("studio", state = DeviceDoctorState.Running)))
        }
        override suspend fun managed(): ManagedInstallation? = serve(null)
        override suspend fun revoke(deviceId: String, impactFingerprint: String?) {
            calls += "revoke $deviceId $impactFingerprint"
            revokeFailure?.let { throw it }
        }
        override suspend fun stopTrusting(signInId: String) {
            calls += "stop $signInId"
            trustFailure?.let { throw it }
        }
        override suspend fun withdrawRelay(deviceId: String) {
            calls += "withdraw $deviceId"
        }
    }

    private val gateway = Gateway()
    private val studio = DeviceRecord(id = "studio", name = "studio-mac", kind = "collector")
    private var changes = 0

    @Test fun `a gateway without these routes offers nothing`() = runTest(dispatcher) {
        gateway.missing = true
        val vm = DeviceCareViewModel(gateway)
        vm.refresh()
        runCurrent()
        assertEquals(DeviceCareUi(), vm.state.value)
    }

    @Test fun `a read that overlapped a new check does not bring back the old report`() = runTest(dispatcher) {
        val vm = DeviceCareViewModel(gateway)
        val old = CompletableDeferred<List<DeviceDoctorEntry>>().also { gateway.overlapping = it }
        vm.refreshHealth()
        runCurrent()
        vm.runHealth("studio")
        runCurrent()
        old.complete(listOf(DeviceDoctorEntry("studio", state = DeviceDoctorState.Complete)))
        runCurrent()
        assertEquals(DeviceDoctorState.Running, vm.state.value.health?.get("studio")?.state)
        assertFalse(vm.state.value.asking)
        assertEquals(listOf("health [studio]"), gateway.calls)
    }

    @Test fun `a check that cannot be asked for says why on the device`() = runTest(dispatcher) {
        val vm = DeviceCareViewModel(gateway)
        gateway.missing = true
        vm.runHealth("studio")
        runCurrent()
        assertEquals("studio", vm.state.value.notice?.deviceId)
        assertFalse(vm.state.value.notice!!.ok)
        assertFalse(vm.state.value.asking)
    }

    @Test fun `an update is asked for, never announced as done`() = runTest(dispatcher) {
        val vm = DeviceCareViewModel(gateway)
        vm.update(listOf(studio)) { changes++ }
        runCurrent()
        assertEquals(listOf(words(R.string.device_care_update_asked, "studio-mac")), vm.state.value.notice?.lines)
        gateway.outcome = FleetUpdateOutcome("studio", "studio-mac", "refused", "It is current.")
        vm.update(listOf(studio)) { changes++ }
        runCurrent()
        assertEquals(DeviceCareNotice(false, listOf(DeviceText.Said("studio-mac: It is current.")), "studio"), vm.state.value.notice)
        assertEquals(2, changes)
    }

    @Test fun `a revoke carries the review, and asks for a new one when it moved`() = runTest(dispatcher) {
        val print = "b".repeat(64)
        val agent = studio.copy(kind = "agent", revocationImpact = DeviceRevocationImpact(print, emptyList()))
        val vm = DeviceCareViewModel(gateway)
        gateway.revokeFailure = GatewayException.ServerError(409, "changed", "DEVICE_REVOCATION_IMPACT_CHANGED")
        vm.revoke(agent, TrustedSignIn("s1", R.string.device_care_sign_in_passkey)) { changes++ }
        runCurrent()
        assertEquals(listOf("revoke studio $print"), gateway.calls)
        assertEquals(DeviceCareNotice(false, listOf(words(R.string.device_care_revoke_changed)), "studio"), vm.state.value.notice)
        assertEquals(1, changes)
    }

    @Test fun `a revoked device whose sign-in is still trusted is not called done`() = runTest(dispatcher) {
        val vm = DeviceCareViewModel(gateway)
        gateway.trustFailure = GatewayException.ServerError(500, "boom")
        vm.revoke(studio, TrustedSignIn("s1", R.string.device_care_sign_in_passkey)) { changes++ }
        runCurrent()
        assertEquals(listOf("revoke studio null", "stop s1"), gateway.calls)
        val notice = vm.state.value.notice!!
        assertFalse(notice.ok)
        assertEquals(R.string.device_care_revoke_still_trusts, (notice.lines.single() as DeviceText.Words).id)
        gateway.trustFailure = null
        vm.revoke(studio, null) { changes++ }
        runCurrent()
        assertTrue(vm.state.value.notice!!.ok)
        assertNull(vm.state.value.notice!!.deviceId)
    }

    @Test fun `withdrawing relay access re-reads the device`() = runTest(dispatcher) {
        val vm = DeviceCareViewModel(gateway)
        vm.withdrawRelay(studio) { changes++ }
        runCurrent()
        assertEquals(listOf("withdraw studio"), gateway.calls)
        assertEquals(1, changes)
    }
}
