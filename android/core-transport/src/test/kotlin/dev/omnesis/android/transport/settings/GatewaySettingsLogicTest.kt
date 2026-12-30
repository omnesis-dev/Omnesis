// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.dto.HostTailscale
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.RemoteAccess
import dev.omnesis.android.transport.dto.StorageCleanupTarget
import dev.omnesis.android.transport.dto.StorageSnapshot
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.util.Locale

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class GatewaySettingsLogicTest {
    @Test fun a_source_totals_its_documents_and_its_share_of_the_index() {
        val value = OmnesisJson.decodeFromString<StorageSnapshot>(
            """{"physical":{"totalBytes":900,"stores":[{"id":"backups","bytes":1},{"id":"transcripts","bytes":2}]},
             "logical":{"sources":[
               {"sourceId":"notes:local","payloadBytes":100,"months":[{"month":"2026-01","payloadBytes":60},{"month":"undated","payloadBytes":40}]},
               {"sourceId":"mail:maya","payloadBytes":300,"months":[{"month":"2026-02","payloadBytes":300}]}]},
             "index":{"lexicalBytes":100,"sources":[
               {"sourceId":"notes:local","month":"2026-01","textBytes":30,"embeddingBytes":10},
               {"sourceId":"mail:maya","month":"2026-02","textBytes":10,"embeddingBytes":10}]},
             "pressure":{"state":"normal"},
             "retention":[{"sourceId":"files:old","maxAgeDays":90}],
             "trimJobs":[{"id":"t1","sourceId":"notes:local","state":"completed","updatedAt":1},
                         {"id":"t2","sourceId":"notes:local","state":"cancelled","updatedAt":2}],
             "cleanupJobs":[{"id":"c1","target":"backups","state":"failed","hasPendingRemoval":true}]}""",
        )
        val totals = value.sourceTotals()
        assertEquals(listOf("mail:maya", "notes:local", "files:old"), totals.map { it.id })
        assertEquals(listOf(345L, 215L, 0L), totals.map { it.bytes })
        assertEquals(listOf("2026-01"), totals[1].months.map { it.month })
        assertEquals(175L, totals[1].estimateBefore(Instant.parse("2026-03-15T00:00:00Z")))
        assertEquals(90, value.retentionDays("files:old"))
        assertEquals(listOf("t2"), value.visibleTrims("notes:local").map { it.id })
        assertEquals(listOf(StorageCleanupTarget.BACKUPS, StorageCleanupTarget.BRAIN_TRANSCRIPTS), value.cleanupTargets())
        assertTrue("a clean-up the gateway retries is still under way", value.pending)
    }

    private fun advice(state: String, reasons: String, vararg toFree: Long?) = OmnesisJson.decodeFromString<StorageSnapshot>(
        """{"pressure":{"state":"$state","reasons":[$reasons],"volumes":[${
            toFree.joinToString { """{"totalBytes":100,"availableBytes":4${it?.let { bytes -> ""","bytesToFree":$bytes""" }.orEmpty()}}""" }
        }]}}""",
    ).pressure.advice()

    @Test fun paused_growth_says_what_resumes_it() {
        assertEquals(listOf(StorageAdvice.Limit, StorageAdvice.ResumesItself), advice("blocked", """"quota"""", null))
        assertEquals(listOf(StorageAdvice.FreeDisk(30, null), StorageAdvice.ResumesItself), advice("blocked", """"disk-used"""", 30))
        assertEquals(
            listOf(StorageAdvice.Limit, StorageAdvice.FreeDisk(30, 2), StorageAdvice.ResumesItself),
            advice("blocked", """"quota","disk-reserve"""", null, 30),
        )
        assertEquals(listOf(StorageAdvice.ResumesItself), advice("blocked", """"measurement"""", null))
        assertEquals(emptyList<StorageAdvice>(), advice("warning", """"disk-used"""", null))
    }

    @Test fun an_older_gateway_that_does_not_say_how_much_to_free_gets_the_general_advice() {
        assertEquals(listOf(StorageAdvice.FreeSpaceOrRaiseLimit), advice("blocked", """"disk-used"""", null))
        assertEquals(listOf(StorageAdvice.FreeSpaceOrRaiseLimit), advice("blocked", """"quota","disk-used"""", null))
    }

    @Test fun a_limit_is_read_in_the_owners_number_format() {
        assertEquals(1_500_000_000L, storageLimitBytes("1,5", Locale.FRANCE))
        assertEquals("1,5", storageLimitText(1_500_000_000L, Locale.FRANCE))
        for (text in listOf("0", "-1", "lots", "")) assertNull(text, storageLimitBytes(text, Locale.US))
    }

    @Test fun a_sweep_needs_an_id_and_a_prompt() {
        assertEquals(SweepDraft.Problem.ID, SweepDraft().problem)
        val named = SweepDraft(id = SweepDraft.suggestedId("Révision du budget, Q4"))
        assertEquals("revision-du-budget-q4", named.id)
        assertEquals(SweepDraft.Problem.PROMPT, named.problem)
        assertNull(named.copy(steeringPrompt = "Look for unpaid invoices.").problem)
    }

    @Test fun a_phone_knows_when_a_change_would_cut_it_off() {
        val phone = PhoneRoute("https://Gateway.tail0a1b2c.ts.net:7600")
        assertTrue(phone.uses("https://gateway.tail0a1b2c.ts.net"))
        assertTrue(phone.uses("gateway.tail0a1b2c.ts.net."))
        assertFalse(phone.uses("https://omnesis.example.org"))
        assertFalse(phone.uses(null))
        assertFalse(PhoneRoute(null).uses("https://omnesis.example.org"))
    }

    @Test fun one_answer_for_new_devices_over_both_ways_in() {
        assertNull(NewDevicePolicy(null, null).answer)
        assertEquals(NewDeviceAnswer.ASK, NewDevicePolicy("ask", null).answer)
        assertEquals(NewDeviceAnswer.SPLIT, NewDevicePolicy("ask", "automatic").answer)
        assertEquals(NewDeviceAnswer.CODE, NewDevicePolicy(null, "off").answer)
        assertFalse(NewDeviceAnswer.CODE in NewDevicePolicy("ask", null).choices)
    }

    @Test fun mcp_endpoints_name_the_server_once() {
        val row = OmnesisJson.decodeFromString<RemoteAccess.McpAddress>(
            """{"id":"home","reach":"on","urls":["https://192.0.2.4:7600/"]}""",
        )
        assertEquals(listOf("https://192.0.2.4:7600/mcp"), row.endpoints)
        assertFalse(row.namesPort)
    }

    /** The public address that was Tailscale's own goes with it; an address of the owner's stays. */
    @Test fun stopping_the_hosts_tailscale_drops_only_its_own_public_address() = runTest {
        for ((configured, clears) in listOf("https://mac.tail0a1b2c.ts.net" to true, "https://omnesis.example.org" to false)) {
            FakeSettingsGateway().use { gateway ->
                val remote = """{"publicBaseUrl":{"configured":"$configured"}}"""
                gateway.on("POST /admin/remote-access/host-tailscale/unpublish", reply("""{"ok":true}"""))
                gateway.on("GET /admin/remote-access", reply(remote))
                gateway.on("PATCH /admin/config", reply("{}"))
                val known = Connectivity(
                    OmnesisJson.decodeFromString(remote),
                    host = HostTailscale(state = "available", url = "https://mac.tail0a1b2c.ts.net"),
                )
                Connectivity.stopHost(gateway.client, known)
                assertEquals(configured, clears, gateway.asked.any { it.startsWith("PATCH") })
            }
        }
    }

    /** What a gateway of an earlier release lacks is left out; the rest of the page still loads. */
    @Test fun connectivity_loads_without_the_parts_a_gateway_does_not_have() = runTest {
        FakeSettingsGateway().use { gateway ->
            gateway.on("GET /admin/remote-access", reply("""{"first":"relay"}"""))
            val value = Connectivity.read(gateway.client)
            assertEquals("relay", value.remote.first)
            assertNull(value.relay)
            assertNull(value.tailscale)
            assertNull(value.host)
            assertFalse(gateway.asked.any { it.contains("/admin/tailscale") })
        }
    }

    @Test fun a_read_that_began_before_a_change_never_replaces_its_result() = runTest {
        val resource = GatewaySettingsResource<String>()
        val slow = CompletableDeferred<String>()
        val read = async { resource.load { slow.await() } }
        runCurrent()
        assertTrue(resource.perform("change") { "new" })
        slow.complete("old")
        read.await()
        assertEquals("new", resource.state.value.value)
        assertFalse(resource.perform("change") { error("refused") })
        assertEquals("new", resource.state.value.value)
        assertNotNull(resource.state.value.failure)
        assertNull(resource.state.value.busy)
    }
}
