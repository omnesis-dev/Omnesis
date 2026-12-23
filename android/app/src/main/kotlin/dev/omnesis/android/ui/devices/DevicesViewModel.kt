// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import dev.omnesis.android.ui.common.stepUpRefusal
import androidx.annotation.StringRes
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.access.PairingPendingRequests
import dev.omnesis.android.transport.dto.GatewayPairingApprovalRequest
import dev.omnesis.android.R
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.transport.dto.GatewayPairingApproving
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.http.GatewayStepUpException
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.DeviceForgetImpact
import dev.omnesis.android.transport.dto.DeviceForgetData
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.PairingAddressPlan
import dev.omnesis.android.transport.dto.PendingPairing
import dev.omnesis.android.transport.dto.TailscaleJoinRequest
import dev.omnesis.android.transport.dto.TokenRecord
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.reloading
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

internal class DevicesPairRequestGate {
    private var sheetGeneration = 0L
    private var qrGeneration = 0L

    fun beginSheet(): Long = ++sheetGeneration
    fun closeSheet() {
        sheetGeneration += 1
        qrGeneration += 1
    }
    fun ownsSheet(generation: Long): Boolean = sheetGeneration == generation
    fun currentSheet(): Long = sheetGeneration
    fun beginQr(): Long = ++qrGeneration
    fun ownsQr(sheet: Long, qr: Long): Boolean = ownsSheet(sheet) && qrGeneration == qr
}

/**
 * Device-management view-model. Lists paired devices, fetches a device's tokens
 * lazily on row-expand, and drives the mutating surfaces: revoke a token, revoke
 * a device, forget a revoked device, and pair a new device (one-time code + QR).
 * Credentials with custom scopes are issued from the CLI, not from here. All
 * transport is admin-scoped (the `/admin` routes); paired apps hold admin scope.
 *
 * Mutations follow the refresh-after-mutation + last-action-wins notice pattern:
 * on success the affected list is reloaded and a green notice surfaces; on
 * failure nothing is mutated locally and a red notice surfaces.
 */
@HiltViewModel
class DevicesViewModel @Inject constructor(
    private val session: SessionManager,
    private val pairingPendingRequests: PairingPendingRequests,
    private val catalog: SourceCatalog = SourceCatalog(),
    private val stepUp: StepUpBrowser? = null,
) : ViewModel() {

    private val _devices = MutableStateFlow<Loadable<List<DeviceRecord>>>(Loadable.Loading)
    val devices = _devices.asStateFlow()

    /** Per-device token state, keyed by deviceId. Absent until the row expands. */
    private val _tokens = MutableStateFlow<Map<String, Loadable<List<TokenRecord>>>>(emptyMap())
    val tokens = _tokens.asStateFlow()

    /** This app's own device id — pins the "This device" card. */
    private val _thisDeviceId = MutableStateFlow<String?>(null)
    val thisDeviceId = _thisDeviceId.asStateFlow()

    /** Last-action-wins notice banner (green ok / red error). */
    private val _notice = MutableStateFlow<Notice?>(null)
    val notice = _notice.asStateFlow()

    /** Pair sheet state. */
    data class ForgetState(
        val device: DeviceRecord,
        val impact: DeviceForgetImpact? = null,
        val loading: Boolean = true,
        val submitting: Boolean = false,
        val error: String? = null,
    )
    private val _forget = MutableStateFlow<ForgetState?>(null)
    val forget = _forget.asStateFlow()
    private var forgetGeneration = 0L

    private val _pair = MutableStateFlow<PairState?>(null)
    val pair = _pair.asStateFlow()
    private val pairRequests = DevicesPairRequestGate()

    /**
     * A mutation's result. [deviceId] is the card the message belongs to: a
     * refusal is rendered inside that device's card, because the only
     * affordance that can produce one — Forget, on a revoked device — sits in
     * a collapsed group at the bottom of the list, far below a banner pinned
     * to the top of it. A message about no single card — a success, which
     * removes or rewrites the row it concerned — has none and rides the banner.
     */
    data class Notice(val ok: Boolean, val text: String, val deviceId: String? = null)

    /** State for the pair-a-device sheet. */
    data class PairState(
        /** The gateway's judgement of each address for the phone or agent the pending code is for. */
        val addressPlan: PairingAddressPlan? = null,
        val planError: String? = null,
        /**
         * The plan's usable address in the QR or the agent setup commands: its `gatewayUrl`,
         * exactly as the gateway gave it. The app never builds one from its own origin: a phone
         * that reaches the gateway through its Omnesis address knows neither the gateway's home
         * addresses nor the port it listens on there.
         */
        val selectedUrl: String? = null,
        val submitting: Boolean = false,
        val error: String? = null,
        val pending: PendingPairing? = null,
        /** The kind the pending code was minted for — gates the QR vs. code-only result. */
        val kind: String? = null,
        val qrPayload: String? = null,
        val qrError: String? = null,
        val repairTarget: DeviceRecord? = null,
        /** Why the owner's passkey confirmation did not let the code be made. */
        @StringRes val stepUpProblem: Int? = null,
        /** The address this phone reaches the gateway at, for an integration's commands. */
        val gatewayUrl: String? = null,
        /** The access level the integration the code is for answers under. */
        val levelName: String? = null,
    )

    /** Whether the gateway takes the choice of an integration's access level from this phone. */
    val ownerActions = session.ownerActionsAvailable

    /** The access levels an integration may be put on; null until they are read. */
    private val _access = MutableStateFlow<AccessOverview?>(null)
    val access = _access.asStateFlow()

    private fun loadAccess() {
        if (!ownerActions.value) return
        viewModelScope.launch {
            runCatching { session.requireSession().admin.accessOverview() }.onSuccess { overview -> _access.value = overview }
        }
    }

    init {
        load()
    }

    fun load() {
        _devices.update { it.reloading() }
        // A device list reload invalidates cached tokens — clear so a re-expand refetches.
        _tokens.update { emptyMap() }
        _thisDeviceId.update { runCatching { session.requireSession().pairing.deviceId }.getOrNull() }
        viewModelScope.launch {
            runCatching { session.requireSession().admin.devices() }
                .fold(
                    // Newest-paired first, matching the portal's createdAt-desc order.
                    onSuccess = { list ->
                        _devices.update { Loadable.Content(list.sortedByDescending { it.pairedAt }) }
                        if (list.any { it.kind == INTEGRATION_KIND }) loadAccess()
                    },
                    onFailure = { e -> _devices.update { Loadable.Error(e) } },
                )
        }
    }

    fun pairingApprovalClient(): GatewayPairingApproving? = runCatching {
        val current = session.requireSession()
        current.admin.takeIf { "admin" in current.pairing.scopes }
    }.getOrNull()

    /** What the approvals sheet last listed is what the main screen's banner counts. */
    fun pairingRequestsListed(requests: List<GatewayPairingApprovalRequest>) = pairingPendingRequests.replace(requests)

    fun tailscaleRequestsListed(requests: List<TailscaleJoinRequest>) = pairingPendingRequests.tailscaleListed(requests)

    /** The gateway advertises Tailscale joins; the screen reads them only then. */
    val tailscaleEmbed = session.tailscaleEmbed

    fun dismissNotice() = _notice.update { null }

    /**
     * Fetch a device's tokens the first time its row expands. Cached after, so
     * collapsing + re-expanding doesn't re-hit the gateway; [load] clears the cache.
     */
    fun loadTokens(deviceId: String) {
        if (_tokens.value.containsKey(deviceId)) return
        _tokens.update { it + (deviceId to Loadable.Loading) }
        viewModelScope.launch {
            runCatching { session.requireSession().admin.tokens(deviceId) }
                .fold(
                    onSuccess = { list -> _tokens.update { it + (deviceId to Loadable.Content(list)) } },
                    onFailure = { e -> _tokens.update { it + (deviceId to Loadable.Error(e)) } },
                )
        }
    }

    /** Force-refetch one device's tokens after a mutation (bypasses the cache). */
    private fun reloadTokens(deviceId: String) {
        viewModelScope.launch {
            runCatching { session.requireSession().admin.tokens(deviceId) }
                .onSuccess { list -> _tokens.update { it + (deviceId to Loadable.Content(list)) } }
        }
    }

    // --- Revoke -------------------------------------------------------------

    fun revokeToken(tokenId: String, deviceId: String) {
        _notice.update { null }
        viewModelScope.launch {
            runCatching { session.requireSession().admin.revokeToken(tokenId) }
                .fold(
                    onSuccess = {
                        reloadTokens(deviceId)
                        _notice.update { Notice(true, "Token revoked.") }
                    },
                    onFailure = { e ->
                        _notice.update { Notice(false, failureText("Revoke failed", e), deviceId) }
                    },
                )
        }
    }

    fun revokeDevice(device: DeviceRecord) {
        _notice.update { null }
        viewModelScope.launch {
            runCatching { session.requireSession().admin.revokeDevice(device.id) }
                .fold(
                    onSuccess = {
                        load()
                        _notice.update { Notice(true, "Revoked ${device.name}.") }
                    },
                    onFailure = { e ->
                        _notice.update { Notice(false, failureText("Revoke failed", e), device.id) }
                    },
                )
        }
    }

    fun sourceLabel(sourceId: String): String = catalog.label(sourceId)
    fun sourceIcon(sourceId: String): SourceIconModel = catalog.iconModel(sourceId)

    fun openForget(device: DeviceRecord, message: String? = null) {
        if (_forget.value?.submitting == true) return
        val generation = ++forgetGeneration
        _forget.value = ForgetState(device, error = message)
        viewModelScope.launch {
            runCatching {
                val admin = session.requireSession().admin
                catalog.ensureLoaded(admin)
                admin.forgetDeviceImpact(device.id)
            }.fold(
                onSuccess = { impact ->
                    if (forgetGeneration == generation) _forget.value = ForgetState(device, impact, loading = false, error = message)
                },
                onFailure = { error ->
                    if (forgetGeneration == generation) _forget.value = ForgetState(device, loading = false, error = failureText("Cannot review device sources", error))
                },
            )
        }
    }

    fun closeForget() {
        if (_forget.value?.submitting == true) return
        forgetGeneration += 1
        _forget.value = null
    }

    fun forgetDevice(data: DeviceForgetData) {
        val current = _forget.value ?: return
        val impact = current.impact ?: return
        if (current.submitting) return
        val generation = forgetGeneration
        _forget.value = current.copy(submitting = true, error = null)
        viewModelScope.launch {
            runCatching { session.requireSession().admin.forgetDevice(current.device.id, data, impact.fingerprint) }.fold(
                onSuccess = {
                    if (forgetGeneration == generation) {
                        _forget.value = null
                        load()
                        _notice.update { Notice(true, "Forgot ${current.device.name}.") }
                    }
                },
                onFailure = { error ->
                    if (forgetGeneration == generation) {
                        if (error is GatewayException.ServerError && error.code == "DEVICE_FORGET_IMPACT_CHANGED") {
                            _forget.value = current.copy(submitting = false)
                            openForget(current.device, "This device’s sources changed. Review the data choice and confirm again.")
                        } else {
                            _forget.value = current.copy(submitting = false, error = forgetFailure(error))
                        }
                    }
                },
            )
        }
    }

    // --- Pair ---------------------------------------------------------------

    fun openPair() {
        pairRequests.beginSheet()
        _pair.update { PairState() }
        loadAccess()
    }

    fun openRepair(device: DeviceRecord) {
        pairRequests.beginSheet()
        _pair.update { PairState(repairTarget = device) }
    }

    fun closePair() {
        pairRequests.closeSheet()
        _pair.update { null }
        // A pair may have created a device — refresh the list on close.
        load()
    }

    /** The gateway grants the kind's canonical scopes; no scope set is sent. */
    fun pairDevice(request: DevicePairingRequest) {
        val kind = request.kind
        if (_pair.value?.submitting != false) return
        val generation = pairRequests.currentSheet()
        val repairTarget = _pair.value?.repairTarget
        // A repaired integration comes back on the level it kept.
        val levelName = request.integrationLevel?.name ?: repairTarget?.accessLevelId?.let { id -> _access.value?.levels?.firstOrNull { it.id == id }?.name }
        _pair.update { it?.copy(submitting = true, error = null, stepUpProblem = null) }
        viewModelScope.launch {
            runCatching {
                session.requireSession().admin.createPairing(
                    kind, repairTarget?.id, request.integrationName, request.integrationLevel?.id, stepUp?.let { it::confirm },
                )
            }
                .fold(
                    onSuccess = { pending ->
                        if (!pairRequests.ownsSheet(generation)) return@fold
                        _pair.update { it?.copy(submitting = false, pending = pending, kind = kind, gatewayUrl = session.session?.pairing?.url, levelName = levelName) }
                        // Only a phone or an agent is told which address to use; a CLI, portal
                        // or collector pairs by exchanging the raw code.
                        if (pairingChoosesAddress(kind)) loadPairAddresses(generation)
                    },
                    onFailure = { e ->
                        if (!pairRequests.ownsSheet(generation)) return@fold
                        if (e is GatewayStepUpException) {
                            _pair.update { it?.copy(submitting = false, stepUpProblem = stepUpProblem(e)) }
                            return@fold
                        }
                        val action = if (repairTarget == null) "Pairing" else "Repair"
                        _pair.update { it?.copy(submitting = false, error = failureText("$action failed", e)) }
                    },
                )
        }
    }

    /** Null when the owner closed the passkey page themselves. */
    @StringRes
    private fun stepUpProblem(error: GatewayStepUpException): Int? = when (error.reason) {
        GatewayStepUpException.Reason.CANCELLED -> null
        GatewayStepUpException.Reason.UNAVAILABLE -> R.string.access_step_up_unavailable
        GatewayStepUpException.Reason.NOT_CONFIRMED, GatewayStepUpException.Reason.UNEXPECTED -> R.string.access_step_up_unfinished
    }

    /** One of the plan's usable addresses, for the QR or the agent commands. A refused or unknown address changes nothing. */
    fun selectPairAddress(gatewayUrl: String) {
        val state = _pair.value ?: return
        if (state.addressPlan?.selected(gatewayUrl) == null || state.selectedUrl == gatewayUrl) return
        _pair.update { it?.copy(selectedUrl = gatewayUrl, qrPayload = null, qrError = null) }
        // An address change is within the same sheet and only invalidates QR work.
        refreshQr(pairRequests.currentSheet())
    }

    /**
     * Ask the gateway which addresses the device behind the pending code can use, open on
     * its recommendation and, for a phone, encode that one.
     */
    private fun loadPairAddresses(expectedPairGeneration: Long) {
        val pairingCode = _pair.value?.pending?.pairingCode ?: return
        fun current() = pairRequests.ownsSheet(expectedPairGeneration) && _pair.value?.pending?.pairingCode == pairingCode
        viewModelScope.launch {
            runCatching { session.requireSession().admin.pairAddresses(pairingCode) }
                .fold(
                    onSuccess = { plan ->
                        if (!current()) return@fold
                        _pair.update { it?.copy(addressPlan = plan, planError = null, selectedUrl = plan.selected(plan.recommendedUrl)?.gatewayUrl) }
                        refreshQr(expectedPairGeneration)
                    },
                    onFailure = { e -> if (current()) _pair.update { it?.copy(planError = gatewayMessage(e)) } },
                )
        }
    }

    /** Encode the QR payload for the current code and the chosen address. */
    private fun refreshQr(expectedPairGeneration: Long) {
        val state = _pair.value ?: return
        val pending = state.pending ?: return
        // Only the mobile apps consume the QR payload.
        if (!DeviceKindMeta.usesQr(state.kind)) return
        val chosen = state.addressPlan?.selected(state.selectedUrl) ?: return
        val sheetGeneration = expectedPairGeneration
        val requestGeneration = pairRequests.beginQr()
        val pairingCode = pending.pairingCode
        fun current() = pairRequests.ownsQr(sheetGeneration, requestGeneration) &&
            _pair.value?.pending?.pairingCode == pairingCode &&
            _pair.value?.selectedUrl == chosen.gatewayUrl
        viewModelScope.launch {
            runCatching { session.requireSession().admin.pairQrFor(pairingCode, chosen) }
                .fold(
                    onSuccess = { payload -> if (current()) _pair.update { it?.copy(qrPayload = payload, qrError = null) } },
                    onFailure = { e -> if (current()) _pair.update { it?.copy(qrError = gatewayMessage(e)) } },
                )
        }
    }

    /**
     * The gateway refuses to delete a device that still hosts sources. Its own
     * message names the sources by id and points at a CLI command, which is
     * neither readable nor actionable on a phone: the remedy here is the
     * Sources screen. Every other refusal keeps the gateway's wording.
     */
    private fun forgetFailure(e: Throwable): String =
        if (e is GatewayException.ServerError && e.code == CODE_DEVICE_STILL_HOSTS_SOURCES) {
            "This device still hosts sources. Remove them from the Sources screen first, then forget it."
        } else {
            failureText("Forget failed", e)
        }

    private fun failureText(action: String, e: Throwable): String = "$action: ${gatewayMessage(e)}"

    // A phone the gateway asks to confirm it's the owner: say what to do, not what went wrong.
    private fun gatewayMessage(e: Throwable): String = stepUpRefusal(e)?.let { "${it.title}. ${it.message}" } ?: when (e) {
        is GatewayException.Unauthorized -> "not authorized"
        is GatewayException.Forbidden -> "this device lacks admin scope"
        is GatewayException.NotFound -> "no longer exists"
        is GatewayException.ServerError -> e.body?.ifBlank { null } ?: "server error"
        is GatewayException.Network -> "network error"
        is GatewayException.Decoding -> "could not read the response"
        else -> e.message ?: "unknown error"
    }

    private companion object {
        /**
         * The gateway's refusal code for forgetting a device that sources
         * still point at (`DELETE /admin/devices/:id?forget=true`).
         */
        const val CODE_DEVICE_STILL_HOSTS_SOURCES = "DEVICE_STILL_HOSTS_SOURCES"
    }
}
