// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.StorageCleanupTarget
import dev.omnesis.android.transport.settings.SweepDraft
import dev.omnesis.android.transport.settings.cleanupTargets
import dev.omnesis.android.transport.settings.retentionDays
import dev.omnesis.android.transport.settings.sourceTotals
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Instant

/** The gateway's own settings, against a live gateway. */
class GatewaySettingsLiveE2ETest {
    private lateinit var live: LiveGateway
    private lateinit var settings: GatewaySettingsClient

    @Before
    fun setUp() {
        live = LiveGateway.open()
        settings = GatewaySettingsClient(live.http)
    }

    @Test
    fun standingInstructionsKeepTheirVersion() = runBlocking<Unit> {
        val none = settings.standingInstructions()
        assertFalse(none.exists)
        assertNull(none.updatedAt)
        assertTrue(none.maxBytes!! > 0)
        settings.saveStandingInstructions("Answer in French.", expectedUpdatedAt = null)
        val first = settings.standingInstructions()
        assertEquals("Answer in French.", first.content?.trim())
        settings.saveStandingInstructions("Answer in Italian.", first.updatedAt)
        val second = settings.standingInstructions()
        assertEquals("Answer in Italian.", second.content?.trim())
        val stale = failure<GatewayException.ServerError> {
            settings.saveStandingInstructions("Answer in Spanish.", expectedUpdatedAt = 1.0)
        }
        assertEquals(409, stale.status)
        assertEquals("Answer in Italian.", settings.standingInstructions().content?.trim())
        settings.deleteStandingInstructions(second.updatedAt)
        assertFalse(settings.standingInstructions().exists)
    }

    @Test
    fun storageIsMeasuredLimitedAndCleaned() = runBlocking<Unit> {
        settings.measureStorage()
        val measured = eventually("the storage totals", settings::storage) { it.logical?.sources?.isNotEmpty() == true }
        assertTrue(measured.physical!!.totalBytes!! > 0)
        assertTrue(measured.physical!!.stores!!.all { it.id.isNotBlank() && it.bytes != null })
        assertTrue(measured.pressure.volumes!!.all { it.totalBytes > 0 && it.usedShare in 0f..1f })
        assertTrue(measured.cleanupTargets().isNotEmpty())
        val source = measured.sourceTotals().first { it.id.startsWith("gmail:") }
        assertTrue(source.bytes > 0 && source.months.isNotEmpty())

        val limit = 500_000_000_000L
        assertEquals(limit, settings.setStorageLimit(limit).policy?.maxBytes)
        assertNull(settings.setStorageLimit(null).policy?.maxBytes)
        assertEquals(36_000, settings.setStorageRetention(source.id, 36_000).retentionDays(source.id))
        assertNull(settings.setStorageRetention(source.id, null).retentionDays(source.id))

        val longAgo = Instant.parse("2001-01-01T00:00:00Z")
        settings.trimStorage(source.id, longAgo)
        val trimmed = eventually("the trim", settings::storage) { snapshot ->
            snapshot.trimJobs.orEmpty().any { it.sourceId == source.id && !it.active }
        }
        assertEquals(0, trimmed.trimJobs!!.first { it.sourceId == source.id }.deleted)
        settings.startStorageCleanup(StorageCleanupTarget.CONVERSATIONS, longAgo, keepNewest = false)
        val cleaned = eventually("the cleanup", settings::storage) { snapshot ->
            snapshot.cleanupJobs.orEmpty().any { it.target == "conversations" && !it.active }
        }
        val job = cleaned.cleanupJobs!!.first { it.target == "conversations" }
        assertEquals(0, job.removed)
        // Cancelling a job that has ended leaves it as it was, or is refused; neither may fail to decode.
        runCatching { settings.cancelStorageCleanup(job.id) }.onFailure { assertTrue("$it", it is GatewayException.ServerError) }
        assertEquals(job.state, settings.storage().cleanupJobs!!.first { it.id == job.id }.state)
    }

    @Test
    fun theGatewaySaysWhatItRuns() = runBlocking<Unit> {
        assertTrue(settings.runningGatewayVersion()!!.matches(Regex("""\d+\.\d+\.\d+.*""")))
        assertNull(settings.hostUpdate().operation)
        val statistics = settings.installationStatistics()
        // A test gateway never reports, whatever the setting says.
        assertFalse(statistics.enabled)
        assertEquals(true, statistics.forcedDisabled)
        val wanted = statistics.configuredEnabled!!
        assertEquals(!wanted, settings.setInstallationStatistics(!wanted).configuredEnabled)
        assertEquals(wanted, settings.setInstallationStatistics(wanted).configuredEnabled)
        assertNull(settings.codexRuntimeUpdate().operation)
        assertEquals(400, failure<GatewayException.ServerError> { settings.backendAttestation("verdicts", false) }.status)
    }

    @Test
    fun theSearchIndexIsRebuilt() = runBlocking<Unit> {
        val index = settings.searchIndex()
        assertTrue(index.model?.name.orEmpty().isNotBlank())
        if (index.state == "model-missing") {
            // A host without the model file has no vectors to rebuild, and says so.
            assertEquals(false, index.enabled)
            return@runBlocking
        }
        assertEquals(true, index.enabled)
        assertTrue(index.totalGatewayDocs!! > 0)
        settings.rebuildSearchIndex(immediate = false)
        eventually("the rebuilt index", settings::searchIndex) { it.indexVersions?.building == null }
    }

    @Test
    fun aSweepIsWrittenForkedAndDeleted() = runBlocking<Unit> {
        val admin = AdminClient(live.http)
        admin.setLabFeature("brain", true)
        try {
            val offered = settings.sweeps()
            val system = offered.items.first { it.hasSystemVersion == true }
            assertTrue(system.steeringPrompt.orEmpty().isNotBlank())
            assertNotNull(system.stats?.runs)

            val draft = SweepDraft(id = "fictional-weekly", name = "Fictional weekly", days = 7, steeringPrompt = "Look for open invitations.")
            val saved = settings.saveSweep(draft).items.single { it.id == draft.id }
            assertEquals(7, saved.days)
            assertTrue(saved.enabled && saved.editable)
            assertFalse(settings.setSweepEnabled(draft.id, false).items.single { it.id == draft.id }.enabled)
            assertTrue(settings.deleteSweepFile(draft.id).items.none { it.id == draft.id })

            assertEquals(true, settings.forkSweep(system.id).items.single { it.id == system.id }.modified)
            assertEquals(false, settings.deleteSweepFile(system.id).items.single { it.id == system.id }.modified)
        } finally {
            admin.setLabFeature("brain", false)
        }
    }

    @Test
    fun aConfigurationValueIsSetAndCleared() = runBlocking<Unit> {
        val schema = settings.configurationSchema()
        val gateway = schema.children!!.single { it.key == "gateway" }
        assertTrue(gateway.children!!.any { it.key == "publicBaseUrl" && it.path == listOf("gateway", "publicBaseUrl") })
        assertTrue(schema.children!!.all { it.kind.isNotBlank() && it.description.orEmpty().isNotBlank() })

        fun address(config: JsonObject?) = (config?.get("gateway") as? JsonObject)?.get("publicBaseUrl")
        assertNull(address(settings.configuration().config))
        settings.setOwnAddress("https://omnesis.example.com")
        assertEquals(JsonPrimitive("https://omnesis.example.com"), address(settings.configuration().config))
        assertEquals("https://omnesis.example.com", settings.remoteAccess().publicBaseUrl?.configured)
        val cleared = settings.patchConfiguration(
            buildJsonObject { putJsonObject("gateway") { put("publicBaseUrl", JsonNull) } },
        )
        assertNull(address(cleared.config))
        val refused = failure<GatewayException.ServerError> {
            settings.patchConfiguration(buildJsonObject { putJsonObject("gateway") { put("publicBaseUrl", 7) } })
        }
        assertEquals(400, refused.status)
    }

    @Test
    fun waysToReachTheGatewayAreChosen() = runBlocking<Unit> {
        val reach = settings.remoteAccess()
        val first = reach.first!!
        val other = if (first == "relay") "tailscale" else "relay"
        assertEquals(other, settings.setFirstWay(other).first)
        assertEquals(first, settings.setFirstWay(first).first)
        val home = reach.mcpAddresses!!.single { it.id == "home" }
        assertTrue(home.endpoints.all { it.endsWith("/mcp") })
        val opened = settings.setMcpReach("home", "on", noPasskey)
        assertEquals("on", opened.mcpAddresses!!.single { it.id == "home" }.reach)
        assertEquals("off", settings.setMcpReach("home", "off", noPasskey).mcpAddresses!!.single { it.id == "home" }.reach)

        val relay = settings.relayStatus()
        assertEquals(false, relay.serviceConfigured)
        assertEquals("disabled", relay.tunnel?.state)
        // Nothing is linked, so no new device could ask and the choice is refused.
        assertEquals("NO_WAY_TO_ASK", failure<GatewayException.ServerError> { settings.setNewDevicePolicy("ask", noPasskey) }.code)

        val checked = settings.checkAddress(live.url)
        assertTrue(checked.steps.orEmpty().isNotEmpty())
        // Whether this machine runs Tailscale is its own business; the answer only has to be readable.
        assertTrue(settings.hostTailscale().state.isNotBlank())
        failure<GatewayException.NotFound> { settings.tailscaleDevice() }
    }
}
