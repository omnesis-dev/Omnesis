// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.*
import java.net.URI

// Which address an agent uses to reach this gateway, and whether it can: pure state behind the connect guide.
// The portal's Connect an agent dialog and iOS decide the same.

/** Where the agent runs, which decides the addresses it can use. */
internal enum class AgentLocation(@StringRes val title: Int, @StringRes val detail: Int) {
    /** On the gateway's own computer, through a plain address that needs no certificate. */
    MACHINE(R.string.access_guide_location_machine, R.string.access_guide_location_machine_detail),
    /** On another computer of the home network, once agents there may sign in. */
    HOME(R.string.access_guide_location_home, R.string.access_guide_location_home_detail),
    /** Anywhere else, including the agents that connect from their maker's servers. */
    AWAY(R.string.access_guide_location_away, R.string.access_guide_location_away_detail),
}

/** The gateway's Omnesis address, reached through the relay. [State.NONE] when nothing is known about it. */
internal data class AgentRelayAddress(val state: State = State.NONE, val url: String? = null) {
    enum class State(@StringRes val problem: Int) {
        NONE(R.string.access_guide_relay_disconnected),
        NOT_CONNECTED(R.string.access_guide_relay_disconnected),
        READY(R.string.access_guide_relay_disconnected),
        CHECKING(R.string.access_guide_relay_checking),
        OFF(R.string.access_guide_relay_off),
        DISCONNECTED(R.string.access_guide_relay_disconnected),
        UNREACHABLE(R.string.access_guide_relay_unreachable),
    }

    companion object {
        /** An address the gateway does not list among those it authorizes is never offered: signing in there is refused. */
        fun of(status: CloudRelayStatus?, oauth: AccessOAuthAddresses): AgentRelayAddress {
            if (status == null) return AgentRelayAddress()
            val url = httpsAddress(status.publicMcp?.url)
                ?: return AgentRelayAddress(if (status.serviceConfigured == true) State.NOT_CONNECTED else State.NONE)
            if (oauth.authorized.none { sameAddress(it.resource, url) }) return AgentRelayAddress()
            val state = when {
                status.enabled != true -> State.OFF
                status.publicMcp?.ready == true -> State.READY
                status.publicMcp?.lastError != null -> State.UNREACHABLE
                status.tunnel?.state == "online" -> State.CHECKING
                else -> State.DISCONNECTED
            }
            return AgentRelayAddress(state, url)
        }
    }
}

/** The address of the gateway's own Tailscale device. [State.ON] when it also answers from the Internet. */
internal data class AgentTailscaleDevice(val state: State = State.NONE, val url: String? = null) {
    enum class State(@StringRes val problem: Int) {
        NONE(R.string.access_guide_tailnet_only),
        ON(R.string.access_guide_tailnet_only),
        STARTING(R.string.access_guide_tailscale_starting),
        REFUSED(R.string.access_guide_tailscale_refused),
        OFF(R.string.access_guide_tailnet_only),
    }

    companion object {
        fun of(device: AgentTailscaleAddress?, oauth: AccessOAuthAddresses): AgentTailscaleDevice {
            if (device?.connection != "connected") return AgentTailscaleDevice()
            val origin = originOf(device.url) ?: return AgentTailscaleDevice()
            val url = oauth.authorized.firstOrNull { originOf(it.resource) == origin }?.resource ?: return AgentTailscaleDevice()
            return AgentTailscaleDevice(when (device.publicAccess?.state) {
                "on" -> State.ON
                "starting" -> State.STARTING
                "needs-enable", "unavailable" -> State.REFUSED
                else -> State.OFF
            }, url)
        }
    }
}

/** One address the guide offers, and who can reach it. */
internal data class AgentAddress(val resource: String, val kind: Kind) {
    sealed interface Kind {
        data class Relay(val state: AgentRelayAddress.State) : Kind
        /** The gateway's Tailscale device, answering from the Internet. */
        data object Tailscale : Kind
        /** Reachable only on the owner's Tailscale network, with why. */
        data class Tailnet(val state: AgentTailscaleDevice.State) : Kind
        /** An address the gateway knows to be on the Internet. */
        data object Published : Kind
        /** A public-looking address of the owner's own; the gateway cannot tell whether it answers. */
        data object Own : Kind
        data object Network : Kind
        data object Machine : Kind
    }

    /** Whether an agent connecting over the Internet can use it now. */
    fun servesHosted(standardPortOnly: Boolean): Boolean =
        !(standardPortOnly && customPort(resource) != null) &&
            (kind == Kind.Published || kind == Kind.Own || kind == Kind.Tailscale || kind == Kind.Relay(AgentRelayAddress.State.READY))

    /** Who can reach the address, as the list of addresses names it. */
    @get:StringRes
    val label: Int
        get() = when (kind) {
            is Kind.Relay -> when (kind.state) {
                AgentRelayAddress.State.OFF -> R.string.access_guide_address_relay_off
                AgentRelayAddress.State.CHECKING -> R.string.access_guide_address_relay_checking
                AgentRelayAddress.State.DISCONNECTED -> R.string.access_guide_address_relay_disconnected
                AgentRelayAddress.State.UNREACHABLE -> R.string.access_guide_address_relay_unreachable
                else -> R.string.access_guide_address_relay
            }
            Kind.Tailscale -> R.string.access_guide_address_tailscale_public
            is Kind.Tailnet -> R.string.access_guide_address_tailnet
            Kind.Published, Kind.Own -> R.string.access_guide_address_public
            Kind.Network -> R.string.access_guide_address_network
            Kind.Machine -> R.string.access_guide_address_machine
        }
}

/** An address a managed integration's machine pairs against. */
internal data class AgentHarnessAddress(
    val gatewayUrl: String, val servedByGateway: Boolean, val direct: Boolean,
    /** Whether the certificate there names the address: the machine refuses one that does not, pinned or not. */
    val named: Boolean = true,
    /** Whether the machine has to be on the owner's Tailscale network to pair there. */
    val tailnetOnly: Boolean = false,
) {
    constructor(entry: AccessOAuthAddresses.Resource) : this(
        gatewayUrlOf(entry.resource), entry.servedByGateway == true, entry.direct == true,
        named = entry.namesAddress != false, tailnetOnly = entry.pairsOnTailnetOnly == true,
    )

    val rank: Int get() = (if (named) 4 else 0) + (if (direct) 2 else 0) + (if (servedByGateway) 1 else 0)
}

/** Every address of one gateway, as the guide offers them by location. */
internal data class AgentConnectGuide(
    val oauth: AccessOAuthAddresses,
    val relay: AgentRelayAddress = AgentRelayAddress(),
    val tailscale: AgentTailscaleDevice = AgentTailscaleDevice(),
) {
    private val awayAddresses: List<AgentAddress> =
        (listOf(oauth.resource) + oauth.resources.orEmpty().map { it.resource }).distinct()
            .map { AgentAddress(it, kindOf(it)) }
            .filter { it.kind != AgentAddress.Kind.Machine }

    /** Away from home when the gateway has an address there, else its own computer. */
    val initialLocation: AgentLocation get() = if (awayAddresses.isEmpty()) AgentLocation.MACHINE else AgentLocation.AWAY

    /** A gateway older than v0.8 names no address by location, so an address missing here says nothing about it. */
    val predatesLocations: Boolean get() = oauth.thisComputer == null

    /** Whether other computers of the home network can reach the gateway at all. */
    val homeOffered: Boolean get() = oauth.homeNetwork != null
    val homeAllowed: Boolean get() = oauth.homeNetwork?.allowed == true

    /**
     * Whether the owner picks between the addresses away from home: there is more than one, and an Omnesis or a
     * Tailscale address among them. Otherwise there is one lead address and nothing to pick.
     */
    val awaySelectable: Boolean
        get() = awayAddresses.size > 1 && (
            relay.state != AgentRelayAddress.State.NONE || tailscale.state != AgentTailscaleDevice.State.NONE ||
                oauth.resources.orEmpty().any { it.tailscaleHost != null }
            )

    /** Whether some address away from home answers with a certificate that names it. */
    val awayNamed: Boolean
        get() = awayAddresses.any {
            (it.kind !is AgentAddress.Kind.Relay || it.kind.state == AgentRelayAddress.State.READY) && namesAddress(AgentLocation.AWAY, it)
        }

    /** Whether the machine address is the plain one, which presents no certificate. */
    val machineIsPlain: Boolean get() = oauth.thisComputer?.state == "listening" && oauth.thisComputer?.resource != null

    /** Why the plain address for agents on the gateway's computer is not the one given; null when it is. */
    val machineProblem: AccessWords?
        get() {
            if (machineIsPlain) return null
            val port = oauth.thisComputer?.port?.toString().orEmpty()
            return when (oauth.thisComputer?.state) {
                "port-in-use" -> accessWords(R.string.access_guide_machine_port_in_use, port)
                "failed" -> accessWords(R.string.access_guide_machine_failed, port)
                "container" -> accessWords(R.string.access_guide_machine_container)
                "starting" -> accessWords(R.string.access_guide_machine_starting)
                else -> accessWords(R.string.access_guide_machine_off)
            }
        }

    /**
     * Whether the address standing in for the plain one asks an agent to trust its certificate, which the owner
     * is told where freeing the plain address's port would spare them that.
     */
    val machineNeedsTrust: Boolean
        get() = oauth.thisComputer?.state == "port-in-use" &&
            machineResource?.let { machineEntry(it).publiclyTrusted != true } == true

    fun addresses(location: AgentLocation): List<AgentAddress> = when (location) {
        AgentLocation.MACHINE -> listOfNotNull(machineResource?.let { AgentAddress(it, AgentAddress.Kind.Machine) })
        AgentLocation.HOME ->
            if (homeAllowed) oauth.homeNetwork?.resources.orEmpty().map { AgentAddress(it.resource, AgentAddress.Kind.Network) } else emptyList()
        AgentLocation.AWAY -> if (awaySelectable) awayAddresses else awayAddresses.take(1)
    }

    /**
     * The address selected until the owner picks another: one they published themselves, then a ready Omnesis
     * address, then the public address of the Tailscale device, then the one the gateway leads with.
     */
    fun initialAddress(location: AgentLocation): AgentAddress? {
        val options = addresses(location)
        if (location != AgentLocation.AWAY || !awaySelectable) return options.firstOrNull()
        return options.firstOrNull { it.kind == AgentAddress.Kind.Published || it.kind == AgentAddress.Kind.Own }
            ?: options.firstOrNull { it.kind == AgentAddress.Kind.Relay(AgentRelayAddress.State.READY) }
            ?: options.firstOrNull { it.kind == AgentAddress.Kind.Tailscale }
            ?: options.firstOrNull()
    }

    /**
     * The addresses a managed integration's machine can pair against. The gateway's own listener comes first,
     * then any address presenting its certificate, because the machine can check that one. An address its
     * certificate does not name is left out while another would do.
     */
    fun harnessAddresses(location: AgentLocation, address: AgentAddress): List<AgentHarnessAddress> = when (location) {
        AgentLocation.MACHINE -> {
            val url = oauth.thisComputer?.gatewayUrl ?: gatewayUrlOf(address.resource)
            if (!url.startsWith("https:")) emptyList()
            else {
                val entry = machineEntry("$url/mcp")
                // The gateway's computer reaches its own Tailscale address whether or not another one could.
                listOf(AgentHarnessAddress(entry).let { if (entry.tailscaleHost == null) it else it.copy(tailnetOnly = false) })
            }
        }
        AgentLocation.HOME -> oauth.homeNetwork?.resources.orEmpty().filter { it.resource == address.resource }.map(::AgentHarnessAddress)
        AgentLocation.AWAY -> {
            // Best first, and in the gateway's order where two are as good.
            val ranked = oauth.authorized.map(::AgentHarnessAddress).sortedByDescending { it.rank }
            val picked = ranked.filter { it.gatewayUrl == gatewayUrlOf(address.resource) }
            if (awaySelectable && picked.isNotEmpty()) picked else ranked.filter { it.named }.ifEmpty { ranked }
        }
    }

    /** What the chosen address presents to an agent that dials it. */
    fun presented(location: AgentLocation, address: AgentAddress): AccessOAuthAddresses.Resource? = when (location) {
        AgentLocation.AWAY -> entry(address.resource)
        AgentLocation.HOME -> oauth.homeNetwork?.resources?.firstOrNull { it.resource == address.resource }
        AgentLocation.MACHINE ->
            if (machineIsPlain) null else machineEntry(address.resource)
    }

    /** Whether the certificate at an address names it. Only an explicit no counts: an older gateway does not say. */
    fun namesAddress(location: AgentLocation, address: AgentAddress): Boolean = presented(location, address)?.namesAddress != false

    /**
     * What an address for agents on the gateway's computer presents: as the gateway found it where it lists the
     * address; otherwise it is a loopback one, which no public authority vouches for.
     */
    private fun machineEntry(resource: String) = entry(resource) ?: AccessOAuthAddresses.Resource(
        resource, servedByGateway = true, direct = true, publiclyTrusted = false, namesAddress = oauth.thisComputer?.namesAddress,
    )

    private fun entry(resource: String) = oauth.resources?.firstOrNull { it.resource == resource || sameAddress(it.resource, resource) }

    private val machineResource: String?
        get() = when {
            machineIsPlain -> oauth.thisComputer?.resource
            oauth.thisComputer?.gatewayUrl != null -> "${oauth.thisComputer?.gatewayUrl}/mcp"
            oauth.loopbackOnly == true && isLoopback(oauth.resource) -> oauth.resource
            else -> null
        }

    private fun kindOf(resource: String): AgentAddress.Kind {
        relay.url?.let { if (sameAddress(resource, it)) return AgentAddress.Kind.Relay(relay.state) }
        tailscale.url?.let {
            if (sameAddress(resource, it)) return if (tailscale.state == AgentTailscaleDevice.State.ON) AgentAddress.Kind.Tailscale else AgentAddress.Kind.Tailnet(tailscale.state)
        }
        if (isLoopback(resource)) return AgentAddress.Kind.Machine
        return when (entry(resource)?.tailscaleHost) {
            "private" -> AgentAddress.Kind.Tailnet(AgentTailscaleDevice.State.OFF)
            "public" -> AgentAddress.Kind.Published
            else -> if (isPrivateAddress(resource)) AgentAddress.Kind.Network else AgentAddress.Kind.Own
        }
    }
}

/** The gateway's own origin behind an MCP address. */
internal fun gatewayUrlOf(resource: String): String = resource.removeSuffix("/mcp")

private fun uriOf(value: String?): URI? = value?.let { runCatching { URI(it) }.getOrNull() }

/** The port an address names when it is not the standard one. */
internal fun customPort(resource: String): Int? = uriOf(resource)?.port?.takeIf { it != -1 && it != 443 }

/** The host an address names, with its port when it is not the standard one. */
internal fun authorityOf(url: String): String = uriOf(url)?.let { uri -> uri.host.orEmpty() + (customPort(url)?.let { ":$it" } ?: "") }.orEmpty()

private fun hostOf(resource: String): String? = uriOf(resource)?.host?.lowercase()?.removeSurrounding("[", "]")

internal fun isLoopback(resource: String): Boolean = hostOf(resource) in setOf("localhost", "127.0.0.1", "::1")

private val PRIVATE_SUFFIXES = listOf(".local", ".internal", ".lan", ".home.arpa", ".localhost")
private val PRIVATE_IPV6 = Regex("^(f[cd]|fe[89ab])")

/**
 * Whether an address can only be reached from the gateway's own networks: loopback, link-local, the private and
 * carrier-grade ranges, IPv6 unique-local and the reserved private DNS suffixes.
 */
internal fun isPrivateAddress(resource: String): Boolean {
    val host = hostOf(resource) ?: return false
    if (host == "localhost" || PRIVATE_SUFFIXES.any(host::endsWith)) return true
    if (':' in host) return host == "::1" || PRIVATE_IPV6.containsMatchIn(host)
    val parts = host.split('.').map { it.toIntOrNull() ?: return false }
    if (parts.size != 4) return false
    val (first, second) = parts
    return when (first) {
        10, 127 -> true
        169 -> second == 254
        172 -> second in 16..31
        192 -> second == 168
        100 -> second in 64..127
        else -> false
    }
}

private fun originOf(value: String?): String? {
    val uri = uriOf(value) ?: return null
    val scheme = uri.scheme?.lowercase() ?: return null
    val host = uri.host?.lowercase()?.ifEmpty { null } ?: return null
    return "$scheme://$host" + if (uri.port == -1 || (scheme == "https" && uri.port == 443)) "" else ":${uri.port}"
}

private fun httpsAddress(value: String?): String? {
    val origin = originOf(value)?.takeIf { it.startsWith("https:") } ?: return null
    val uri = uriOf(value)?.takeIf { it.userInfo == null } ?: return null
    return origin + uri.path.orEmpty().ifEmpty { "/" }
}

private fun sameAddress(left: String, right: String): Boolean = httpsAddress(left)?.let { it == httpsAddress(right) } == true
