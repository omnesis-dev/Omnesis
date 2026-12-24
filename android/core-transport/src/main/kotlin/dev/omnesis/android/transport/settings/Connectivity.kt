// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.CloudRelayStatus
import dev.omnesis.android.transport.dto.HostTailscale
import dev.omnesis.android.transport.dto.HostTailscaleResult
import dev.omnesis.android.transport.dto.RemoteAccess
import dev.omnesis.android.transport.dto.TailscaleDevice
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import java.net.URI
import java.util.Locale

/** Where this phone reaches the gateway, to warn before a change that ends it. */
class PhoneRoute(address: String?) {
    private val host = address?.let(::hostOf)

    /** Whether this phone reaches the gateway at [address], a URL or a bare name. */
    fun uses(address: String?): Boolean = host != null && !address.isNullOrEmpty() && hostOf(address) == host

    private fun hostOf(address: String): String? {
        val host = if ("://" in address) runCatching { URI(address).host }.getOrNull() else address
        return host?.lowercase(Locale.ROOT)?.trim('.', '[', ']')?.ifEmpty { null }
    }
}

enum class TailscaleDevicePhase { OFF, STARTING, NEEDS_SIGN_IN, NEEDS_APPROVAL, CONNECTED, UNAVAILABLE, RESTARTING, STOPPED }

val TailscaleDevice.phase: TailscaleDevicePhase
    get() = when {
        !enabled -> TailscaleDevicePhase.OFF
        helper?.state == "unavailable" -> TailscaleDevicePhase.UNAVAILABLE
        helper?.state == "restarting" -> TailscaleDevicePhase.RESTARTING
        connection == "needs-sign-in" -> TailscaleDevicePhase.NEEDS_SIGN_IN
        connection == "needs-approval" -> TailscaleDevicePhase.NEEDS_APPROVAL
        connection == "connected" -> TailscaleDevicePhase.CONNECTED
        connection == "stopped" -> TailscaleDevicePhase.STOPPED
        else -> TailscaleDevicePhase.STARTING
    }

/** Something is about to change by itself, or on a Tailscale page. */
val TailscaleDevice.inTransition: Boolean
    get() = when (phase) {
        TailscaleDevicePhase.STARTING, TailscaleDevicePhase.NEEDS_SIGN_IN, TailscaleDevicePhase.NEEDS_APPROVAL,
        TailscaleDevicePhase.RESTARTING,
        -> true
        else -> node?.naming == "pending" || certificate?.reason == "pending" || publicMcp?.state == "starting"
    }

/** The longest name Tailscale accepts for a device. */
const val TAILSCALE_NAME_LIMIT = 63

/** What happens to a new device; `SPLIT` when the two ways of asking are set differently. */
enum class NewDeviceAnswer(val wire: String) { ASK("ask"), AUTOMATIC("automatic"), CODE("code"), SPLIT("split") }

data class NewDevicePolicy(
    /** Null while no account is linked. */
    val account: String?,
    /** Null while the gateway's own Tailscale device is off. */
    val tailscale: String?,
) {
    /** Null when a new device cannot ask at all, so a pairing code is the only way in. */
    val answer: NewDeviceAnswer?
        get() {
            val values = listOfNotNull(account, if (tailscale == "off") "code" else tailscale).distinct()
            return when (values.size) {
                0 -> null
                1 -> NewDeviceAnswer.entries.firstOrNull { it.wire == values[0] }
                else -> NewDeviceAnswer.SPLIT
            }
        }

    /** With an account linked a device can always ask by signing in. */
    val choices: List<NewDeviceAnswer>
        get() = listOfNotNull(NewDeviceAnswer.ASK, NewDeviceAnswer.AUTOMATIC, NewDeviceAnswer.CODE.takeIf { account == null })
}

/** The gateway's ways in, read together. */
data class Connectivity(
    val remote: RemoteAccess,
    /** Null when the gateway could not say. */
    val relay: CloudRelayStatus? = null,
    /** Null where the gateway has no Tailscale device of its own to offer. */
    val tailscale: TailscaleDevice? = null,
    val host: HostTailscale? = null,
) {
    val policy: NewDevicePolicy
        get() = NewDevicePolicy(
            account = relay?.takeIf { it.account?.linked == true }?.deviceEnrollment?.policy,
            tailscale = tailscale?.takeIf { it.enabled }?.joinPolicy,
        )

    /** The gateway has an address at the relay, whether or not it is on. */
    val relayEstablished: Boolean get() = relay?.enrollment?.state == "enrolled"
    val relayOn: Boolean get() = relay?.enabled == true && relayEstablished

    /** The owner's own domain, when the public address is not one of the other ways in. */
    val ownAddress: String? get() = remote.publicBaseUrl?.takeIf { it.way == null }?.configured

    val homeMcp: RemoteAccess.McpAddress? get() = remote.mcpAddresses?.firstOrNull { it.id == "home" }
    val awayMcp: List<RemoteAccess.McpAddress> get() = remote.mcpAddresses.orEmpty().filter { it.available == true && it.id != "home" }

    /** Something changes by itself soon, so the screen looks again shortly. */
    val inTransition: Boolean get() = tailscale?.inTransition == true || remote.mcpAddresses.orEmpty().any { it.opening == true }

    companion object {
        /**
         * Looking at Tailscale on the gateway's computer runs a program there, so what is already
         * [known] about it is kept unless a fresh look is asked for.
         */
        suspend fun read(client: GatewaySettingsClient, known: HostTailscale? = null): Connectivity = coroutineScope {
            val relay = async { optional { client.relayStatus() } }
            val remote = client.remoteAccess()
            val tailscale = if (remote.features?.tailscaleEmbed == true) optional { client.tailscaleDevice() } else null
            Connectivity(remote, relay.await(), tailscale, known ?: optional { client.hostTailscale() })
        }

        /**
         * Stops Tailscale on the gateway's computer serving the gateway. A public address that was
         * that very address leads nowhere afterwards, so it goes too.
         */
        suspend fun stopHost(client: GatewaySettingsClient, known: Connectivity): HostTailscaleResult {
            val result = client.unpublishHostTailscale()
            val address = known.host?.url
            if (result.ok && address != null) {
                val now = client.remoteAccess().publicBaseUrl
                if (now?.setByEnvironment != true && now?.configured == address) client.setOwnAddress(null)
            }
            return result
        }

        private suspend fun <T> optional(read: suspend () -> T): T? = try {
            read()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
    }
}
