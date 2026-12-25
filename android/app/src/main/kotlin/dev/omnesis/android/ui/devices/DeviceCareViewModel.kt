// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.fleetDoctor
import dev.omnesis.android.transport.client.fleetUpdateTarget
import dev.omnesis.android.transport.client.requestFleetUpdate
import dev.omnesis.android.transport.client.revokeReviewedDevice
import dev.omnesis.android.transport.client.runFleetDoctor
import dev.omnesis.android.transport.client.stopTrustingSignIn
import dev.omnesis.android.transport.client.withdrawRelayPushConsent
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.FleetUpdateResponse
import dev.omnesis.android.transport.dto.ManagedInstallation
import dev.omnesis.android.ui.common.gatewayActionError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** How an action on a device ended. [deviceId] is the device it belongs to; null shows on whatever page is open. */
data class DeviceCareNotice(val ok: Boolean, val lines: List<DeviceText>, val deviceId: String? = null)

data class DeviceCareUi(
    /** The version an update moves a device to; null while unknown, and nothing is offered then. */
    val target: String? = null,
    /** The latest health check of each device; null on a gateway that has none to give. */
    val health: Map<String, DeviceDoctorEntry>? = null,
    /** A health check is being asked for. */
    val asking: Boolean = false,
    val managed: ManagedInstallation? = null,
    val notice: DeviceCareNotice? = null,
)

/** The gateway's side of looking after paired devices. */
interface DeviceCareGateway {
    suspend fun updateTarget(): String
    suspend fun requestUpdate(deviceIds: List<String>): FleetUpdateResponse
    suspend fun health(): List<DeviceDoctorEntry>
    suspend fun runHealth(deviceIds: List<String>?): List<DeviceDoctorEntry>
    suspend fun managed(): ManagedInstallation?
    suspend fun revoke(deviceId: String, impactFingerprint: String?)
    suspend fun stopTrusting(signInId: String)
    suspend fun withdrawRelay(deviceId: String)
}

class SessionDeviceCareGateway @Inject constructor(private val session: SessionManager) : DeviceCareGateway {
    private val admin get() = session.requireSession().admin

    override suspend fun updateTarget() = admin.fleetUpdateTarget().targetVersion
    override suspend fun requestUpdate(deviceIds: List<String>) = admin.requestFleetUpdate(deviceIds)
    override suspend fun health() = admin.fleetDoctor()
    override suspend fun runHealth(deviceIds: List<String>?) = admin.runFleetDoctor(deviceIds)
    override suspend fun managed() = session.requireSession().gateway.status().managed
    override suspend fun revoke(deviceId: String, impactFingerprint: String?) = admin.revokeReviewedDevice(deviceId, impactFingerprint)
    override suspend fun stopTrusting(signInId: String) = admin.stopTrustingSignIn(signInId)
    override suspend fun withdrawRelay(deviceId: String) = admin.withdrawRelayPushConsent(deviceId)
}

/**
 * Looks after paired devices: updates them, checks their health, and takes back what they were
 * given. The list itself belongs to [DevicesViewModel]; an action that changed a device says so
 * through `onChanged`, whether or not it fully succeeded.
 */
@HiltViewModel
class DeviceCareViewModel internal constructor(private val gateway: DeviceCareGateway) : ViewModel() {
    @Inject constructor(gateway: SessionDeviceCareGateway) : this(gateway as DeviceCareGateway)

    private val _state = MutableStateFlow(DeviceCareUi())
    val state = _state.asStateFlow()

    /** Bumped around every request for a check, so a read that overlapped it is dropped. */
    private var healthGeneration = 0

    /** Reads what the pages need. A gateway that lacks a route simply has nothing to offer for it. */
    fun refresh() {
        viewModelScope.launch { attempt { gateway.updateTarget() }.onSuccess { target -> _state.update { it.copy(target = target) } } }
        viewModelScope.launch { attempt { gateway.managed() }.onSuccess { managed -> _state.update { it.copy(managed = managed) } } }
        refreshHealth()
    }

    fun refreshHealth() {
        val generation = healthGeneration
        viewModelScope.launch {
            attempt { gateway.health() }.onSuccess { entries ->
                if (healthGeneration == generation) _state.update { it.copy(health = entries.associateBy(DeviceDoctorEntry::deviceId)) }
            }
        }
    }

    /** Ask one device for a health check, or every device that can run one when [deviceId] is null. */
    fun runHealth(deviceId: String?) {
        if (_state.value.asking) return
        healthGeneration += 1
        _state.update { it.copy(asking = true, notice = null) }
        viewModelScope.launch {
            val answer = attempt { gateway.runHealth(deviceId?.let(::listOf)) }
            healthGeneration += 1
            _state.update { before ->
                answer.fold(
                    onSuccess = { entries ->
                        before.copy(
                            asking = false,
                            health = before.health.orEmpty() + entries.associateBy(DeviceDoctorEntry::deviceId),
                            notice = if (deviceId != null) null else allAsked(entries),
                        )
                    },
                    onFailure = { before.copy(asking = false, notice = refused(it, deviceId)) },
                )
            }
        }
    }

    private fun allAsked(entries: List<DeviceDoctorEntry>) = if (entries.any { it.outstanding }) {
        DeviceCareNotice(true, listOf(words(R.string.device_health_asked)))
    } else {
        DeviceCareNotice(false, listOf(words(R.string.device_care_health_none_available)))
    }

    fun update(devices: List<DeviceRecord>, onChanged: () -> Unit) = act(devices.singleOrNull()?.id, onChanged) {
        // A refusal belongs to the device's own page when it is the only one asked.
        updateAnswer(gateway.requestUpdate(devices.map { it.id })).let { if (it.ok) it else it.copy(deviceId = devices.singleOrNull()?.id) }
    }

    /**
     * Revoke a device as its owner reviewed it. A gateway whose answer to "what does this stop"
     * moved since refuses, and the list is read again so the next review shows the new answer.
     */
    fun revoke(device: DeviceRecord, stopTrusting: TrustedSignIn?, onChanged: () -> Unit) = act(device.id, onChanged) {
        try {
            gateway.revoke(device.id, revocationReview(device).fingerprint)
        } catch (error: GatewayException.ServerError) {
            if (error.code != IMPACT_CHANGED) throw error
            return@act DeviceCareNotice(false, listOf(words(R.string.device_care_revoke_changed)), device.id)
        }
        if (stopTrusting != null) {
            attempt { gateway.stopTrusting(stopTrusting.id) }.onFailure { error ->
                val why = words(
                    R.string.device_care_revoke_still_trusts,
                    words(stopTrusting.label),
                    gatewayActionError(error),
                )
                return@act DeviceCareNotice(false, listOf(why))
            }
        }
        DeviceCareNotice(true, listOf(DeviceText.Said("Revoked ${device.name}.")))
    }

    fun withdrawRelay(device: DeviceRecord, onChanged: () -> Unit) = act(device.id, onChanged) {
        gateway.withdrawRelay(device.id)
        DeviceCareNotice(true, listOf(words(R.string.device_care_withdrawn, device.name)))
    }

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    private fun act(deviceId: String?, onChanged: () -> Unit, block: suspend () -> DeviceCareNotice) {
        dismissNotice()
        viewModelScope.launch {
            val notice = attempt { block() }.getOrElse { refused(it, deviceId) }
            _state.update { it.copy(notice = notice) }
            onChanged()
        }
    }

    private fun refused(error: Throwable, deviceId: String?) =
        DeviceCareNotice(false, listOf(DeviceText.Said(gatewayActionError(error))), deviceId)

    private inline fun <T> attempt(block: () -> T): Result<T> = runCatching(block).onFailure { if (it is CancellationException) throw it }

    private companion object {
        const val IMPACT_CHANGED = "DEVICE_REVOCATION_IMPACT_CHANGED"
    }
}
