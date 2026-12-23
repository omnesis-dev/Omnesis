// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.BackendAttestation
import dev.omnesis.android.transport.dto.ClaudeCodeBackendStatus
import dev.omnesis.android.transport.dto.CodexRuntimeUpdate
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.RemoteAccess
import dev.omnesis.android.transport.dto.StorageCleanupTarget
import dev.omnesis.android.transport.dto.StorageSnapshot
import dev.omnesis.android.transport.dto.SweepList
import dev.omnesis.android.transport.dto.TailscaleDevice
import dev.omnesis.android.transport.dto.TailscaleDeviceChange
import dev.omnesis.android.transport.settings.FakeSettingsGateway
import dev.omnesis.android.transport.settings.SweepDraft
import dev.omnesis.android.transport.settings.TailscaleDevicePhase
import dev.omnesis.android.transport.settings.pending
import dev.omnesis.android.transport.settings.phase
import dev.omnesis.android.transport.settings.reply
import dev.omnesis.android.transport.settings.sourceTotals
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class GatewaySettingsClientTest {
    private val gateway = FakeSettingsGateway()
    private val client = gateway.client
    private val cutoff = Instant.parse("2026-06-01T00:00:00Z")

    @After fun tearDown() = gateway.close()

    @Test fun each_change_sends_what_its_route_takes() = runTest {
        val storage = """{"pressure":{"state":"normal"}}"""
        gateway.on("PUT /admin/instructions", reply("""{"exists":true,"content":"Hi","updatedAt":1772442000000.25}"""))
        gateway.on("DELETE /admin/instructions", reply("""{"exists":false}"""))
        gateway.on("PATCH /admin/storage/policy", reply(storage))
        gateway.on("PATCH /admin/storage/retention", reply(storage))
        gateway.on("POST /admin/storage/trim/jobs", reply("{}"))
        gateway.on("POST /admin/storage/cleanup/jobs", reply("{}"))
        gateway.on("POST /admin/fleet/host-update", reply("""{"operation":{"targetVersion":"1.1.0","state":"queued"}}"""))
        gateway.on("POST /admin/index/rebuild", reply("{}"))
        gateway.on("GET /admin/telemetry", reply("""{"enabled":false}"""))
        gateway.on("PATCH /admin/config", reply("""{"config":{},"version":3}"""))
        gateway.on("PATCH /admin/remote-access", reply("{}"))
        gateway.on("PATCH /admin/tailscale/settings", reply("""{"enabled":true}"""))

        client.saveStandingInstructions("Hi", 1_772_442_000_000.5)
        assertEquals("""PUT /admin/instructions {"content":"Hi","expectedUpdatedAt":1.7724420000005E12}""", gateway.last)
        client.saveStandingInstructions("Hi", null)
        assertEquals("""PUT /admin/instructions {"content":"Hi","expectedUpdatedAt":null}""", gateway.last)
        client.deleteStandingInstructions(1_772_442_000_000.25)
        assertEquals("""DELETE /admin/instructions {"expectedUpdatedAt":1.77244200000025E12}""", gateway.last)
        client.setStorageLimit(null)
        assertEquals("""PATCH /admin/storage/policy {"maxBytes":null}""", gateway.last)
        client.setStorageRetention("notes:local", 30)
        assertEquals("""PATCH /admin/storage/retention {"sourceId":"notes:local","maxAgeDays":30}""", gateway.last)
        client.trimStorage("notes:local", cutoff)
        assertEquals(
            """POST /admin/storage/trim/jobs {"sourceId":"notes:local","before":"2026-06-01T00:00:00.000Z"}""", gateway.last,
        )
        client.startStorageCleanup(StorageCleanupTarget.BACKUPS, cutoff, keepNewest = true)
        assertEquals(
            """POST /admin/storage/cleanup/jobs {"target":"backups","before":"2026-06-01T00:00:00.000Z","keepNewest":true}""",
            gateway.last,
        )
        // The other kinds have no newest to keep, and the gateway refuses the field for them.
        client.startStorageCleanup(StorageCleanupTarget.BRAIN_TRANSCRIPTS, cutoff, keepNewest = true)
        assertEquals(
            """POST /admin/storage/cleanup/jobs {"target":"brain-transcripts","before":"2026-06-01T00:00:00.000Z"}""", gateway.last,
        )
        client.startHostUpdate("plan-1")
        assertEquals("""POST /admin/fleet/host-update {"planId":"plan-1"}""", gateway.last)
        client.rebuildSearchIndex(immediate = false)
        assertEquals("""POST /admin/index/rebuild {"mode":"graceful"}""", gateway.last)
        client.setInstallationStatistics(false)
        assertTrue("""PATCH /admin/config {"telemetry":{"enabled":false,"acknowledged":true}}""" in gateway.asked)
        client.setOwnAddress(null)
        assertEquals("""PATCH /admin/config {"gateway":{"publicBaseUrl":null}}""", gateway.last)
        client.setMcpReach("home", "on") { _, _ -> error("no confirmation was asked for") }
        assertEquals("""PATCH /admin/remote-access {"mcp":{"home":"on"}}""", gateway.last)
        client.changeTailscaleDevice(TailscaleDeviceChange.Name("omnesis-home")) { _, _ -> error("no confirmation was asked for") }
        assertEquals("""PATCH /admin/tailscale/settings {"deviceName":"omnesis-home"}""", gateway.last)
    }

    /** The gateway forgets a sweep's note on anniversaries when it is saved without it. */
    @Test fun saving_a_sweep_keeps_what_the_editor_does_not_show() = runTest {
        gateway.on("PUT /admin/brain/sweeps/weekly-review", reply("""{"items":[]}"""))
        val sweep = OmnesisJson.decodeFromString<SweepList.Sweep>(
            """{"id":"weekly-review","name":"Weekly review","enabled":true,"cadenceHours":168,"at":"09:30","anchorExplicit":false,
               "modified":true,"steeringPrompt":"Look back.","temporalAnnotationPrimeDays":14}""",
        )
        client.saveSweep(SweepDraft(sweep))
        assertEquals(
            """PUT /admin/brain/sweeps/weekly-review {"name":"Weekly review","cadenceHours":168,"at":null,"enabled":true,""" +
                """"steeringPrompt":"Look back.","temporalAnnotationPrimeDays":14.0}""",
            gateway.last,
        )
    }

    @Test fun a_gateway_without_a_route_says_so_rather_than_failing() = runTest {
        assertTrue(runCatching { client.storage() }.exceptionOrNull() is GatewayException.NotFound)
    }

    @Test fun answers_with_unknown_states_and_missing_fields_still_decode() {
        val storage = OmnesisJson.decodeFromString<StorageSnapshot>("""{"pressure":{"state":"frozen"},"future":1}""")
        assertFalse(storage.pending)
        assertTrue(storage.sourceTotals().isEmpty())
        val remote = OmnesisJson.decodeFromString<RemoteAccess>("""{"mcpAddresses":[{"id":"satellite","reach":"orbit"}]}""")
        assertEquals("orbit", remote.mcpAddresses?.first()?.reach)
        val device = OmnesisJson.decodeFromString<TailscaleDevice>("""{"enabled":true,"connection":"dreaming"}""")
        assertEquals(TailscaleDevicePhase.STARTING, device.phase)
        assertTrue(OmnesisJson.decodeFromString<CodexRuntimeUpdate>("""{"operation":{"state":"polishing"}}""").working)
        assertEquals("odd", OmnesisJson.decodeFromString<BackendAttestation>("""{"state":"odd"}""").state)
    }

    @Test fun claude_code_models_are_offered_for_the_roles_they_serve() {
        val status = OmnesisJson.decodeFromString<ClaudeCodeBackendStatus>(
            """{"type":"claude-code","installed":true,"status":"ok","loggedIn":true,"models":["opus","haiku"],
               "modelDetails":[{"id":"opus","name":"Opus"},{"id":"haiku","name":"Haiku"}],
               "modelRoles":{"opus":["agent","background-agent"],"haiku":["background-agent"]}}""",
        )
        assertEquals(ClaudeCodeBackendStatus.State.READY, status.state)
        assertEquals(listOf("opus"), status.modelsFor("agent").map { it.id })
        assertEquals(listOf("Opus", "Haiku"), status.modelsFor("background-agent").map { it.name })
        assertTrue(status.modelsFor("embedder").isEmpty())
    }

    @Test fun claude_code_says_what_is_missing() {
        fun state(json: String) = OmnesisJson.decodeFromString<ClaudeCodeBackendStatus>(json).state
        assertEquals(ClaudeCodeBackendStatus.State.NOT_INSTALLED, state("""{"installed":false,"status":"unreachable"}"""))
        assertEquals(ClaudeCodeBackendStatus.State.CHECKING, state("""{"status":"probing"}"""))
        assertEquals(
            ClaudeCodeBackendStatus.State.OUTDATED,
            state("""{"installed":true,"status":"unreachable","runtime":{"version":"1.0","supported":false}}"""),
        )
        assertEquals(ClaudeCodeBackendStatus.State.SIGNED_OUT, state("""{"installed":true,"status":"unreachable","loggedIn":false}"""))
        assertEquals(ClaudeCodeBackendStatus.State.UNAVAILABLE, state("""{"installed":true,"status":"unreachable","loggedIn":true}"""))
    }
}
