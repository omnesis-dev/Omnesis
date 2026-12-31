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
