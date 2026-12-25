// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.HistoryImportEvent
import dev.omnesis.android.transport.client.HistoryImportEventSource
import dev.omnesis.android.transport.client.cancelHistoryImport
import dev.omnesis.android.transport.client.excludeWebDomain
import dev.omnesis.android.transport.client.fleetDoctor
import dev.omnesis.android.transport.client.fleetUpdateTarget
import dev.omnesis.android.transport.client.includeWebDomain
import dev.omnesis.android.transport.client.pauseWebCapture
import dev.omnesis.android.transport.client.requestFleetUpdate
import dev.omnesis.android.transport.client.resumeWebCapture
import dev.omnesis.android.transport.client.resyncSourceMember
import dev.omnesis.android.transport.client.revokeReviewedDevice
import dev.omnesis.android.transport.client.runFleetDoctor
import dev.omnesis.android.transport.client.setWebScreenshots
import dev.omnesis.android.transport.client.sourceWatermark
import dev.omnesis.android.transport.client.startHistoryImport
import dev.omnesis.android.transport.client.stopTrustingSignIn
import dev.omnesis.android.transport.client.webCapturePolicy
import dev.omnesis.android.transport.client.withdrawRelayPushConsent
import dev.omnesis.android.transport.dto.DeviceDoctorState
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.sourcesetup.AddSourceRequest
import dev.omnesis.android.transport.sourcesetup.SourceSetupClient
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Looking after sources and the devices that host them, against a live gateway. */
class SourceAdminLiveE2ETest {
    private lateinit var live: LiveGateway
    private lateinit var admin: AdminClient
    private lateinit var setup: SourceSetupClient

    @Before
    fun setUp() {
        live = LiveGateway.open()
        admin = AdminClient(live.http)
        setup = SourceSetupClient(live.http)
    }

    /** Runs [block] with an invented folder both computers host, and removes it again. */
    private suspend fun withSharedFolder(block: suspend (sourceId: String) -> Unit) {
        // The account the second computer finds in its own folders, which joining checks.
        val account = "notes"
        val study = live.fixture.studyDeviceId
        val id = setup.addSource(
            AddSourceRequest(study, "example-folder", listOf(account), params = mapOf("folder" to "/srv/$account")),
        ).single()
        try {
            setup.joinSource(id, live.fixture.hallDeviceId, mapOf("folder" to "/home/hall/$account"))
            block(id)
        } finally {
            admin.removeSourceCompletely(id)
        }
    }

    @Test
    fun aSourceIsSyncedAndOneOfItsDevicesReadsAgain() = runBlocking<Unit> {
        withSharedFolder { id ->
            val hall = live.fixture.hallDeviceId
            val synced = admin.syncSource(id)
            assertTrue(synced.toString(), synced.results.orEmpty().any { it.ok } || synced.result != null)
            val outcome = admin.resyncSourceMember(id, hall, ResyncMode.IN_PLACE)
            assertEquals("in-place", outcome.mode)
            assertEquals(listOf(hall), outcome.deviceIds)
            assertNull(admin.sourceWatermark(id))
        }
        Unit
    }

    @Test
    fun aSourceSaysHowFarItHasRead() = runBlocking<Unit> {
        val marks = admin.sources().mapNotNull { admin.sourceWatermark(it.id) }
        assertTrue(marks.all { it.sourceId.isNotBlank() && it.guarantee.isNotBlank() })
    }

    @Test
    fun olderHistoryIsImportedOnceAndCanBeStopped() = runBlocking<Unit> {
        withSharedFolder { id ->
            val spec = admin.descriptors().single { it.typeId == "example-folder" }.historyImport!!
            assertEquals("Import older notes", spec.label)
            val values = mapOf("archive" to "/srv/archive")
            assertTrue(spec.isComplete(values))
            val events = HistoryImportEventSource(live.client, live.url, live.token)
            val started = admin.startHistoryImport(id, spec.submission(values))
            assertEquals(live.fixture.studyDeviceId, started.deviceId)
            val seen = events.follow(id, started.flowId).toList()
            assertTrue(seen.toString(), seen.any { it is HistoryImportEvent.Progress })
            assertEquals(HistoryImportEvent.Finished(ok = true, imported = 2, merged = 1, skipped = 0, error = null), seen.last())

            val slow = admin.startHistoryImport(id, mapOf("archive" to "/slow"))
            admin.cancelHistoryImport(id, slow.flowId)
            assertFalse((events.follow(id, slow.flowId).toList().last() as HistoryImportEvent.Finished).ok)
        }
        Unit
    }

    @Test
    fun webCaptureIsPausedAndADomainLeftOut() = runBlocking<Unit> {
        val before = admin.webCapturePolicy()
        assertNull(before.pause)
        val until = System.currentTimeMillis() + 3_600_000
        assertEquals(until, admin.pauseWebCapture(until).pause?.until)
        val openEnded = admin.pauseWebCapture(null)
        assertNotNull(openEnded.pause)
        assertNull(openEnded.pause?.until)
        assertNull(admin.resumeWebCapture().pause)

        val excluded = admin.excludeWebDomain("private.example.com", purge = true)
        assertTrue("private.example.com" in excluded.policy.excludedDomains)
        assertEquals(0, excluded.purged)
        assertFalse("private.example.com" in admin.includeWebDomain("private.example.com").excludedDomains)
        val shots = before.screenshots!!.enabled
        assertEquals(!shots, admin.setWebScreenshots(!shots).screenshots?.enabled)
        assertEquals(before, admin.setWebScreenshots(shots))
    }

    @Test
    fun aComputerIsExaminedAndSaysItIsUpToDate() = runBlocking<Unit> {
        val hall = live.fixture.hallDeviceId
        admin.runFleetDoctor(listOf(hall))
        val examined = eventually("the examination", { admin.fleetDoctor().single { it.deviceId == hall } }) {
            it.state == DeviceDoctorState.Complete
        }
        assertEquals("hall computer", examined.name)
        assertEquals(1, examined.report?.summary?.warnings)
        assertEquals("Disk space is getting low", examined.report?.checks?.single()?.message)

        val target = admin.fleetUpdateTarget().targetVersion
        assertTrue(target.isNotBlank())
        val asked = admin.requestFleetUpdate(listOf(hall))
        assertEquals(target, asked.targetVersion)
        assertEquals("current", asked.devices.single().state)
        assertFalse(asked.devices.single().declined)
        assertTrue(asked.devices.single().detail.orEmpty().isNotBlank())
        val device = admin.devices().single { it.id == hall }
        assertEquals("current", device.updateDisposition?.kind)
    }

    @Test
    fun aDeviceIsRevokedAsItWasReviewed() = runBlocking<Unit> {
        val spare = live.fixture.hallDeviceId
        admin.withdrawRelayPushConsent(spare)
        // The device changed since it was reviewed, so nothing is revoked.
        assertEquals(409, failure<GatewayException.ServerError> { admin.revokeReviewedDevice(spare, "0".repeat(64)) }.status)
        assertNull(admin.devices().single { it.id == spare }.revokedAt)
        // A gateway that is not linked to an account has no sign-in to stop trusting.
        assertEquals(409, failure<GatewayException.ServerError> { admin.stopTrustingSignIn("missing") }.status)
    }
}
