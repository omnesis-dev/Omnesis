// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.*

// How each common agent adds this gateway, with the gateway's own values filled in. An agent that runs on a computer
// gets commands to copy there; one set up in an app or on a website gets a note about the address. Signing in is
// always the agent's own, so nothing here carries a credential but the one-time pairing code of an integration.

/** Text to copy to where the agent runs. */
internal data class AgentCommand(val title: AccessWords, val value: String)

/** Why an agent cannot use the chosen address. [another] says a different address on the list would serve it. */
internal sealed interface AgentBlock {
    /** The Omnesis address cannot be used right now, by any agent. */
    data class Relay(val state: AgentRelayAddress.State, val another: Boolean) : AgentBlock
    data class Tailnet(val state: AgentTailscaleDevice.State, val another: Boolean) : AgentBlock
    data class PrivateAddress(val another: Boolean) : AgentBlock
    data class Port(val port: Int, val another: Boolean) : AgentBlock
    data object CertificatePending : AgentBlock
    /** The address presents a certificate the agent will not accept. */
    data class Certificate(val selfSigned: Boolean) : AgentBlock
    /** [machinePlain] says the gateway's own computer has an address that needs no certificate, where the agent could run instead. */
    data class HomeCertificate(@StringRes val reason: Int, val machinePlain: Boolean = false) : AgentBlock
    /** The gateway's certificate does not name [host], so a managed integration would use up its code and then refuse. */
    data class Unnamed(val host: String, val remedy: UnnamedRemedy) : AgentBlock

    enum class UnnamedRemedy { PICK_ANOTHER, ELSEWHERE, CERTIFICATE }

    /** What is wrong, what it means for [name], and what to do about it. */
    fun lines(name: String): List<AccessWords> = when (this) {
        is Relay -> listOf(accessWords(state.problem), accessWords(R.string.access_guide_block_not_answering), remedy(another, R.string.access_guide_check_relay))
        is Tailnet -> internet(name, accessWords(state.problem), another)
        is PrivateAddress -> internet(name, accessWords(R.string.access_guide_block_private), another)
        is Port -> listOf(accessWords(R.string.access_guide_block_port, port.toString()), accessWords(R.string.access_guide_block_port_detail, name), remedy(another))
        CertificatePending -> listOf(accessWords(R.string.access_guide_block_pending), accessWords(R.string.access_guide_block_pending_detail, name))
        is Certificate -> listOf(
            accessWords(R.string.access_guide_block_untrusted),
            accessWords(if (selfSigned) R.string.access_guide_block_self_signed else R.string.access_guide_block_unknown_authority, name),
            accessWords(R.string.access_guide_block_trusted_remedy),
        )
        is HomeCertificate -> listOf(accessWords(R.string.access_guide_block_home, name), accessWords(reason),
            if (machinePlain) accessWords(R.string.access_guide_block_home_remedy)
            else accessWords(R.string.access_guide_block_home_only_away, accessWords(R.string.gateway_settings_connectivity)))
        is Unnamed -> listOf(accessWords(R.string.access_guide_block_unnamed, name), accessWords(R.string.access_guide_block_unnamed_detail, host)) + when (remedy) {
            UnnamedRemedy.PICK_ANOTHER -> listOf(accessWords(R.string.access_guide_pick_another))
            UnnamedRemedy.ELSEWHERE -> listOf(accessWords(R.string.access_guide_unnamed_elsewhere, accessWords(AgentLocation.AWAY.title)))
            // Given as a link, which the page adds.
            UnnamedRemedy.CERTIFICATE -> emptyList()
        }
    }

    private fun internet(name: String, title: AccessWords, another: Boolean) =
        listOf(title, accessWords(R.string.access_guide_cannot_use, name), remedy(another))

    private fun remedy(another: Boolean, @StringRes otherwise: Int = R.string.access_guide_publish) =
        accessWords(if (another) R.string.access_guide_pick_another else otherwise)
}

/**
 * The setting that makes an agent accept the gateway's certificate, applied before its own commands. [savedAs]
 * names the certificate in the home folder of the agent's computer; null when the file is already on the
 * gateway's computer, where the agent runs. [authority] says the file is mkcert's authority, which vouches for
 * more than this gateway.
 */
internal data class AgentTrustStep(val command: String, val variable: String, val savedAs: String?, val authority: Boolean)

/**
 * One agent's setup. [name] is the product's own, which is also the name its logo is found by. [alternatives]
 * says the commands are ways to do the same thing, rather than steps. [pairs] marks an integration whose machine
 * is paired as a device before it signs in. [reach] is what an address that works means for an agent that connects
 * over the Internet. [tailscale] says the agent's computer has to be on the owner's Tailscale network first.
 */
internal data class AgentSetup(
    val id: String, val name: String, val docsAnchor: String,
    val commands: List<AgentCommand> = emptyList(), val alternatives: Boolean = false,
    val note: AccessWords? = null, val headless: Headless? = null, val pairs: Boolean = false,
    val reach: AccessWords? = null, val tailscale: AccessWords? = null, val trust: AgentTrustStep? = null, val block: AgentBlock? = null,
) {
    /** Signing in where the agent's machine has no browser. */
    data class Headless(val note: AccessWords, val command: String? = null)
}

/** What decides whether an agent can use an address. [trust] is null for one that asks before accepting a certificate. */
private data class AgentNeeds(val hosted: Boolean = false, val standardPortOnly: Boolean = false, val trust: Trust? = null) {
    /**
     * [kinds] are the certificate kinds its [variable] works for. [replacesAuthorities] says the setting may replace
     * the authorities the agent already trusts, so that it is only offered on the gateway's own computer. An agent
     * with no setting of its own takes no certificate but a publicly trusted one.
     */
    data class Trust(val variable: String = "", val kinds: List<String> = emptyList(), val replacesAuthorities: Boolean = false)
}

private data class AgentDraft(val setup: AgentSetup, val needs: AgentNeeds = AgentNeeds())

/**
 * The agents the guide lists for one location, in the portal's order. Those connecting over the Internet are left
 * out at home and on the gateway's computer, which they could never reach.
 */
internal fun AgentConnectGuide.setups(
    location: AgentLocation, address: AgentAddress, harness: AgentHarnessAddress? = null, pairingCode: String? = null,
): List<AgentSetup> {
    val machine = harness ?: harnessAddresses(location, address).firstOrNull()
    return drafts(address.resource, machine, pairingCode)
        .filter { location == AgentLocation.AWAY || !it.needs.hosted }
        .filter { !it.setup.pairs || machine != null }
        .map { finished(it, location, address, machine) }
}

private fun AgentConnectGuide.finished(draft: AgentDraft, location: AgentLocation, address: AgentAddress, machine: AgentHarnessAddress?): AgentSetup {
    val (setup, needs) = draft
    val certificate = needs.trust?.let { certificateAnswer(it, location, address) }
    val block = addressBlock(needs, location, address)
        ?: machine?.takeIf { setup.pairs && !it.named }?.let { unnamedBlock(it, location, address) }
        ?: certificate as? AgentBlock
    if (block != null) return setup.copy(commands = emptyList(), note = null, headless = null, block = block)
    val tailnet = !needs.hosted && needsTailscale(setup.pairs, location, address, machine)
    return setup.copy(
        trust = certificate as? AgentTrustStep, reach = if (needs.hosted) reach(setup.name, needs, address) else null,
        tailscale = if (tailnet) accessWords(if (setup.pairs) R.string.access_guide_tailscale_to_pair else R.string.access_guide_tailscale_to_connect, setup.name) else null,
    )
}

/** Whether the agent's own computer has to be on the owner's Tailscale network, to pair or else to connect. */
private fun needsTailscale(pairs: Boolean, location: AgentLocation, address: AgentAddress, machine: AgentHarnessAddress?): Boolean = when {
    pairs -> machine?.tailnetOnly == true
    location == AgentLocation.AWAY -> address.kind is AgentAddress.Kind.Tailnet
    else -> machine?.tailnetOnly == true && address.resource.startsWith("https:")
}

private fun AgentConnectGuide.unnamedBlock(machine: AgentHarnessAddress, location: AgentLocation, address: AgentAddress): AgentBlock {
    val listed = if (location == AgentLocation.AWAY && !awaySelectable) emptyList() else addresses(location) - address
    return AgentBlock.Unnamed(hostOf(machine.gatewayUrl).orEmpty(), when {
        listed.any { namesAddress(location, it) } -> AgentBlock.UnnamedRemedy.PICK_ANOTHER
        location != AgentLocation.AWAY && awayNamed -> AgentBlock.UnnamedRemedy.ELSEWHERE
        else -> AgentBlock.UnnamedRemedy.CERTIFICATE
    })
}

private fun AgentConnectGuide.addressBlock(needs: AgentNeeds, location: AgentLocation, address: AgentAddress): AgentBlock? {
    if (location != AgentLocation.AWAY) return null
    val others = if (awaySelectable) addresses(AgentLocation.AWAY) - address else emptyList()
    val another = if (needs.hosted) others.any { it.servesHosted(needs.standardPortOnly) } else others.isNotEmpty()
    val kind = address.kind
    if (kind is AgentAddress.Kind.Relay && kind.state != AgentRelayAddress.State.READY) return AgentBlock.Relay(kind.state, another)
    if (!needs.hosted) return null
    if (kind is AgentAddress.Kind.Tailnet) return AgentBlock.Tailnet(kind.state, another)
    if (kind == AgentAddress.Kind.Network) return AgentBlock.PrivateAddress(another)
    val port = customPort(address.resource).takeIf { needs.standardPortOnly } ?: return null
    return AgentBlock.Port(port, another)
}

private fun reach(name: String, needs: AgentNeeds, address: AgentAddress): AccessWords = accessWords(when {
    address.kind != AgentAddress.Kind.Own -> R.string.access_guide_reachable
    needs.standardPortOnly -> R.string.access_guide_must_be_reachable_443
    else -> R.string.access_guide_must_be_reachable
}, name)

/** Null when the agent accepts the address's certificate, else the [AgentTrustStep] that makes it, or the [AgentBlock] when nothing does. */
private fun AgentConnectGuide.certificateAnswer(trust: AgentNeeds.Trust, location: AgentLocation, address: AgentAddress): Any? {
    // Only an explicit answer counts: a gateway that does not say leaves the agent's setup in place.
    val entry = presented(location, address)?.takeIf { it.publiclyTrusted == false } ?: return null
    val certificate = oauth.certificate?.takeIf { entry.servedByGateway == true }
    // Trusting a certificate does not make it name the address, which every agent checks too.
    val file = certificate?.trustFile?.takeIf { certificate.kind in trust.kinds && entry.namesAddress != false }
    if (location == AgentLocation.HOME) {
        if (trust.replacesAuthorities) return AgentBlock.HomeCertificate(R.string.access_guide_home_replaces_authorities, machineIsPlain)
        if (file == null) return AgentBlock.HomeCertificate(
            if (certificate?.kind == "self-signed") R.string.access_guide_home_self_signed else R.string.access_guide_home_unknown_authority, machineIsPlain,
        )
        val saved = certificateFileName(certificate)
        return AgentTrustStep("export ${trust.variable}=\"\$HOME/$saved\"", trust.variable, saved, certificate.kind == "mkcert")
    }
    if (file != null) return AgentTrustStep("export ${trust.variable}=${shellQuoted(file)}", trust.variable, null, false)
    return if (entry.certificatePending == true) AgentBlock.CertificatePending else AgentBlock.Certificate(certificate?.kind == "self-signed")
}

private fun AgentConnectGuide.drafts(resource: String, harness: AgentHarnessAddress?, pairingCode: String?): List<AgentDraft> {
    val url = shellQuoted(resource)
    fun words(@StringRes id: Int) = accessWords(id)
    fun paste(name: String, text: String) = listOf(AgentCommand(accessWords(R.string.access_guide_paste_into, name), text))
    return listOf(
        AgentDraft(AgentSetup("claude-code", "Claude Code", "claude-code",
            commands = listOf(
                AgentCommand(words(R.string.access_guide_install_plugin), "claude plugin marketplace add omnesis-dev/Omnesis --sparse .claude-plugin plugins/omnesis-claude" +
                    " && claude plugin install omnesis@omnesis --config omnesis_mcp_url=$url"),
                AgentCommand(words(R.string.access_guide_only_add_server), "claude mcp add --transport http --scope user omnesis $url"),
            ),
            alternatives = true, note = words(R.string.access_guide_claude_code_note), headless = AgentSetup.Headless(words(R.string.access_guide_claude_code_headless)),
        ), AgentNeeds(trust = AgentNeeds.Trust("NODE_EXTRA_CA_CERTS", listOf("mkcert")))),
        AgentDraft(AgentSetup("codex", "Codex", "codex",
            commands = listOf(
                AgentCommand(words(R.string.access_guide_add_server), "codex mcp add omnesis --url $url --oauth-resource $url"),
                AgentCommand(words(R.string.access_guide_add_skills), "codex plugin marketplace add omnesis-dev/Omnesis --sparse .agents/plugins --sparse plugins/omnesis" +
                    " && codex plugin add omnesis@omnesis"),
            ),
            note = words(R.string.access_guide_codex_note), headless = AgentSetup.Headless(words(R.string.access_guide_codex_headless), "codex mcp login omnesis --no-browser"),
        ), AgentNeeds(trust = AgentNeeds.Trust("SSL_CERT_FILE", listOf("mkcert", "self-signed"), replacesAuthorities = true))),
        AgentDraft(AgentSetup("chatgpt", "ChatGPT", "chatgpt", note = words(R.string.access_guide_chatgpt_note)), AgentNeeds(hosted = true, standardPortOnly = true)),
        AgentDraft(AgentSetup("claude-apps", "Claude apps", "claude-desktop", note = words(R.string.access_guide_claude_note)), AgentNeeds(hosted = true)),
        AgentDraft(AgentSetup("grok-bot", "Grok bot", "grok-bot",
            commands = paste("Grok bot", "Please connect to Omnesis using my MCP server at $resource and authenticate with OAuth.")), AgentNeeds(hosted = true)),
        AgentDraft(AgentSetup("muse", "Muse", "muse",
            commands = paste("Muse", "Please install this MCP server in Muse: $resource (Omnesis). Authenticate with OAuth.")), AgentNeeds(hosted = true)),
        AgentDraft(AgentSetup("antigravity", "Antigravity", "antigravity",
            commands = listOf(AgentCommand(words(R.string.access_guide_add_server), "agy mcp add omnesis $url")), note = words(R.string.access_guide_antigravity_note)),
            // It takes authorities from the system's store alone.
            AgentNeeds(trust = AgentNeeds.Trust())),
        AgentDraft(harnessSetup("openclaw", "OpenClaw", harness, pairingCode)),
        AgentDraft(harnessSetup("hermes", "Hermes", harness, pairingCode)),
    )
}

private fun AgentConnectGuide.harnessSetup(id: String, name: String, harness: AgentHarnessAddress?, pairingCode: String?): AgentSetup {
    val flags = buildString {
        append("--gateway-url ").append(shellQuoted(harness?.gatewayUrl.orEmpty()))
        pairingCode?.let { append(" --code ").append(shellQuoted(it)) }
        if (harness?.servedByGateway == true) oauth.tlsFingerprintSha256?.let { append(" --trust-fingerprint sha256:").append(it) }
    }
    return AgentSetup(id, name, "harness-install",
        commands = listOf(
            AgentCommand(accessWords(R.string.access_guide_omnesis_missing), "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --$id $flags"),
            AgentCommand(accessWords(R.string.access_guide_omnesis_installed), "omnesis connect $id $flags"),
        ),
        alternatives = true, note = accessWords(R.string.access_guide_harness_note, name, name), pairs = true)
}

/** The agent devices a new pairing code could reconnect: the paired devices of that integration, most recently active first. */
internal fun reconnectableDevices(devices: List<DeviceRecord>, harness: String): List<DeviceRecord> =
    devices.filter { it.kind == "agent" && it.capabilities?.agentIntegration?.harness == harness }
        .sortedByDescending { it.lastSeenAt ?: it.pairedAt }

/** The name the gateway's certificate is saved under on another computer, which the trust step expects. */
internal fun certificateFileName(certificate: AccessOAuthAddresses.Certificate?): String =
    if (certificate?.kind == "mkcert") "omnesis-gateway-ca.pem" else "omnesis-gateway.pem"

internal fun connectDocs(anchor: String): String = "https://omnesis.dev/docs/connect#$anchor"

internal const val CERTIFICATE_DOCS = "https://omnesis.dev/docs/setup#certificates"

private val SHELL_SAFE = Regex("^[A-Za-z0-9_./:@%+=,-]+$")

/** POSIX single quoting, so a value can never split a pasted command. */
internal fun shellQuoted(value: String): String =
    if (SHELL_SAFE.matches(value)) value else "'" + value.replace("'", "'\\''") + "'"

/** What changed on the overview since the guide opened: a sign-in waiting for the owner, or the newest agent they let in. */
internal data class AgentArrival(
    val request: AccessPendingRequest? = null,
    /** An agent that may connect, but has not finished signing in. */
    val allowed: String? = null,
    /** An agent that signed in. */
    val connection: String? = null,
) {
    companion object {
        fun since(baseline: AccessOverview, now: AccessOverview): AgentArrival {
            val waited = baseline.pendingRequests.map { it.id }.toSet()
            val known = signIns(baseline).map { it.id to it.pending }.toSet()
            // One that had its permission before and signs in now has arrived too; one still waiting has not changed.
            val newest = signIns(now).filter { (it.id to it.pending) !in known }.maxByOrNull { it.createdAt }
            return AgentArrival(
                now.pendingRequests.firstOrNull { it.id !in waited },
                allowed = newest?.takeIf { it.pending }?.name,
                connection = newest?.takeUnless { it.pending }?.name,
            )
        }

        private class SignIn(val id: String, val name: String, val pending: Boolean, val createdAt: Long)

        /** The gateway lists a sign-in from the moment the owner allows it, pending until the agent finishes. */
        private fun signIns(overview: AccessOverview): List<SignIn> =
            overview.principals.filter { it.revokedAt == null && it.kind == "interactive" }.flatMap { principal ->
                val listed = principal.grants.filter { it.revokedAt == null }.flatMap { it.credentials }
                if (listed.isEmpty()) listOf(SignIn(principal.id, principal.name, pending = true, createdAt = 0))
                else listed.filter { it.revokedAt == null }.map { SignIn(it.id, principal.name, it.status == "pending", it.createdAt ?: 0) }
            }
    }
}
