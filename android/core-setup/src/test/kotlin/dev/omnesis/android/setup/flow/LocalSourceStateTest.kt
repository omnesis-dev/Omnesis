// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.setup.flow

import dev.omnesis.android.transport.HostedSourceOptIn
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Unpairing then pairing again, as the session manager drives it: the record's
 * pairing markers around [LocalSourceState.unpaired] and [LocalSourceState.settle].
 */
class LocalSourceStateTest {
    /** One phone source: a persisted switch and choice, and whether its background work runs. */
    private class FakeSource(override val sourceId: String) : HostedSourceOptIn {
        var enabled = true
        var choice: String? = "sleep,vitals"
        var collecting = true

        override fun withdraw() {
            enabled = false
            collecting = false
        }

        override fun forget() {
            enabled = false
            choice = null
            collecting = false
        }

        override fun stopCollection() {
            collecting = false
        }

        override fun restartCollection() {
            if (enabled) collecting = true
        }
    }

    /** A source whose platform calls fail; the others must still be settled. */
    private class FailingSource(override val sourceId: String) : HostedSourceOptIn {
        override fun withdraw() = error("unavailable")

        override fun forget() = error("unavailable")

        override fun stopCollection() = error("unavailable")

        override fun restartCollection() = error("unavailable")
    }

    private val store = InMemorySetupKeyValueStore()
    private val record = PhoneSetupRecord(store)
    private val health = FakeSource("health-connect:local")
    private val photos = FakeSource("photos:local")
    private val optIns = listOf<HostedSourceOptIn>(FailingSource("call-log:local"), health, photos)
    private val state = LocalSourceState(record) { optIns }
    private var stepResets = 0

    /** A phone paired as `device-1` that finished setup with its sources on. */
    private fun pairedPhone() {
        record.claimLocalState("device-1")
        record.markCompleted("device-1")
    }

    /** A pairing exchange that landed on [deviceId], then the session that settles it. */
    private fun pairAgain(deviceId: String?) {
        record.beginPairing()
        state.settle(deviceId) { stepResets++ }
    }

    @Test
    fun unpairingStopsCollectionAndKeepsTheChoicesForTheDevice() {
        pairedPhone()

        state.unpaired()

        assertFalse(health.collecting)
        assertFalse(photos.collecting)
        assertTrue(health.enabled)
        assertEquals("sleep,vitals", health.choice)
        assertEquals("device-1", record.localStateDeviceId)
        assertEquals("device-1", record.completedForDeviceId.value)
    }

    @Test
    fun pairingTheSameDeviceAgainResumesWhatWasOn() {
        pairedPhone()
        photos.enabled = false
        photos.collecting = false
        state.unpaired()

        pairAgain("device-1")

        assertTrue(health.enabled)
        assertTrue("background work restarts for a source that is on", health.collecting)
        assertEquals("sleep,vitals", health.choice)
        assertFalse("a source that was off stays off", photos.collecting)
        assertEquals(0, stepResets)
        assertEquals("setup is not offered again", "device-1", record.completedForDeviceId.value)
        assertEquals("device-1", record.localStateDeviceId)
        assertFalse(record.pairingPending)
    }

    @Test
    fun pairingAnotherDeviceStartsClean() {
        pairedPhone()
        state.unpaired()

        pairAgain("device-2")

        assertFalse(health.enabled)
        assertNull(health.choice)
        assertFalse(health.collecting)
        assertFalse(photos.enabled)
        assertEquals(1, stepResets)
        assertNull("setup is offered again", record.completedForDeviceId.value)
        assertEquals("device-2", record.localStateDeviceId)
        assertFalse(record.pairingPending)
    }

    @Test
    fun aRepairNamingAnotherDeviceKeepsTheState() {
        pairedPhone()
        record.beginRepair()

        pairAgain("device-2")

        assertTrue(health.enabled)
        assertTrue(health.collecting)
        assertEquals(0, stepResets)
        assertEquals("device-2", record.localStateDeviceId)
        assertFalse(record.repairing)
    }

    @Test
    fun aSessionWithNoPairingUnderWayChangesNothing() {
        pairedPhone()
        state.unpaired()

        state.settle("device-2") { stepResets++ }

        assertTrue(health.enabled)
        assertFalse("only a pairing restarts collection", health.collecting)
        assertEquals("device-1", record.localStateDeviceId)
    }

    @Test
    fun anInstallPairedBeforeItsStateHadAnOwnerClaimsIt() {
        state.settle("device-1") { stepResets++ }

        assertTrue(health.enabled)
        assertEquals("device-1", record.localStateDeviceId)
        assertEquals(0, stepResets)
    }
}
