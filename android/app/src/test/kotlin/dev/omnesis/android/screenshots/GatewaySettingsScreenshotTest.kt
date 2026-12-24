// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.session.GatewayNotices
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.AddressCheck
import dev.omnesis.android.transport.dto.BackendAttestation
import dev.omnesis.android.transport.dto.ClaudeCodeBackendStatus
import dev.omnesis.android.transport.dto.CloudRelayStatus
import dev.omnesis.android.transport.dto.CodexRuntimeUpdate
import dev.omnesis.android.transport.dto.ConfigNode
import dev.omnesis.android.transport.dto.HostUpdateSnapshot
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.SerializedDescriptor
import dev.omnesis.android.transport.dto.StandingInstructions
import dev.omnesis.android.transport.dto.StorageSnapshot
import dev.omnesis.android.transport.dto.SweepList
import dev.omnesis.android.transport.settings.ConfigDraft
import dev.omnesis.android.transport.settings.ConfigurationEditor
import dev.omnesis.android.transport.settings.Connectivity
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.transport.settings.HostUpdateTracker
import dev.omnesis.android.transport.settings.PhoneRoute
import dev.omnesis.android.transport.settings.StandingInstructionsEditor
import dev.omnesis.android.transport.settings.SweepDraft
import dev.omnesis.android.ui.models.AnthropicCatalogRow
import dev.omnesis.android.ui.models.ClaudeCodeCard
import dev.omnesis.android.ui.models.CodexRuntimeContent
import dev.omnesis.android.ui.models.EnclaveProofContent
import dev.omnesis.android.ui.settings.gateway.ConfigurationContent
import dev.omnesis.android.ui.settings.gateway.ConfigurationReviewContent
import dev.omnesis.android.ui.settings.gateway.ConnectivityAnswers
import dev.omnesis.android.ui.settings.gateway.ConnectivityContent
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsHomeContent
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsNavigation
import dev.omnesis.android.ui.settings.gateway.HostTailscaleContent
import dev.omnesis.android.ui.settings.gateway.HostUpdateContent
import dev.omnesis.android.ui.settings.gateway.InstallationStatisticsContent
import dev.omnesis.android.ui.settings.gateway.McpAddressesContent
import dev.omnesis.android.ui.settings.gateway.OwnAddressContent
import dev.omnesis.android.ui.settings.gateway.SearchIndexContent
import dev.omnesis.android.ui.settings.gateway.StandingInstructionsContent
import dev.omnesis.android.ui.settings.gateway.StorageCleanupContent
import dev.omnesis.android.ui.settings.gateway.StorageContent
import dev.omnesis.android.ui.settings.gateway.StorageLimitContent
import dev.omnesis.android.ui.settings.gateway.StorageMeasurementContent
import dev.omnesis.android.ui.settings.gateway.StorageSourceContent
import dev.omnesis.android.ui.settings.gateway.SweepDetailContent
import dev.omnesis.android.ui.settings.gateway.SweepEditorContent
import dev.omnesis.android.ui.settings.gateway.SweepsContent
import dev.omnesis.android.ui.settings.gateway.TailscaleDeviceContent
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.LocalDate

/** Settings → Gateway settings, and the model provider cards, light and dark. All data is invented. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class GatewaySettingsScreenshotTest {
    private companion object {
        const val TALL = "w411dp-h1700dp-xxhdpi"
        const val TAILNET = "gateway.tail0a1b2c.ts.net"
        const val MAIL = "gmail:maya@example.com"
    }

    private val navigation = GatewaySettingsNavigation(onBack = {}, onOpenSettings = {})

    /** The names the gateway sends with its source types. */
    private val catalog = SourceCatalog().also { catalog ->
        val names = listOf("gmail" to "Gmail", "whatsapp-messages" to "WhatsApp")
        runBlocking { catalog.load({ names.map { (id, name) -> SerializedDescriptor(typeId = id, name = name) } }, { emptyMap() }) }
    }
    private val route = PhoneRoute("https://$TAILNET")

    private fun large(name: String, content: @Composable () -> Unit) = capture(name) {
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.6f), content = content)
    }

    private fun capture(name: String, content: @Composable () -> Unit) {
        for (dark in listOf(false, true)) {
            captureRoboImage(filePath = "src/test/roborazzi/gateway-settings-$name-${if (dark) "dark" else "light"}.png") {
                CompositionLocalProvider(LocalInspectionMode provides true) {
                    OmnesisTheme(darkTheme = dark) {
                        Surface(Modifier.fillMaxSize(), color = OmTheme.colors.bgPrimary) { content() }
                    }
                }
            }
        }
    }

    private inline fun <reified T> decode(json: String): T = OmnesisJson.decodeFromString(json)

    private inline fun <reified T : Any> read(json: String) = GatewaySettingsResource.State(value = decode<T>(json))

    @Test fun home() = capture("home") { GatewaySettingsHomeContent(brain = true, onBack = {}, onOpen = {}) }

    @Test fun home_with_something_waiting() = capture("home-notices") {
        GatewaySettingsHomeContent(
            brain = false, onBack = {}, onOpen = {}, notices = GatewayNotices(GatewayNotices.Storage.WARNING, update = "1.5.0"),
        )
    }

    // Standing instructions

    @Test fun instructions_changed_elsewhere() = capture("instructions-conflict") {
        StandingInstructionsContent(
            StandingInstructionsEditor.State(
                latest = StandingInstructions(true, "# OMNESIS.md\n\nAnswer in French.", 1_777_712_400_000.0, maxBytes = 32_768),
                text = "# OMNESIS.md\n\n## About me\n\nI train for a marathon and run a small design studio.\n\n" +
                    "## How I want answers\n\nShort, with dates written in full.",
                original = "# OMNESIS.md\n\nAnswer in French.",
                conflicted = true,
            ),
            navigation,
        )
    }

    @Test fun instructions_not_written_yet() = capture("instructions-none") {
        StandingInstructionsContent(StandingInstructionsEditor.State(latest = StandingInstructions(maxBytes = 32_768)), navigation)
    }

    // Storage

    private fun storage(blocked: Boolean = false, working: Boolean = false) = read<StorageSnapshot>(
        """{"physical":{"totalBytes":48318382080,"stores":[
           {"id":"documents","label":"Documents","bytes":21474836480},{"id":"index","label":"Search index","bytes":16106127360},
           {"id":"backups","label":"Backups","bytes":10200547328},{"id":"conversations","label":"Chat history","bytes":536870912}]},
         "logical":{"sources":[
           {"sourceId":"$MAIL","payloadBytes":14495514624,"months":[
             {"month":"2025-11","payloadBytes":3221225472},{"month":"2025-12","payloadBytes":2147483648},
             {"month":"2026-01","payloadBytes":1073741824},{"month":"2026-02","payloadBytes":4294967296},
             {"month":"2026-03","payloadBytes":2684354560},{"month":"2026-04","payloadBytes":1073741824}]},
           {"sourceId":"whatsapp-messages:local","payloadBytes":5368709120,"months":[{"month":"2026-04","payloadBytes":5368709120}]}]},
         "pressure":{"state":"${if (blocked) "blocked" else "normal"}","reasons":[${if (blocked) """"quota","disk-used"""" else ""}],
           "usageBytes":48318382080,
           "volumes":[{"totalBytes":536870912000,"availableBytes":${if (blocked) 21474836480 else 268435456000}}]},
         "policy":{"maxBytes":60000000000,"maxDiskUsedPercent":95},
         "retention":[{"sourceId":"whatsapp-messages:local","maxAgeDays":365}],
         "trimJobs":[${if (working) """{"id":"t1","sourceId":"$MAIL","state":"running","deleted":1240}""" else ""}],
         "cleanupJobs":[${
            if (working) {
                """{"id":"c1","target":"backups","state":"running","scanned":14,"removed":6,"protected":2,"removedBytesEstimate":8053063680}"""
            } else {
                """{"id":"c0","target":"conversations","state":"completed","scanned":210,"removed":88,"protected":4,"removedBytesEstimate":7340032}"""
            }
        }]}""",
    )

    @Test
    @Config(qualifiers = TALL)
    fun storage_in_use() = capture("storage") { StorageContent(storage(), catalog, navigation) }

    @Test
    @Config(qualifiers = TALL)
    fun storage_full_while_cleaning_up() = capture("storage-blocked") {
        StorageContent(storage(blocked = true, working = true), catalog, navigation)
    }

    @Test
    @Config(qualifiers = TALL)
    fun storage_of_one_source() = capture("storage-source") {
        StorageSourceContent(MAIL, storage(working = true), catalog, navigation, initialCutoff = LocalDate.of(2026, 1, 1))
    }

    @Test
    @Config(qualifiers = TALL)
    fun storage_in_large_text() = large("storage-large") { StorageContent(storage(), catalog, navigation) }

    @Test fun storage_limit() = capture("storage-limit") { StorageLimitContent(storage(), navigation, initialText = "0") }

    @Test fun storage_details() = capture("storage-details") { StorageMeasurementContent(storage(), navigation) }

    @Test fun storage_clean_up() = capture("storage-cleanup") {
        StorageCleanupContent(storage(), navigation, initialCutoff = LocalDate.of(2026, 1, 1))
    }

    @Test fun storage_on_an_older_gateway() = capture("storage-missing") {
        StorageContent(GatewaySettingsResource.State(loadError = GatewayException.NotFound()), catalog, navigation)
    }

    // Updating the gateway

    private val plan = HostUpdateSnapshot.Plan("p1", "1.4.0", "1.5.0", supported = true)

    @Test fun update_available() = capture("update-available") {
        HostUpdateContent(HostUpdateTracker.State(plan, "1.4.0", loaded = true), allowed = true, navigation)
    }

    @Test fun update_while_the_gateway_restarts() = capture("update-reconnecting") {
        HostUpdateContent(
            HostUpdateTracker.State(plan, "1.4.0", loaded = true, phase = HostUpdateTracker.Phase.Updating("1.5.0", reconnecting = true)),
            allowed = true,
            navigation,
        )
    }

    @Test fun update_done() = capture("update-done") {
        HostUpdateContent(
            HostUpdateTracker.State(null, "1.5.0", loaded = true, phase = HostUpdateTracker.Phase.Updated("1.5.0")), allowed = true, navigation,
        )
    }

    @Test fun update_on_a_gateway_that_takes_none_from_a_phone() = capture("update-older-gateway") {
        HostUpdateContent(HostUpdateTracker.State(version = "1.3.0"), allowed = false, navigation)
    }

    // Statistics, index and sweeps

    @Test fun statistics() = capture("statistics") {
        InstallationStatisticsContent(read("""{"enabled":true,"configuredEnabled":true}"""), navigation)
    }

    @Test fun search_index() = capture("index") {
        SearchIndexContent(
            read(
                """{"enabled":true,"state":"running","totalIndexed":18240,"totalIndexErrors":3,"totalGatewayDocs":24610,
                    "model":{"name":"example-embedder"}}""",
            ),
            started = false,
            navigation,
        )
    }

    private val sweeps = read<SweepList>(
        """{"laneEnabled":true,"items":[
          {"id":"weekly-review","name":"Weekly review","enabled":true,"cadenceHours":168,"at":"09:30","anchorExplicit":true,
           "hasSystemVersion":true,"modified":false,"steeringPrompt":"Look back at the week and note what was promised and not done.",
           "stats":{"runs":12,"observationsNoted":31,"loopsCreated":4,"lastRunAt":"2026-04-26T09:31:00.000Z"}},
          {"id":"invoices","name":"Unpaid invoices","enabled":false,"cadenceHours":24,"at":"08:00","anchorExplicit":false,
           "hasSystemVersion":false,"modified":false,"steeringPrompt":"Find invoices from suppliers that have no payment yet."}],
         "issues":[{"file":"travel.md","message":"The rhythm is missing."}]}""",
    )

    @Test fun sweep_list() = capture("sweeps") { SweepsContent(sweeps, navigation) }

    @Test fun sweep_detail() = capture("sweep-detail") { SweepDetailContent("weekly-review", sweeps, navigation) }

    @Test fun sweep_editor() = capture("sweep-editor") {
        SweepEditorContent(
            SweepDraft("invoices", "Unpaid invoices", days = 7, at = "08:00", steeringPrompt = "Find invoices that have no payment yet."),
            failure = null,
            busy = false,
        )
    }

    // Configuration

    private fun configuration(refused: Boolean): ConfigurationEditor.State {
        val draft = ConfigDraft(decode("""{"config":{"search":{"maxResults":20}},"version":4}"""))
            .set(listOf("search", "maxResults"), JsonPrimitive(50))
            .set(listOf("logLevel"), JsonPrimitive("debug"))
        val schema = decode<ConfigNode>(
            """{"kind":"object","path":[],"children":[
              {"key":"search","path":["search"],"kind":"object","description":"How searches are run and answered.","children":[
                {"key":"maxResults","path":["search","maxResults"],"kind":"number","description":"The most results one search returns.",
                 "constraints":{"int":true,"min":1,"max":100},"default":10},
                {"key":"rerank","path":["search","rerank"],"kind":"boolean","description":"Reorder results with a model.","default":true}]},
              {"key":"backups","path":["backups"],"kind":"object","description":"When backups are made and how many are kept.","children":[
                {"key":"keep","path":["backups","keep"],"kind":"number","default":7}]},
              {"key":"logLevel","path":["logLevel"],"kind":"enum","options":["debug","info","warn"],"default":"info"}]}""",
        )
        val problems = if (refused) mapOf(listOf("search", "maxResults") to "The model in use takes at most 40 results.") else emptyMap()
        return ConfigurationEditor.State(schema, draft, problems = problems)
    }

    @Test fun configuration_edited() = capture("configuration") { ConfigurationContent(configuration(refused = false), navigation) }

    @Test fun configuration_refused() = capture("configuration-refused") {
        ConfigurationContent(configuration(refused = true), navigation, initialSearch = "results")
    }

    @Test fun configuration_review() = capture("configuration-review") {
        ConfigurationReviewContent(configuration(refused = false).draft!!.changes, saving = false, onBack = {}, onSave = {})
    }

    // Connectivity

    private fun connectivity(device: String = "connected") = GatewaySettingsResource.State(
        Connectivity(
            remote = decode(
                """{"first":"tailscale","features":{"tailscaleEmbed":true},"publicBaseUrl":{"configured":"https://omnesis.example.org"},
                 "mcpAddresses":[
                   {"id":"home","reach":"off","choices":["off","on"],"available":true,"urls":["https://192.0.2.4:7600"]},
                   {"id":"relay","reach":"public","choices":["off","public"],"available":true,"url":"https://g-0001.relay.example.test"},
                   {"id":"tailnet","reach":"private","choices":["off","private","public"],"available":true,"url":"https://$TAILNET"}]}""",
            ),
            relay = decode<CloudRelayStatus>(
                """{"enabled":true,"hostname":"g-0001.relay.example.test","enrollment":{"state":"enrolled"},"tunnel":{"state":"connected"},
                 "account":{"linked":true},"deviceEnrollment":{"policy":"automatic"}}""",
            ),
            tailscale = decode(
                """{"enabled":true,"helper":{"state":"running"},"connection":"$device","deviceName":"omnesis-gateway",
                 ${if (device == "connected") """"url":"https://$TAILNET"""" else """"signInUrl":"https://login.tailscale.com/a/example""""},
                 "node":{"name":"omnesis-gateway","dnsName":"$TAILNET"},"owner":{"displayName":"Maya Reeves","login":"maya@example.com"},
                 "certificate":{"source":"tailscale"},"public":{"wanted":false,"state":"off"},"joinPolicy":"ask"}""",
            ),
            host = decode("""{"state":"available","servesGateway":false}"""),
        ),
    )

    @Test
    @Config(qualifiers = TALL)
    fun connectivity_overview() = capture("connectivity") { ConnectivityContent(connectivity(), navigation) }

    @Test
    @Config(qualifiers = TALL)
    fun mcp_addresses() = capture("mcp") { McpAddressesContent(connectivity(), ConnectivityAnswers(), navigation) }

    @Test fun own_address() = capture("own-address") {
        val check = decode<AddressCheck>(
            """{"url":"https://omnesis.example.org","ok":false,"steps":[{"id":"resolves","ok":true},
             {"id":"certificate","ok":false,"detail":"it expired on 1 May 2026"}]}""",
        )
        OwnAddressContent(connectivity(), ConnectivityAnswers(check = check), route, navigation)
    }

    @Test fun host_tailscale() = capture("host-tailscale") {
        HostTailscaleContent(connectivity(), ConnectivityAnswers(), route, navigation)
    }

    @Test
    @Config(qualifiers = TALL)
    fun tailscale_device() = capture("tailscale-device") { TailscaleDeviceContent(connectivity(), route, navigation) }

    @Test fun tailscale_sign_in() = capture("tailscale-sign-in") {
        TailscaleDeviceContent(connectivity("needs-sign-in"), route, navigation)
    }

    // Model providers

    @Test
    @Config(qualifiers = TALL)
    fun model_provider_cards() = capture("model-extras") {
        Column(Modifier.padding(OmSpacing.lg), verticalArrangement = Arrangement.spacedBy(OmSpacing.lg)) {
            CodexRuntimeContent(
                read<CodexRuntimeUpdate>("""{"plan":{"action":"update","currentVersion":"0.120.0","targetVersion":"0.124.0","canUpdate":true}}"""),
            )
            ClaudeCodeCard(
                decode<ClaudeCodeBackendStatus>("""{"installed":true,"status":"unreachable","loggedIn":false,"models":[]}"""),
                busy = false,
                onRefresh = {},
            )
            AnthropicCatalogRow(busy = false, onRefresh = {})
            EnclaveProofContent(
                read<BackendAttestation>(
                    """{"state":"verified","enclaveHost":"inference.example.org","configRepo":"example/enclave","releaseTag":"v1.8.2",
                     "releaseDigest":"4f9a1c70bd","enclaveFingerprint":"a91e33d07c","verifiedAt":"2026-05-02T08:12:00.000Z",
                     "steps":{"envelope":{"status":"success"},"provenance":{"status":"success"},"quote":{"status":"success"},
                      "policy":{"status":"success"}},"verifier":{"name":"example-verifier","version":"0.9"},"report":{"format":"example"}}""",
                ),
                evidenceOpen = true,
            )
        }
    }
}
