// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import dev.omnesis.android.ui.access.AccessHostChange
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.*
import dev.omnesis.android.ui.access.*
import dev.omnesis.android.ui.devices.DevicePairingRequest
import dev.omnesis.android.ui.devices.INTEGRATION_KIND
import dev.omnesis.android.ui.devices.IntegrationAccess
import dev.omnesis.android.ui.devices.IntegrationLevelRow
import dev.omnesis.android.ui.devices.IntegrationPairFields
import dev.omnesis.android.ui.devices.IntegrationAnswers
import dev.omnesis.android.ui.devices.IntegrationRedeemSteps
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.TimeZone

private const val SCREEN = "w393dp-h852dp-xxhdpi"
private const val TALL = "w393dp-h1700dp-xxhdpi"
private const val TALLEST = "w393dp-h2300dp-xxhdpi"

/** The connect guide, a connection's page, its agent host and an integration's level, each in dark and in light. */
@OptIn(ExperimentalRoborazziApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = SCREEN)
class AgentAccessScreenshotTest {
    @get:Rule val compose = createComposeRule()
    private val fixtures = AgentAccessFixtures

    /** Dates are shown in local time; every render draws them in UTC so they read the same on any host. */
    @Before fun utc() { TimeZone.setDefault(TimeZone.getTimeZone("UTC")) }

    private val hostZone = TimeZone.getDefault()

    @After fun restoreZone() { TimeZone.setDefault(hostZone) }

    private fun render(slug: String, dark: Boolean, content: @Composable () -> Unit) {
        compose.setContent {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) { Surface(Modifier.fillMaxSize()) { content() } }
            }
        }
        compose.waitForIdle()
        captureScreenRoboImage("src/test/roborazzi/agent_access_${slug}_${if (dark) "dark" else "light"}.png")
    }

    private fun guide(location: AgentLocation, homeAllowed: Boolean = true, arrived: Boolean = false, addresses: Boolean = true): AgentConnectState {
        val overview = fixtures.overview.copy(oauth = if (addresses) fixtures.addresses(homeAllowed) else null)
        val before = if (arrived) overview.copy(principals = overview.principals.drop(1)) else overview
        return AgentConnectState().read(before, fixtures.relayReady).read(overview, fixtures.relayReady).copy(location = location)
    }

    private fun connect(slug: String, dark: Boolean, state: AgentConnectState) =
        render(slug, dark) { AgentConnectScreen(state, object : AgentConnectActions {}, onClose = {}, onReview = {}) }

    private fun state(page: AccessConnectionState.Page = AccessConnectionState.Page.DETAIL, id: String = "aurora", owner: Boolean = true, hosts: AccessHostIdentity? = fixtures.hosts()) =
        AccessConnectionState(id, fixtures.overview, hosts, ownerActions = owner, watches = true, page = page)

    private fun connection(slug: String, dark: Boolean, state: AccessConnectionState, removing: Boolean = false) =
        render(slug, dark) { AccessConnectionScreen(state, object : AccessConnectionActions {}, onClose = {}, now = fixtures.NOW, removing = removing) }

    @Test @Config(qualifiers = TALL) fun guideAwayDark() = connect("guide_away", true, guide(AgentLocation.AWAY))
    @Test @Config(qualifiers = TALL) fun guideAwayLight() = connect("guide_away", false, guide(AgentLocation.AWAY))
    @Test fun guideHomeNotAllowedDark() = connect("guide_home_not_allowed", true, guide(AgentLocation.HOME, homeAllowed = false))
    @Test fun guideHomeNotAllowedLight() = connect("guide_home_not_allowed", false, guide(AgentLocation.HOME, homeAllowed = false))
    @Test @Config(qualifiers = TALL) fun guideArrivedDark() = connect("guide_arrived", true, asking())
    @Test @Config(qualifiers = TALL) fun guideArrivedLight() = connect("guide_arrived", false, asking())
    @Test @Config(qualifiers = TALL) fun guideAllowedDark() = connect("guide_allowed", true, allowed())
    @Test @Config(qualifiers = TALL) fun guideAllowedLight() = connect("guide_allowed", false, allowed())
    @Test fun guideNoAddressDark() = connect("guide_no_address", true, guide(AgentLocation.AWAY, addresses = false))
    @Test fun guideNoAddressLight() = connect("guide_no_address", false, guide(AgentLocation.AWAY, addresses = false))

    private fun allowed() = guide(AgentLocation.MACHINE).copy(arrival = AgentArrival(allowed = "Codex"))
    private fun asking() = guide(AgentLocation.MACHINE)
        .copy(arrival = AgentArrival(AccessPendingRequest("request-1", "Codex", "FICT-2486", 1, 2)))

    @Test @Config(qualifiers = TALL) fun setupClaudeCodeHomeDark() = connect("setup_claude_code_home", true, guide(AgentLocation.HOME).copy(agentId = "claude-code"))
    @Test @Config(qualifiers = TALL) fun setupClaudeCodeHomeLight() = connect("setup_claude_code_home", false, guide(AgentLocation.HOME).copy(agentId = "claude-code"))
    @Test fun setupCodexBlockedDark() = connect("setup_codex_blocked", true, guide(AgentLocation.HOME).copy(agentId = "codex"))
    @Test fun setupCodexBlockedLight() = connect("setup_codex_blocked", false, guide(AgentLocation.HOME).copy(agentId = "codex"))
    @Test @Config(qualifiers = TALL) fun setupOpenClawCodeDark() = connect("setup_openclaw_code", true, paired())
    @Test @Config(qualifiers = TALL) fun setupOpenClawCodeLight() = connect("setup_openclaw_code", false, paired())

    @Test fun setupOpenClawUnnamedDark() = connect("setup_openclaw_unnamed", true, unnamed())
    @Test fun setupOpenClawUnnamedLight() = connect("setup_openclaw_unnamed", false, unnamed())
    @Test @Config(qualifiers = TALL) fun setupHermesTailscaleDark() = connect("setup_hermes_tailscale", true, onTailnet().copy(agentId = "hermes", pairing = AgentPairingState(loaded = true)))
    @Test @Config(qualifiers = TALL) fun setupHermesTailscaleLight() = connect("setup_hermes_tailscale", false, onTailnet().copy(agentId = "hermes", pairing = AgentPairingState(loaded = true)))
    @Test @Config(qualifiers = TALL) fun guideMachinePortInUseDark() = connect("guide_machine_port_in_use", true, portInUse())
    @Test @Config(qualifiers = TALL) fun guideMachinePortInUseLight() = connect("guide_machine_port_in_use", false, portInUse())

    private fun reading(oauth: AccessOAuthAddresses, location: AgentLocation) =
        AgentConnectState().read(fixtures.overview.copy(oauth = oauth)).copy(location = location)

    /** The only address there is, which the gateway's certificate does not name. */
    private fun unnamed() = AccessOAuthAddresses.Resource("https://192.0.2.20:7600/mcp", servedByGateway = true, direct = true, publiclyTrusted = false, namesAddress = false)
        .let { reading(AccessOAuthAddresses(it.resource, resources = listOf(it)), AgentLocation.AWAY).copy(agentId = "openclaw") }

    private fun onTailnet() = AccessOAuthAddresses.Resource(
        "https://studio.example-net.ts.net:7600/mcp", servedByGateway = true, direct = true, publiclyTrusted = true, tailscaleHost = "private", pairsOnTailnetOnly = true,
    ).let { reading(AccessOAuthAddresses(it.resource, resources = listOf(it), thisComputer = AccessOAuthAddresses.ThisComputer("off")), AgentLocation.AWAY) }

    private fun portInUse() = reading(
        fixtures.addresses().copy(thisComputer = AccessOAuthAddresses.ThisComputer("port-in-use", port = 7601, gatewayUrl = "https://localhost:7600")), AgentLocation.MACHINE,
    )

    private fun paired() = guide(AgentLocation.AWAY).copy(agentId = "openclaw", pairing = AgentPairingState(
        loaded = true, devices = listOf(DeviceRecord("device-1", "Studio Desktop", "agent", online = true)),
        target = AgentPairingState.Target.Another, pending = PendingPairing("FICTION-2486", 1_893_456_000_000),
    ))

    @Test fun connectionDark() = connection("connection", true, state())
    @Test fun connectionLight() = connection("connection", false, state())
    @Test fun connectionExpiredOlderGatewayDark() = connection("connection_expired_older_gateway", true, state(id = "riverside", owner = false, hosts = null))
    @Test fun connectionExpiredOlderGatewayLight() = connection("connection_expired_older_gateway", false, state(id = "riverside", owner = false, hosts = null))
    @Test fun connectionRemovingDark() = connection("connection_removing", true, state(id = "riverside", hosts = AccessHostIdentity()), removing = true)
    @Test fun connectionRemovingLight() = connection("connection_removing", false, state(id = "riverside", hosts = AccessHostIdentity()), removing = true)
    @Test fun connectionMovingDark() = connection("connection_moving", true, state(AccessConnectionState.Page.MOVE))
    @Test fun connectionMovingLight() = connection("connection_moving", false, state(AccessConnectionState.Page.MOVE))
    @Test fun connectionRenamingDark() = connection("connection_renaming", true, state(AccessConnectionState.Page.RENAME))
    @Test fun connectionRenamingLight() = connection("connection_renaming", false, state(AccessConnectionState.Page.RENAME))

    private fun host() = state(AccessConnectionState.Page.HOST)
    private fun hook() = state(AccessConnectionState.Page.HOOK).copy(
        notice = accessWords(dev.omnesis.android.R.string.access_hook_rotated),
        hook = AccessHookState(available = true, hook = fixtures.hook, secret = "whsec_ZXhhbXBsZS1vbmx5"),
    )
    private fun changing() = fixtures.hosts().bindings[0].let { host ->
        state(AccessConnectionState.Page.CHANGE).copy(change = AccessHostChange.Agent(host.people.first { it.person == host.agents[0].person }, host.agents[0]))
    }
    private fun choosing() = changing().copy(fallback = fixtures.hosts().bindings[0].agents[0])
    private fun binding() = state(AccessConnectionState.Page.BIND, hosts = fixtures.hosts()).copy(check = AccessHostCheck(ok = true, keys = 2))

    @Test @Config(qualifiers = TALLEST) fun hostDark() = connection("host", true, host())
    @Test @Config(qualifiers = TALLEST) fun hostLight() = connection("host", false, host())
    @Test @Config(qualifiers = TALL) fun hookDark() = connection("hook", true, hook())
    @Test @Config(qualifiers = TALL) fun hookLight() = connection("hook", false, hook())
    @Test fun hostChangeDark() = connection("host_change", true, changing())
    @Test fun hostChangeLight() = connection("host_change", false, changing())
    @Test fun hostRemovalChoiceDark() = connection("host_removal_choice", true, choosing())
    @Test fun hostRemovalChoiceLight() = connection("host_removal_choice", false, choosing())
    @Test @Config(qualifiers = TALL) fun hostBindingDark() = connection("host_binding", true, binding())
    @Test @Config(qualifiers = TALL) fun hostBindingLight() = connection("host_binding", false, binding())

    @Test fun integrationLevelDark() = integrationLevel(true)
    @Test fun integrationLevelLight() = integrationLevel(false)
    private fun integrationLevel(dark: Boolean) = render("integration_level", dark) {
        IntegrationLevelContent(IntegrationLevelState(IntegrationLevelTarget("device-speaker", "Kitchen speaker", fixtures.research.id), fixtures.overview), {}, {}, {})
    }

    @Test fun integrationPairingDark() = integration("integration_pairing", true) { pairFields() }
    @Test fun integrationPairingLight() = integration("integration_pairing", false) { pairFields() }
    @Composable private fun pairFields() = IntegrationPairFields(DevicePairingRequest(INTEGRATION_KIND, "Kitchen speaker", fixtures.research), fixtures.overview, enabled = true) {}

    @Test fun integrationCodeDark() = integration("integration_code", true) { redeem() }
    @Test fun integrationCodeLight() = integration("integration_code", false) { redeem() }
    @Composable private fun redeem() = IntegrationRedeemSteps("https://omnesis.example.com", "FICTION-2486", IntegrationAnswers.Chosen(fixtures.research.name))

    @Test fun integrationCardDark() = integration("integration_card", true) { card() }
    @Test fun integrationCardLight() = integration("integration_card", false) { card() }
    @Composable private fun card() =
        IntegrationLevelRow(DeviceRecord("device-speaker", "Kitchen speaker", INTEGRATION_KIND, accessLevelId = fixtures.research.id), IntegrationAccess(fixtures.overview))

    private fun integration(slug: String, dark: Boolean, content: @Composable () -> Unit) = render(slug, dark) {
        Box(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary).padding(16.dp)) { content() }
    }

    @Test @Config(qualifiers = "w393dp-h1000dp-xxhdpi") fun homeDark() = home(true)
    @Test @Config(qualifiers = "w393dp-h1000dp-xxhdpi") fun homeLight() = home(false)
    private fun home(dark: Boolean) = render("home", dark) {
        val stray = fixtures.overview.principals[1].let { it.copy(id = "stray", name = "Studio Terminal", grants = it.grants.map { grant -> grant.copy(levelId = null, expiresAt = null) }) }
        val overview = fixtures.overview.copy(principals = fixtures.overview.principals + stray)
        AccessHomeContent(AccessManagementState(overview, hosts = fixtures.hosts()), AccessLevelScreenshotTest.gateway, onClose = {}, now = fixtures.NOW)
    }
}
