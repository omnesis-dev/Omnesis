// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import dev.omnesis.android.R
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.dto.AccessAnswerRelease
import dev.omnesis.android.transport.dto.AccessGrantRule
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.AccessSourceBoundary
import dev.omnesis.android.transport.dto.AccessSourceMode
import dev.omnesis.android.transport.dto.PairingAddressOption
import dev.omnesis.android.transport.dto.PairingAddressPlan
import dev.omnesis.android.transport.dto.PairingCertificatePin
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure-logic tests for the pair-a-device flow: the gateway's address plan for a
 * phone's QR and an agent's setup commands, the offered device kinds, and the
 * agent connect commands.
 */
class PairDeviceLogicTest {
    private val tailscale = PairingAddressOption(
        "https://gateway.tail1234.ts.net:7600", "gateway.tail1234.ts.net", "Tailscale name", usable = true,
        summary = "Works at home and away, as long as Tailscale is connected on the phone.", reach = "tailnet", systemTrust = true,
    )
    private val lan = PairingAddressOption(
        "https://192.168.1.20:7600", "192.168.1.20", "Local network", usable = true,
        summary = "Works only while the phone is on the same network as the gateway, such as your home Wi-Fi.", reach = "local-network",
    )
    private val relay = PairingAddressOption(
        "https://g-7f3a91.relay.example.com", "g-7f3a91.relay.example.com", "Omnesis address", usable = true,
        summary = "Works from anywhere. Needs remote access to stay on.", reach = "anywhere", kind = "relay",
    )
    private val refused = PairingAddressOption("https://100.64.0.7:7600", "100.64.0.7", "Tailscale IP", usable = false, reason = "Not for this phone.")
    private val plan = PairingAddressPlan("android", listOf(relay, tailscale, lan, refused), recommendedUrl = relay.gatewayUrl)

    @Test
    fun `the plan opens on the gateway's recommendation and titles each option from the gateway's words`() {
        assertEquals(relay, plan.selected(plan.recommendedUrl))
        assertEquals("Omnesis address · g-7f3a91.relay.example.com (recommended)", pairAddressTitle(relay, plan))
        assertEquals("Tailscale name · gateway.tail1234.ts.net", pairAddressTitle(tailscale, plan))
        assertEquals("Local network · 192.168.1.20", pairAddressTitle(lan, plan))
        assertEquals(listOf(relay, tailscale, lan), plan.usable)
        assertEquals(listOf(refused), plan.refused)
        assertEquals("Android phone", pairingNoun("android"))
        assertEquals("iPhone", pairingNoun("ios"))
    }

    @Test
    fun `an integration's code says what its questions meet`() {
        val answer = AccessGrantRule.answer(AccessSourceBoundary(AccessSourceMode.ALL, emptyList()), AccessAnswerRelease.reviewed("family-everyday"))
        val read = AccessOverview(
            principals = emptyList(), sources = emptyList(), policyFamilies = emptyList(),
            levels = listOf(
                AccessLevelSummary("level-voice", "Voice answers", 1, listOf(answer), 0),
                AccessLevelSummary("level-notes", "Notes", 1, listOf(AccessGrantRule.notes()), 0),
            ),
        )
        assertEquals(IntegrationAnswers.Chosen("Voice answers"), integrationAnswers("Voice answers", null, null))
        assertEquals(IntegrationAnswers.Kept("Voice answers"), integrationAnswers(null, "level-voice", read))
        // Levels that are not read yet never turn into a refusal.
        assertEquals(IntegrationAnswers.KeptUnread, integrationAnswers(null, "level-voice", null))
        assertEquals(IntegrationAnswers.Refused, integrationAnswers(null, "level-gone", read))
        // A level without Answer refuses questions.
        assertEquals(IntegrationAnswers.Refused, integrationAnswers(null, "level-notes", read))
        assertEquals(IntegrationAnswers.Refused, integrationAnswers(null, null, null))
    }

    @Test
    fun `typing the address by hand is offered only for an address served with system trust`() {
        assertTrue(manualEntryOffered(tailscale))
        // Pinned addresses need what the QR carries: the gateway's own certificate, or the relay's key.
        assertFalse(manualEntryOffered(lan))
        assertFalse(manualEntryOffered(relay))
        assertFalse(manualEntryOffered(refused.copy(systemTrust = true)))
        assertFalse(manualEntryOffered(null))
    }

    /**
     * The app itself reaches this gateway on another host and port (as it does through a
     * relay address on 443). Neither leaks into the QR: each option's URL is sent as given.
     */
    @Test
    fun `the chosen address goes to pair-qr exactly as the gateway gave it`(): Unit = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val transport = OkHttpClient()
            try {
                val admin = AdminClient(GatewayHttp(transport, server.url("/").toString(), "synthetic-token"))
                for (option in listOf(relay, lan, tailscale)) {
                    server.enqueue(MockResponse().setBody("""{"qrPayload":"{}"}"""))
                    assertEquals("{}", admin.pairQrFor("7K3M-9QX2", option))
                    val request = server.takeRequest()
                    assertEquals("/admin/devices/pair-qr", request.path)
                    assertEquals(
                        """{"pairingCode":"7K3M-9QX2","gatewayUrl":"${option.gatewayUrl}","trustMode":"auto"}""",
                        request.body.readUtf8(),
                    )
                }
            } finally { transport.dispatcher.cancelAll(); transport.connectionPool.evictAll(); transport.dispatcher.executorService.shutdown() }
        }
    }

    /**
     * An agent's setup commands name the address the gateway gave, unchanged. The app's own
     * route to the gateway (which may be the relay's address on 443) never appears in them.
     */
    @Test
    fun `agent setup commands use the plan's address exactly as the gateway gave it`() {
        val agentPlan = PairingAddressPlan(null, listOf(tailscale, lan, refused), recommendedUrl = tailscale.gatewayUrl)
        val chosen = agentPlan.selected(agentPlan.recommendedUrl)!!
        assertEquals(
            listOf(
                "omnesis connect openclaw --gateway-url https://gateway.tail1234.ts.net:7600 --code FICTION-2486",
                "omnesis connect hermes --gateway-url https://gateway.tail1234.ts.net:7600 --code FICTION-2486",
            ),
            agentConnectCommands(chosen.gatewayUrl, "FICTION-2486"),
        )
        assertEquals(
            "omnesis connect openclaw --gateway-url https://192.168.1.20:7600 --code FICTION-2486",
            agentConnectCommands(agentPlan.selected(lan.gatewayUrl)!!.gatewayUrl, "FICTION-2486").first(),
        )
        // A refused address is never selected, so no command is built for it.
        assertEquals(null, agentPlan.selected(refused.gatewayUrl))
    }

    @Test
    fun `each kind's steps name the chosen address and carry the code only where a command redeems it`() {
        fun copies(kind: String) = pairingSteps(kind, "https://gateway.example:7600/", "FICTION-2486").map { it.copy }
        assertEquals(
            listOf(
                "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url https://gateway.example:7600",
                "omnesis pair FICTION-2486 --gateway-url https://gateway.example:7600 --save ~/.config/omnesis/collector-token",
            ),
            copies("collector"),
        )
        assertEquals(listOf("https://gateway.example:7600/portal/"), copies("portal"))
        assertEquals(listOf("https://gateway.example:7600"), copies("browser"))
        assertEquals(
            listOf(
                "omnesis pair FICTION-2486 --gateway-url https://gateway.example:7600",
                "curl -X POST https://gateway.example:7600/devices/pair \\\n" +
                    "  -H 'Content-Type: application/json' \\\n" +
                    "  -d '{\"pairingCode\":\"FICTION-2486\"}'",
            ),
            copies("cli"),
        )
    }

    private val pin = PairingCertificatePin("sha256:AA:BB", "sha256//Zm9v")

    @Test
    fun `at the gateway's own certificate every command carries what it is trusted by`() {
        val url = "https://192.168.1.20:7600"
        fun steps(kind: String, pin: PairingCertificatePin?) = pairingSteps(kind, url, "FICTION-2486", pin)
        assertEquals(
            listOf(
                "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url $url --trust-fingerprint sha256:AA:BB",
                "omnesis pair FICTION-2486 --gateway-url $url --save ~/.config/omnesis/collector-token --trust-fingerprint sha256:AA:BB",
            ),
            steps("collector", pin).map { it.copy },
        )
        val (cli, curl) = steps("cli", pin).map { it.copy }
        assertEquals("omnesis pair FICTION-2486 --gateway-url $url --trust-fingerprint sha256:AA:BB", cli)
        assertTrue(curl, curl.startsWith("curl --insecure --pinnedpubkey 'sha256//Zm9v' -X POST $url/devices/pair \\\n"))
        assertTrue(agentConnectCommands(url, "FICTION-2486", pin).all { it.endsWith(" --code FICTION-2486 --trust-fingerprint sha256:AA:BB") })
        val (redeem, http) = integrationRedeemCommands(url, "FICTION-2486", pin)
        assertTrue(redeem, redeem.endsWith("integration.token --trust-fingerprint sha256:AA:BB"))
        assertTrue(http!!, http.startsWith("curl --insecure --pinnedpubkey 'sha256//Zm9v' "))

        // What the flag is for is said once, and only where there is one.
        listOf("cli", "collector").forEach { kind ->
            assertEquals(listOf(pinNote(pin)), steps(kind, pin).mapNotNull { it.note })
            assertEquals(emptyList<DeviceText>(), steps(kind, null).mapNotNull { it.note })
        }
        // The browser decides for itself about the page it opens.
        assertEquals(steps("portal", null), steps("portal", pin))
    }

    @Test
    fun `without the certificate's public key there is no request to run`() {
        val unknown = PairingCertificatePin("sha256:AA:BB")
        assertEquals(listOf("omnesis pair FICTION-2486 --gateway-url https://192.168.1.20:7600 --trust-fingerprint sha256:AA:BB"), pairingSteps("cli", "https://192.168.1.20:7600", "FICTION-2486", unknown).map { it.copy })
        assertEquals(null, integrationRedeemCommands("https://192.168.1.20:7600", "FICTION-2486", unknown).second)
    }

    @Test
    fun `an integration falls back to this phone's address only when the gateway offers no judgement`() {
        assertTrue(integrationAddressUnknown(null, "not found"))
        assertTrue(integrationAddressUnknown(PairingAddressPlan(), null))
        assertFalse("Still asking", integrationAddressUnknown(null, null))
        assertFalse(integrationAddressUnknown(PairingAddressPlan(null, listOf(lan), lan.gatewayUrl), null))
        assertFalse("Every address was refused", integrationAddressUnknown(PairingAddressPlan(null, listOf(refused)), null))
        listOf("cli", "collector", "agent", "integration").forEach { assertTrue(it, redeemedByCommand(it)) }
        listOf("portal", "browser", "ios", "android", null).forEach { assertFalse("$it", redeemedByCommand(it)) }
    }

    @Test
    fun `a code's time left reads as minutes and seconds until it is used up`() {
        assertEquals("8:59", pairingTimeLeft(539_900, 0))
        assertEquals("0:05", pairingTimeLeft(15_000, 10_000))
        assertEquals(null, pairingTimeLeft(10_000, 10_000))
    }

    @Test
    fun `the row over the other addresses says what is under it`() {
        assertEquals(R.string.pair_alternatives, pairAlternativesTitle(plan))
        assertEquals(R.string.pair_alternatives_refused, pairAlternativesTitle(PairingAddressPlan("ios", listOf(lan, refused), lan.gatewayUrl)))
        assertEquals(null, pairAlternativesTitle(PairingAddressPlan("ios", listOf(lan), lan.gatewayUrl)))
        // Only a usable address is ever marked as the recommendation.
        assertEquals("Tailscale IP · 100.64.0.7", pairAddressTitle(refused, plan.copy(recommendedUrl = refused.gatewayUrl)))
    }

    @Test
    fun `agent pair kind is offered without experimental mode`() {
        assertEquals(listOf("collector", "cli", "portal", "ios", "android", "agent", "browser"), pairKinds(ownerActions = false))
    }

    @Test
    fun `an integration is offered where the gateway takes its level from the phone`() {
        assertEquals(listOf("collector", "cli", "portal", "ios", "android", "agent", "integration", "browser"), pairKinds(ownerActions = true))
        assertFalse(DevicePairingRequest("integration", name = "  ").ready)
        assertEquals("Desk bridge", DevicePairingRequest("integration", name = " Desk bridge ").integrationName)
        assertEquals(null, DevicePairingRequest("cli", name = "Desk bridge").integrationName)
    }

    @Test
    fun `an integration redeems its code with the CLI or a request`() {
        val (cli, http) = integrationRedeemCommands("https://gateway.example:7600/", "FICTION-2486")
        assertEquals("omnesis devices redeem FICTION-2486 --gateway-url https://gateway.example:7600 --save ~/.config/omnesis/integration.token", cli)
        assertEquals(
            "curl -X POST https://gateway.example:7600/devices/pair \\\n  -H 'Content-Type: application/json' \\\n  -d '{\"pairingCode\":\"FICTION-2486\",\"kind\":\"integration\"}'",
            http,
        )
    }

    @Test
    fun `agent pair result uses only supported harness connect commands`() {
        assertEquals(
            listOf(
                "omnesis connect openclaw --gateway-url https://gateway.example:7600 --code FICTION-2486",
                "omnesis connect hermes --gateway-url https://gateway.example:7600 --code FICTION-2486",
            ),
            agentConnectCommands("https://gateway.example:7600/", "FICTION-2486"),
        )
    }
}
