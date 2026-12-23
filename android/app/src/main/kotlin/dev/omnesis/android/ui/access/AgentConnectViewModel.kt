// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.annotation.StringRes
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.dto.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The one-time code a managed integration's machine is paired with, and the choice it is made for. */
internal data class AgentPairingState(
    val loaded: Boolean = false,
    val devices: List<DeviceRecord> = emptyList(),
    val target: Target? = null,
    /** The address picked for the machine; null takes the first. */
    val gatewayUrl: String? = null,
    val pending: PendingPairing? = null,
    val busy: Boolean = false,
    val problem: AccessWords? = null,
) {
    sealed interface Target {
        data class Device(val id: String) : Target
        /** A machine that is not connected yet. */
        data object Another : Target
    }

    /** Reconnecting replaces a machine's credentials wherever the command runs, so it is always the owner's choice. */
    val chosen: Boolean get() = loaded && (devices.isEmpty() || target != null)
    val device: DeviceRecord? get() = (target as? Target.Device)?.let { picked -> devices.firstOrNull { it.id == picked.id } }

    /** A code does what it was made for, so another choice starts over. */
    fun choose(next: Target): AgentPairingState = if (next == target) this else copy(target = next, pending = null, problem = null)
}

/** The gateway's certificate, ready to be sent to the agent's computer under the name the trust step expects. */
internal class AgentCertificateFile(val name: String, val pem: ByteArray)

internal data class AgentConnectState(
    val overview: AccessOverview? = null,
    val guide: AgentConnectGuide? = null,
    val arrival: AgentArrival = AgentArrival(),
    val loadError: Throwable? = null,
    val location: AgentLocation = AgentLocation.AWAY,
    /** The address the owner picked at each location; the guide's own choice stands until they do. */
    val picked: Map<AgentLocation, String> = emptyMap(),
    val allowingHome: Boolean = false,
    val homeProblem: AccessWords? = null,
    /** The agent whose setup is open, or null on the guide itself. */
    val agentId: String? = null,
    val pairing: AgentPairingState = AgentPairingState(),
    val certificate: AgentCertificateFile? = null,
    val certificateProblem: AccessWords? = null,
    /** The overview as it was when the guide opened, which an arrival is measured against. */
    val baseline: AccessOverview? = null,
    val relay: CloudRelayStatus? = null,
    val tailscale: AgentTailscaleAddress? = null,
) {
    val addresses: List<AgentAddress> get() = guide?.addresses(location).orEmpty()
    val address: AgentAddress? get() = addresses.firstOrNull { it.resource == picked[location] } ?: guide?.initialAddress(location)
    val harnessAddresses: List<AgentHarnessAddress> get() = address?.let { guide?.harnessAddresses(location, it) }.orEmpty()
    val harness: AgentHarnessAddress? get() = harnessAddresses.firstOrNull { it.gatewayUrl == pairing.gatewayUrl } ?: harnessAddresses.firstOrNull()
    val setups: List<AgentSetup> get() = address?.let { guide?.setups(location, it, harness, pairing.pending?.pairingCode) }.orEmpty()
    val setup: AgentSetup? get() = setups.firstOrNull { it.id == agentId }

    /** What the gateway just answered. A relay or Tailscale read that failed keeps the last answer: it only ever adds an address. */
    fun read(fresh: AccessOverview, relay: CloudRelayStatus? = null, tailscale: AgentTailscaleAddress? = null): AgentConnectState {
        val opening = baseline == null
        val first = baseline ?: fresh
        val latestRelay = relay ?: this.relay
        val latestTailscale = tailscale ?: this.tailscale
        val guide = fresh.oauth?.let { AgentConnectGuide(it, AgentRelayAddress.of(latestRelay, it), AgentTailscaleDevice.of(latestTailscale, it)) }
        return copy(
            overview = fresh, guide = guide, arrival = AgentArrival.since(first, fresh), loadError = null, baseline = first,
            relay = latestRelay, tailscale = latestTailscale, location = if (opening && guide != null) guide.initialLocation else location,
        )
    }
}

/** What the connect guide's screens ask for. */
internal interface AgentConnectActions {
    fun refresh() {}
    fun choose(location: AgentLocation) {}
    fun pick(address: AgentAddress) {}
    fun allowHomeNetwork() {}
    fun openAgent(id: String?) {}
    fun shareCertificate(name: String) {}
    fun certificateShared() {}
    fun changePairing(change: (AgentPairingState) -> AgentPairingState) {}
    fun createPairingCode() {}
}

@HiltViewModel
internal class AgentConnectViewModel(private val gateway: () -> AccessOwnerSession?) : ViewModel(), AgentConnectActions {
    @Inject constructor(session: SessionManager, browser: StepUpBrowser) : this(session.accessOwner(browser))

    private val mutable = MutableStateFlow<AgentConnectState?>(null)

    /** Null while the guide is closed. */
    val state = mutable.asStateFlow()
    private var reading: Job? = null

    /** The guide this answer was asked for is identified by [opening], so that a later one starts clean. */
    private var opening = 0

    fun open() {
        if (mutable.value != null) return
        opening += 1
        mutable.value = AgentConnectState()
        refresh()
    }

    fun close() {
        opening += 1
        reading?.cancel()
        mutable.value = null
    }

    private fun change(opened: Int, edit: (AgentConnectState) -> AgentConnectState) =
        mutable.update { if (opened == opening) it?.let(edit) else it }

    override fun refresh() {
        if (reading?.isActive == true) return
        val opened = opening
        reading = viewModelScope.launch { read(opened) }
    }

    private suspend fun read(opened: Int) {
        val owner = gateway() ?: return
        try {
            coroutineScope {
                val relay = async { optional { owner.admin.cloudRelayStatus() } }
                val tailscale = async { if (owner.tailscaleDevice) optional { owner.admin.connections.tailscaleAddress() } else null }
                val overview = owner.admin.accessOverview()
                val (relayStatus, address) = relay.await() to tailscale.await()
                if (owner.isCurrent()) change(opened) { it.read(overview, relayStatus, address) }
            }
        } catch (error: CancellationException) { throw error }
        catch (error: Exception) { change(opened) { it.copy(loadError = error) } }
    }

    private suspend fun <T> optional(read: suspend () -> T): T? =
        try { read() } catch (error: CancellationException) { throw error } catch (_: Exception) { null }

    override fun choose(location: AgentLocation) = change(opening) { it.copy(location = location) }

    override fun pick(address: AgentAddress) = change(opening) { it.copy(picked = it.picked + (it.location to address.resource)) }

    override fun allowHomeNetwork() {
        val owner = gateway() ?: return
        if (mutable.value?.allowingHome != false) return
        val opened = opening
        change(opened) { it.copy(allowingHome = true, homeProblem = null) }
        viewModelScope.launch {
            val problem = attempt(R.string.access_guide_home_failed) {
                owner.admin.connections.allowHomeNetworkAgents(owner.confirm)
                read(opened)
            }
            change(opened) { it.copy(allowingHome = false, homeProblem = problem) }
        }
    }

    override fun openAgent(id: String?) {
        change(opening) { it.copy(agentId = id, pairing = AgentPairingState(), certificateProblem = null) }
        if (mutable.value?.setup?.pairs == true) loadDevices(opening, id.orEmpty())
    }

    /** Without the list a code pairs a machine as usual, which a connected one still reconnects through. */
    private fun loadDevices(opened: Int, harness: String) {
        viewModelScope.launch {
            val devices = optional { gateway()?.admin?.devices() }.orEmpty()
            change(opened) { state ->
                if (state.agentId != harness) state
                else state.copy(pairing = state.pairing.copy(loaded = true, devices = reconnectableDevices(devices, harness)))
            }
        }
    }

    override fun shareCertificate(name: String) {
        val owner = gateway() ?: return
        val opened = opening
        change(opened) { it.copy(certificateProblem = null) }
        viewModelScope.launch {
            val problem = attempt(R.string.access_guide_certificate_failed) {
                val pem = owner.admin.connections.gatewayCertificate()
                change(opened) { it.copy(certificate = AgentCertificateFile(name, pem)) }
            }
            change(opened) { it.copy(certificateProblem = problem) }
        }
    }

    override fun certificateShared() = change(opening) { it.copy(certificate = null) }

    override fun changePairing(change: (AgentPairingState) -> AgentPairingState) =
        change(opening) { if (it.pairing.busy) it else it.copy(pairing = change(it.pairing)) }

    override fun createPairingCode() {
        val owner = gateway() ?: return
        val asked = mutable.value ?: return
        if (!asked.pairing.chosen || asked.pairing.busy) return
        val opened = opening
        fun settle(edit: (AgentPairingState) -> AgentPairingState) =
            change(opened) { if (it.agentId == asked.agentId) it.copy(pairing = edit(it.pairing)) else it }
        settle { it.copy(busy = true, problem = null) }
        viewModelScope.launch {
            val problem = attempt(R.string.access_guide_code_failed) {
                val pending = owner.admin.createPairing("agent", asked.pairing.device?.id, confirm = owner.confirm)
                settle { it.copy(pending = pending) }
            }
            settle { it.copy(busy = false, problem = problem) }
        }
    }

    /** Runs one change and answers why it failed, or null when it did not. */
    private suspend fun attempt(@StringRes fallback: Int, action: suspend () -> Unit): AccessWords? =
        try {
            action()
            null
        } catch (error: CancellationException) { throw error }
        catch (error: Exception) { accessActionFailure(error, fallback) }
}
