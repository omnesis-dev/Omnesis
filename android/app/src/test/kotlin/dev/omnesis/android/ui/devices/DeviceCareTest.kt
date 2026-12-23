// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import dev.omnesis.android.transport.dto.DeviceAgentAuthorization
import dev.omnesis.android.transport.dto.DeviceCorpusCredential
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.DeviceDoctorState
import dev.omnesis.android.transport.dto.DeviceEnrollmentRecord
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.DeviceRevocationImpact
import dev.omnesis.android.transport.dto.DeviceTlsTrust
import dev.omnesis.android.transport.dto.DeviceUpdateDisposition
import dev.omnesis.android.transport.dto.FleetUpdateOutcome
import dev.omnesis.android.transport.dto.FleetUpdateResponse
import dev.omnesis.android.transport.dto.ManagedInstallation
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What a device's card says about its build, its trust, its health and what revoking it stops. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DeviceCareTest {
    private val res = ApplicationProvider.getApplicationContext<Context>().resources
    private val studio = DeviceRecord(id = "studio", name = "studio-mac", kind = "collector", version = "0.9.0", online = true)

    private fun said(device: DeviceRecord) = deviceNotices(device).map { n -> n.title.text(res) to n.detail.map { it.text(res) } }

    @Test fun `a device an older gateway describes has nothing to say`() {
        assertEquals(emptyList<DeviceNotice>(), deviceNotices(studio))
        assertEquals(emptyList<DeviceRecord>(), updatableDevices(listOf(studio), "0.10.0"))
        assertFalse(revocationReview(studio).connections.isNotEmpty())
        assertTrue(revocationReview(studio).complete)
    }

    @Test fun `an update says where it stands and why it stopped`() {
        fun state(name: String, detail: String? = null) = said(studio.copy(updateState = name, updateDetail = detail, desiredVersion = "0.10.0"))
        assertEquals(listOf("Update to 0.10.0 is waiting for the device." to emptyList<String>()), state("pending"))
        assertEquals(listOf("Updating to 0.10.0…" to emptyList<String>()), state("dispatched"))
        assertEquals(listOf("Update failed." to listOf("No space left on the disk")), state("failed", "No space left on the disk"))
        assertEquals(emptyList<Any>(), state("installed"))
        assertEquals(emptyList<Any>(), state("teleporting"))
        val exact = studio.copy(updateState = "pending", desiredVersion = "commit:0123456789abcdef")
        assertEquals("Update to 0123456 is waiting for the device.", said(exact).single().first)
    }

    @Test fun `a build that cannot update itself gives the gateway's own reason`() {
        val refused = studio.copy(
            updateState = "unsupported",
            updateDisposition = DeviceUpdateDisposition("refused", "command-unsupported", "Run `omnesis update` on studio-mac."),
        )
        assertEquals(listOf("Update it on its own machine." to listOf("Run `omnesis update` on studio-mac.")), said(refused))
    }

    @Test fun `only what the gateway would command is offered an update, once its target is known`() {
        val behind = studio.copy(updateDisposition = DeviceUpdateDisposition("update"))
        val refused = studio.copy(id = "phone", updateDisposition = DeviceUpdateDisposition("refused", reason = "Update it from its store."))
        val all = listOf(behind, refused, behind.copy(id = "gone", revokedAt = 1))
        assertEquals(listOf(behind), updatableDevices(all, "0.10.0"))
        assertEquals(emptyList<DeviceRecord>(), updatableDevices(all, null))
    }

    @Test fun `an answer separates what was asked from what was refused`() {
        val answer = updateAnswer(
            FleetUpdateResponse(
                "0.10.0",
                listOf(
                    FleetUpdateOutcome("studio", "studio-mac", "dispatched"),
                    FleetUpdateOutcome("travel", "travel-laptop", "refused", "It never reported its version."),
                ),
            ),
        )
        assertFalse(answer.ok)
        assertEquals(
            listOf(
                "travel-laptop: It never reported its version.",
                "Update sent to studio-mac. The version on each device’s card changes once it has restarted.",
            ),
            answer.lines.map { it.text(res) },
        )
    }

    @Test fun `a certificate the device cannot follow is explained with its remedy`() {
        val pinned = studio.copy(
            tlsTrust = DeviceTlsTrust("pinned-renews", renewsAt = "2026-06-11T23:30:00Z", remedy = "Update it.", updateFollows = true),
        )
        val notice = deviceNotices(pinned).single()
        assertTrue(notice.updateResolves)
        assertEquals("Pinned certificate", notice.title.text(res))
        assertTrue(notice.detail.first().text(res).contains("Jun 11, 2026"))
        assertEquals("Update it.", notice.detail.last().text(res))
        val undated = studio.copy(tlsTrust = DeviceTlsTrust("stranded", rotatedAt = "soon"))
        assertTrue(deviceNotices(undated).single().detail.single().text(res).contains("soon"))
        assertEquals(emptyList<DeviceNotice>(), deviceNotices(studio.copy(tlsTrust = DeviceTlsTrust("follows"))))
    }

    @Test fun `a revoked device says only that it waits for repair`() {
        val revoked = studio.copy(
            revokedAt = 1, needsPairing = true, versionState = "unsupported",
            agentAuthorization = DeviceAgentAuthorization("needs-reauthorization"),
        )
        assertEquals(listOf("Needs re-pairing"), said(revoked).map { it.first })
        assertEquals(emptyList<DeviceNotice>(), deviceNotices(revoked.copy(needsPairing = false)))
    }

    @Test fun `a health check without a report never reads as healthy`() {
        fun line(state: DeviceDoctorState, online: Boolean? = null, detail: String? = null) =
            healthLine(DeviceDoctorEntry("studio", online = online, state = state, detail = detail))?.text(res)
        assertEquals("Pending — it will run when the collector reconnects.", line(DeviceDoctorState.Pending))
        assertEquals("Pending — waiting for the collector to begin.", line(DeviceDoctorState.Pending, online = true))
        assertEquals("The completed report is unavailable.", line(DeviceDoctorState.Complete))
        assertEquals("Too old to run it.", line(DeviceDoctorState.NotApplicable, detail = "Too old to run it."))
        assertEquals("Health checks failed.", line(DeviceDoctorState.Failed))
        assertNull(line(DeviceDoctorState.Unknown))
        assertFalse(DeviceDoctorEntry("studio", state = DeviceDoctorState.NotApplicable).canRun)
    }

    @Test fun `revoking an agent is bound to the connections the gateway named`() {
        val print = "a".repeat(64)
        val agent = studio.copy(kind = "agent")
        val named = agent.copy(
            revocationImpact = DeviceRevocationImpact(
                print,
                listOf(DeviceCorpusCredential("Northstar Agent", "Laptop"), DeviceCorpusCredential("Harbor", "Harbor")),
            ),
        )
        assertEquals(
            RevocationReview(listOf(StoppedConnection("Northstar Agent", "Laptop"), StoppedConnection("Harbor", null)), true, print),
            revocationReview(named),
        )
        assertEquals(RevocationReview(emptyList(), false, null), revocationReview(agent))
        assertNull(revocationReview(agent.copy(revocationImpact = DeviceRevocationImpact("short", emptyList()))).fingerprint)
    }

    @Test fun `a sign-in is offered only when the gateway named it`() {
        assertEquals("s1", trustedSignIn(DeviceEnrollmentRecord(signIn = "passkey", signInId = "s1"))?.id)
        assertNull(trustedSignIn(DeviceEnrollmentRecord(signIn = "passkey")))
        assertNull(trustedSignIn(DeviceEnrollmentRecord(signIn = "telepathy", signInId = "s1")))
        assertNull(trustedSignIn(null))
    }

    @Test fun `a device another program depends on cannot be revoked, only forgotten`() {
        fun menu(device: DeviceRecord) = DeviceActions.menu(device, isThis = false, canUpdate = true, keptPaired = true)
        assertEquals(DeviceMenuItem(DeviceAction.Update), menu(studio).first())
        assertEquals(DeviceMenuItem(DeviceAction.Revoke, enabled = false), menu(studio).last())
        assertEquals(DeviceMenuItem(DeviceAction.Forget), menu(studio.copy(revokedAt = 1)).last())
        assertEquals("Managed by Northstar — change it there.", managedReason(ManagedInstallation(by = "Northstar")).text(res))
    }
}
