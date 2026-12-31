// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.*
import dev.omnesis.android.ui.access.AgentAccessFixtures.OWN
import dev.omnesis.android.ui.access.AgentAccessFixtures.RELAY
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which address each agent is given, and what stands in the way of using it. Mirrors the iOS `AgentConnectGuideTests`. */
class AgentConnectGuideTest {
    private companion object {
        const val LAN = "https://192.168.1.20:7600/mcp"
        const val TAILNET = "https://studio.example-net.ts.net/mcp"
        const val FILE = "/home/maya/rootCA.pem"
    }

    private fun resource(url: String) = AccessOAuthAddresses.Resource(url)

    private fun oauth(
        vararg resources: AccessOAuthAddresses.Resource, certificate: AccessOAuthAddresses.Certificate? = null,
        thisComputer: AccessOAuthAddresses.ThisComputer? = null, home: AccessOAuthAddresses.HomeNetwork? = null,
    ) = AccessOAuthAddresses(resources[0].resource, false, resources.toList(), "AA:BB", certificate, thisComputer, home)

    private fun setup(id: String, guide: AgentConnectGuide, location: AgentLocation, code: String? = null): AgentSetup =
        guide.setups(location, guide.initialAddress(location)!!, pairingCode = code).first { it.id == id }

    @Test fun the_owners_published_address_is_picked_before_the_omnesis_one() {
        val guide = AgentConnectGuide(oauth(resource(RELAY), resource(OWN)), AgentRelayAddress(AgentRelayAddress.State.READY, RELAY))
        assertEquals(AgentLocation.AWAY, guide.initialLocation)
        assertEquals(listOf(AgentAddress.Kind.Relay(AgentRelayAddress.State.READY), AgentAddress.Kind.Own), guide.addresses(AgentLocation.AWAY).map { it.kind })
        assertEquals(OWN, guide.initialAddress(AgentLocation.AWAY)?.resource)
    }

    @Test fun an_omnesis_address_that_is_down_blocks_every_agent_on_it() {
        val guide = AgentConnectGuide(oauth(resource(RELAY)), AgentRelayAddress(AgentRelayAddress.State.DISCONNECTED, RELAY))
        val codex = setup("codex", guide, AgentLocation.AWAY)
        assertEquals(AgentBlock.Relay(AgentRelayAddress.State.DISCONNECTED, another = false), codex.block)
        assertTrue(codex.commands.isEmpty())
    }

    @Test fun an_omnesis_address_the_gateway_does_not_authorize_is_never_offered() {
        assertEquals(AgentRelayAddress(), AgentRelayAddress.of(AgentAccessFixtures.relayReady, oauth(resource(OWN))))
        assertEquals(AgentRelayAddress.State.READY, AgentRelayAddress.of(AgentAccessFixtures.relayReady, oauth(resource(OWN), resource(RELAY))).state)
        assertEquals(AgentRelayAddress.State.OFF, AgentRelayAddress.of(AgentAccessFixtures.relayReady.copy(enabled = false), oauth(resource(RELAY))).state)
    }

    @Test fun a_tailscale_state_a_newer_gateway_added_reads_as_private() {
        val url = "https://omnesis.fictional.ts.net/mcp"
        val device = AgentTailscaleAddress("connected", "https://omnesis.fictional.ts.net", AgentTailscaleAddress.PublicAccess("a-later-state"))
        val address = AgentTailscaleDevice.of(device, oauth(resource(url)))
        assertEquals(AgentTailscaleDevice(AgentTailscaleDevice.State.OFF, url), address)
        assertEquals(AgentBlock.Tailnet(AgentTailscaleDevice.State.OFF, another = false), setup("chatgpt", AgentConnectGuide(oauth(resource(url)), tailscale = address), AgentLocation.AWAY).block)
    }

    @Test fun chatgpt_needs_the_standard_port() {
        val guide = AgentConnectGuide(oauth(resource("https://omnesis.example.com:8443/mcp")))
        assertEquals(AgentBlock.Port(8443, another = false), setup("chatgpt", guide, AgentLocation.AWAY).block)
        assertNull(setup("claude-apps", guide, AgentLocation.AWAY).block)
    }

    @Test fun hosted_agents_cannot_use_a_private_address() {
        val guide = AgentConnectGuide(oauth(resource("https://169.254.10.20:7600/mcp")))
        assertEquals(AgentBlock.PrivateAddress(another = false), setup("chatgpt", guide, AgentLocation.AWAY).block)
        assertNull(setup("codex", guide, AgentLocation.AWAY).block)
    }

    @Test fun at_home_the_certificate_is_carried_over() {
        val home = AccessOAuthAddresses.Resource(AgentAccessFixtures.HOME, servedByGateway = true, direct = true, publiclyTrusted = false)
        fun guide(kind: String) = AgentConnectGuide(oauth(
            resource(OWN), certificate = AccessOAuthAddresses.Certificate(kind, "/home/maya/rootCA.pem"), home = AccessOAuthAddresses.HomeNetwork(true, listOf(home)),
        ))
        val claude = setup("claude-code", guide("mkcert"), AgentLocation.HOME)
        assertEquals("export NODE_EXTRA_CA_CERTS=\"\$HOME/omnesis-gateway-ca.pem\"", claude.trust?.command)
        assertEquals(true, claude.trust?.authority)
        assertEquals(AgentBlock.HomeCertificate(R.string.access_guide_home_self_signed), setup("claude-code", guide("self-signed"), AgentLocation.HOME).block)
        assertEquals(AgentBlock.HomeCertificate(R.string.access_guide_home_replaces_authorities), setup("codex", guide("mkcert"), AgentLocation.HOME).block)
        assertFalse(guide("mkcert").setups(AgentLocation.HOME, AgentAddress(home.resource, AgentAddress.Kind.Network)).any { it.id == "chatgpt" })
    }

    @Test fun this_computer_uses_its_plain_address() {
        val guide = AgentConnectGuide(oauth(resource(OWN), thisComputer = AccessOAuthAddresses.ThisComputer("listening", "http://localhost:7601/mcp", gatewayUrl = "https://localhost:7600")))
        val codex = setup("codex", guide, AgentLocation.MACHINE)
        assertNull(codex.trust)
        assertEquals("codex mcp add omnesis --url http://localhost:7601/mcp --oauth-resource http://localhost:7601/mcp", codex.commands.first().value)
        assertNull(guide.machineProblem)
        assertNotNull(AgentConnectGuide(oauth(resource(OWN), thisComputer = AccessOAuthAddresses.ThisComputer("a-later-state"))).machineProblem)
    }

    @Test fun a_gateway_that_names_no_location_is_told_from_one_that_listens_on_its_own_computer() {
        val current = AccessOAuthAddresses.ThisComputer("off")
        assertTrue(AgentConnectGuide(oauth(resource(OWN))).predatesLocations)
        assertFalse(AgentConnectGuide(oauth(resource(OWN), thisComputer = current)).predatesLocations)
    }

    @Test fun an_integrations_command_carries_the_code_and_the_fingerprint() {
        val guide = AgentConnectGuide(oauth(AccessOAuthAddresses.Resource(OWN, servedByGateway = true, direct = true)))
        val hermes = setup("hermes", guide, AgentLocation.AWAY, code = "FICTION-2486")
        assertTrue(hermes.pairs)
        assertEquals(
            "omnesis connect hermes --gateway-url https://omnesis.example.com --code FICTION-2486 --trust-fingerprint sha256:AA:BB",
            hermes.commands.last().value,
        )
    }

    private fun entry(
        url: String, names: Boolean? = null, trusted: Boolean? = null, tailscaleHost: String? = null, tailnetPairs: Boolean? = null,
        served: Boolean = true, direct: Boolean = true,
    ) = AccessOAuthAddresses.Resource(
        url, servedByGateway = served, direct = direct, publiclyTrusted = trusted, tailscaleHost = tailscaleHost, namesAddress = names, pairsOnTailnetOnly = tailnetPairs,
    )

    private fun home(vararg entries: AccessOAuthAddresses.Resource) = AccessOAuthAddresses.HomeNetwork(true, entries.toList())
    private fun harness(guide: AgentConnectGuide, location: AgentLocation) = guide.harnessAddresses(location, guide.initialAddress(location)!!)

    @Test fun antigravity_takes_only_a_publicly_trusted_certificate() {
        fun block(kind: String, pending: Boolean = false) = setup(
            "antigravity", AgentConnectGuide(oauth(entry(OWN, trusted = false).copy(certificatePending = pending), certificate = AccessOAuthAddresses.Certificate(kind, FILE))), AgentLocation.AWAY,
        )
        assertEquals(AgentBlock.Certificate(selfSigned = false), block("mkcert").block)
        assertEquals(AgentBlock.Certificate(selfSigned = true), block("self-signed").block)
        assertEquals(AgentBlock.CertificatePending, block("mkcert", pending = true).block)
        assertNull(block("mkcert").trust)
        assertTrue(block("mkcert").commands.isEmpty())
        assertNull(setup("antigravity", AgentConnectGuide(oauth(entry(OWN, trusted = true))), AgentLocation.AWAY).block)
        assertNull("An older gateway does not say", setup("antigravity", AgentConnectGuide(oauth(entry(OWN))), AgentLocation.AWAY).block)

        fun atHome(kind: String) = setup("antigravity", AgentConnectGuide(oauth(
            entry(OWN), certificate = AccessOAuthAddresses.Certificate(kind, FILE), home = home(entry(LAN, trusted = false)),
        )), AgentLocation.HOME).block
        assertEquals(AgentBlock.HomeCertificate(R.string.access_guide_home_unknown_authority), atHome("mkcert"))
        assertEquals(AgentBlock.HomeCertificate(R.string.access_guide_home_self_signed), atHome("self-signed"))
    }

    @Test fun running_on_the_gateways_computer_is_only_suggested_where_it_needs_no_certificate() {
        fun remedy(machine: AccessOAuthAddresses.ThisComputer?) = setup("codex", AgentConnectGuide(oauth(
            entry(OWN), thisComputer = machine, home = home(entry(LAN, trusted = false)),
        )), AgentLocation.HOME).block!!.lines("Codex").last()
        assertEquals(accessWords(R.string.access_guide_block_home_remedy), remedy(AccessOAuthAddresses.ThisComputer("listening", "http://localhost:7601/mcp")))
        val away = accessWords(R.string.access_guide_block_home_only_away, accessWords(R.string.gateway_settings_connectivity))
        assertEquals(away, remedy(AccessOAuthAddresses.ThisComputer("off")))
        assertEquals(away, remedy(null))
    }

    @Test fun a_certificate_is_only_trusted_where_it_names_the_address() {
        fun claude(location: AgentLocation, names: Boolean?) = setup("claude-code", AgentConnectGuide(oauth(
            entry(OWN, names = names, trusted = false), certificate = AccessOAuthAddresses.Certificate("mkcert", FILE), home = home(entry(LAN, names = names, trusted = false)),
        )), location)
        listOf(true, null).forEach { names ->
            assertEquals("export NODE_EXTRA_CA_CERTS=$FILE", claude(AgentLocation.AWAY, names).trust?.command)
            assertNotNull(claude(AgentLocation.HOME, names).trust)
        }
        assertEquals(AgentBlock.Certificate(selfSigned = false), claude(AgentLocation.AWAY, false).block)
        assertEquals(AgentBlock.HomeCertificate(R.string.access_guide_home_unknown_authority), claude(AgentLocation.HOME, false).block)
    }

    @Test fun an_integration_refuses_an_address_the_certificate_does_not_name() {
        val alone = AgentConnectGuide(oauth(entry(LAN, names = false, trusted = false)))
        listOf("openclaw", "hermes").forEach { id ->
            val blocked = setup(id, alone, AgentLocation.AWAY)
            assertEquals(AgentBlock.Unnamed("192.168.1.20", AgentBlock.UnnamedRemedy.CERTIFICATE), blocked.block)
            assertTrue(blocked.commands.isEmpty())
        }
        listOf(true, null).forEach { assertNull(setup("hermes", AgentConnectGuide(oauth(entry(LAN, names = it))), AgentLocation.AWAY).block) }
    }

    @Test fun an_unnamed_address_points_at_one_that_would_do() {
        fun remedy(guide: AgentConnectGuide, location: AgentLocation) = (setup("openclaw", guide, location).block as AgentBlock.Unnamed).remedy
        val relay = AgentRelayAddress(AgentRelayAddress.State.READY, RELAY)
        val unnamed = entry(OWN, names = false)
        assertEquals(AgentBlock.UnnamedRemedy.PICK_ANOTHER, remedy(AgentConnectGuide(oauth(unnamed, entry(RELAY)), relay), AgentLocation.AWAY))
        assertEquals(AgentBlock.UnnamedRemedy.CERTIFICATE, remedy(AgentConnectGuide(oauth(unnamed, entry(RELAY, names = false)), relay), AgentLocation.AWAY))
        val lan = entry(LAN, names = false)
        assertEquals(AgentBlock.UnnamedRemedy.PICK_ANOTHER, remedy(AgentConnectGuide(oauth(unnamed, home = home(lan, entry("https://studio.local:7600/mcp")))), AgentLocation.HOME))
        assertEquals(AgentBlock.UnnamedRemedy.ELSEWHERE, remedy(AgentConnectGuide(oauth(entry(OWN), home = home(lan))), AgentLocation.HOME))
        assertEquals(AgentBlock.UnnamedRemedy.CERTIFICATE, remedy(AgentConnectGuide(oauth(unnamed, home = home(lan))), AgentLocation.HOME))
        // An Omnesis address that is down is nowhere to send the owner.
        assertEquals(AgentBlock.UnnamedRemedy.CERTIFICATE, remedy(AgentConnectGuide(oauth(entry(RELAY), home = home(lan)), relay.copy(state = AgentRelayAddress.State.OFF)), AgentLocation.HOME))
        val machine = AccessOAuthAddresses.ThisComputer("listening", "http://localhost:7601/mcp", gatewayUrl = "https://localhost:7600", namesAddress = false)
        val guide = AgentConnectGuide(oauth(entry(OWN), thisComputer = machine))
        assertEquals(AgentBlock.Unnamed("localhost", AgentBlock.UnnamedRemedy.ELSEWHERE), setup("hermes", guide, AgentLocation.MACHINE).block)
        assertNull("The plain address needs no certificate", setup("claude-code", guide, AgentLocation.MACHINE).block)
    }

    @Test fun each_remedy_for_an_unnamed_address_is_worded() {
        fun lines(remedy: AgentBlock.UnnamedRemedy) = AgentBlock.Unnamed("192.168.1.20", remedy).lines("Hermes")
        val wrong = listOf(accessWords(R.string.access_guide_block_unnamed, "Hermes"), accessWords(R.string.access_guide_block_unnamed_detail, "192.168.1.20"))
        assertEquals(wrong + accessWords(R.string.access_guide_pick_another), lines(AgentBlock.UnnamedRemedy.PICK_ANOTHER))
        assertEquals(wrong + accessWords(R.string.access_guide_unnamed_elsewhere, accessWords(R.string.access_guide_location_away)), lines(AgentBlock.UnnamedRemedy.ELSEWHERE))
        assertEquals(wrong, lines(AgentBlock.UnnamedRemedy.CERTIFICATE))
    }

    @Test fun an_address_the_certificate_does_not_name_comes_last() {
        val unnamed = entry(LAN, names = false)
        val proxy = entry(OWN, served = false, direct = false)
        assertTrue(AgentHarnessAddress(proxy).rank > AgentHarnessAddress(unnamed).rank)
        assertEquals("Left out while another would do", listOf("https://omnesis.example.com"), harness(AgentConnectGuide(oauth(unnamed, proxy)), AgentLocation.AWAY).map { it.gatewayUrl })
        assertEquals("All there is", listOf("https://192.168.1.20:7600"), harness(AgentConnectGuide(oauth(unnamed)), AgentLocation.AWAY).map { it.gatewayUrl })
    }

    @Test fun an_agent_on_a_tailscale_only_address_is_told_to_connect_it() {
        val device = AgentTailscaleDevice(AgentTailscaleDevice.State.OFF, TAILNET)
        val guide = AgentConnectGuide(oauth(entry(TAILNET, tailnetPairs = true)), tailscale = device)
        assertEquals(accessWords(R.string.access_guide_tailscale_to_connect, "Codex"), setup("codex", guide, AgentLocation.AWAY).tailscale)
        assertEquals(accessWords(R.string.access_guide_tailscale_to_pair, "Hermes"), setup("hermes", guide, AgentLocation.AWAY).tailscale)
        assertNull("Its maker's servers cannot use it at all", setup("chatgpt", guide, AgentLocation.AWAY).tailscale)

        // MCP itself is public while pairing is not.
        val public = AgentConnectGuide(oauth(entry(TAILNET, tailscaleHost = "public", tailnetPairs = true)))
        assertNull(setup("codex", public, AgentLocation.AWAY).tailscale)
        assertNotNull(setup("openclaw", public, AgentLocation.AWAY).tailscale)

        val plain = AgentConnectGuide(oauth(entry(OWN)))
        listOf("codex", "hermes").forEach { assertNull(setup(it, plain, AgentLocation.AWAY).tailscale) }
        val atHome = AgentConnectGuide(oauth(entry(OWN), home = home(entry(LAN, tailnetPairs = true))))
        listOf("claude-code", "hermes").forEach { assertNotNull(setup(it, atHome, AgentLocation.HOME).tailscale) }
    }

    @Test fun the_computers_own_tailscale_address_is_among_the_choices() {
        val port = "https://studio.example-net.ts.net:7600/mcp"
        val guide = AgentConnectGuide(oauth(entry(port, tailscaleHost = "private"), entry(TAILNET, tailscaleHost = "public")))
        assertTrue(guide.awaySelectable)
        assertEquals(TAILNET, guide.initialAddress(AgentLocation.AWAY)?.resource)
        val private = guide.addresses(AgentLocation.AWAY).first { it.resource == port }
        val chatgpt = guide.setups(AgentLocation.AWAY, private).first { it.id == "chatgpt" }
        assertEquals(AgentBlock.Tailnet(AgentTailscaleDevice.State.OFF, another = true), chatgpt.block)
        assertEquals(accessWords(R.string.access_guide_pick_another), chatgpt.block!!.lines("ChatGPT").last())
        assertFalse("A single address leaves nothing to pick", AgentConnectGuide(oauth(entry(port, tailscaleHost = "private"))).awaySelectable)
        assertFalse(AgentConnectGuide(oauth(entry(OWN), entry(LAN))).awaySelectable)
    }

    @Test fun the_address_standing_in_on_the_gateways_computer_is_described_as_found() {
        fun guide(state: String, vararg entries: AccessOAuthAddresses.Resource, names: Boolean? = null) = AgentConnectGuide(oauth(
            entry(OWN), *entries, certificate = AccessOAuthAddresses.Certificate("mkcert", FILE),
            thisComputer = AccessOAuthAddresses.ThisComputer(state, port = 7601, gatewayUrl = TAILNET.removeSuffix("/mcp"), namesAddress = names),
        ))
        val trusted = guide("port-in-use", entry(TAILNET, trusted = true, tailscaleHost = "private", tailnetPairs = true))
        assertFalse(trusted.machineNeedsTrust)
        assertNull(setup("claude-code", trusted, AgentLocation.MACHINE).trust)
        assertNull(setup("antigravity", trusted, AgentLocation.MACHINE).block)
        assertNull("This computer reaches its own Tailscale address", setup("hermes", trusted, AgentLocation.MACHINE).tailscale)
        val device = guide("off", entry(TAILNET, trusted = true, tailnetPairs = true))
        listOf("codex", "hermes").forEach { assertNotNull(setup(it, device, AgentLocation.MACHINE).tailscale) }

        val loopback = guide("port-in-use")
        assertTrue(loopback.machineNeedsTrust)
        assertNotNull(setup("claude-code", loopback, AgentLocation.MACHINE).trust)
        assertFalse("Only freeing the port is something to wait for", guide("off").machineNeedsTrust)
        assertFalse("Nothing stands in", AgentConnectGuide(oauth(entry(OWN), thisComputer = AccessOAuthAddresses.ThisComputer("port-in-use"))).machineNeedsTrust)
        assertEquals(AgentBlock.Certificate(selfSigned = false), setup("claude-code", guide("off", names = false), AgentLocation.MACHINE).block)
    }

    @Test fun an_address_is_quoted_before_it_reaches_a_shell() {
        assertEquals(OWN, shellQuoted(OWN))
        assertEquals("'a'\\''; rm b'", shellQuoted("a'; rm b"))
    }

    /** The overview with one connection per name, each with its sign-ins by id and status, oldest first. */
    private fun overview(vararg connections: Pair<String, List<Pair<String, String>>>, requests: List<String> = emptyList()) = AccessOverview(
        connections.map { (name, signIns) ->
            val credentials = signIns.mapIndexed { index, (id, status) -> AccessCredentialSummary(id, name, status, createdAt = index + 1L) }
            AccessPrincipalSummary(name, name, "interactive", listOf(AccessGrantSummary("grant-$name", name, 1, emptyList(), credentials)))
        },
        emptyList(),
        pendingRequests = requests.map { AccessPendingRequest(it, "Codex", "FICT-2486", 1, 2) },
    )

    private val desk = "Desk" to listOf("d1" to "active")

    @Test fun a_request_that_is_new_is_an_arrival() {
        val opened = overview(desk, requests = listOf("old"))
        assertEquals(AgentArrival(), AgentArrival.since(opened, opened))
        assertEquals("new", AgentArrival.since(opened, overview(desk, requests = listOf("new", "old"))).request?.id)
    }

    @Test fun an_allowed_agent_is_connected_only_once_it_signed_in() {
        val opened = overview(desk)
        val allowed = overview(desk, "Aurora" to listOf("a1" to "pending"))
        assertEquals(AgentArrival(allowed = "Aurora"), AgentArrival.since(opened, allowed))
        val signedIn = overview(desk, "Aurora" to listOf("a1" to "active"))
        assertEquals(AgentArrival(connection = "Aurora"), AgentArrival.since(opened, signedIn))
        // The guide can be opened between the two.
        assertEquals(AgentArrival(), AgentArrival.since(allowed, allowed))
        assertEquals(AgentArrival(connection = "Aurora"), AgentArrival.since(allowed, signedIn))
    }

    @Test fun a_sign_in_to_a_connection_that_was_there_arrives_too() {
        val opened = overview(desk)
        fun then(status: String) = overview("Desk" to listOf("d1" to "active", "d2" to status))
        assertEquals(AgentArrival(allowed = "Desk"), AgentArrival.since(opened, then("pending")))
        assertEquals(AgentArrival(connection = "Desk"), AgentArrival.since(opened, then("active")))
    }

    @Test fun a_gateway_without_addresses_still_takes_a_code() {
        val state = AgentConnectState().read(AccessOverview(emptyList(), emptyList()))
        assertNotNull(state.overview)
        assertNull(state.guide)
        assertTrue(state.addresses.isEmpty())
        assertTrue(state.setups.isEmpty())
    }

    @Test fun reconnecting_a_machine_is_always_chosen() {
        val pairing = AgentPairingState(loaded = true, devices = listOf(DeviceRecord("device-1", "Studio")))
        assertFalse(pairing.chosen)
        val chosen = pairing.choose(AgentPairingState.Target.Device("device-1")).copy(pending = PendingPairing("FICTION-2486", 1))
        assertTrue(chosen.chosen)
        assertNull("A code does what it was made for", chosen.choose(AgentPairingState.Target.Another).pending)
        assertTrue(AgentPairingState(loaded = true).chosen)
    }
}
