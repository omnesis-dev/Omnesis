// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

// A device's build as the gateway judges it, and the update the gateway can ask it to run.

/** `current`, `update`, or `refused` with the reason the gateway will not command the device. */
@Serializable
data class DeviceUpdateDisposition(
    val kind: String = "",
    val code: String? = null,
    val reason: String? = null,
)

/** The version a commanded device is told to reach: the gateway's own. */
@Serializable
data class FleetUpdateTarget(val targetVersion: String)

@Serializable
data class FleetUpdateBody(val deviceIds: List<String>)

@Serializable
data class FleetUpdateResponse(
    val targetVersion: String? = null,
    val devices: List<FleetUpdateOutcome> = emptyList(),
)

/** What became of one device's request. It never says the device runs the new build; its version does. */
@Serializable
data class FleetUpdateOutcome(
    val id: String = "",
    val name: String = "",
    val state: String = "",
    val detail: String? = null,
) {
    val declined: Boolean get() = state == "refused" || state == "failed"
}

/** Whether a device can follow the gateway's certificate: `stranded` or `pinned-renews` when not. */
@Serializable
data class DeviceTlsTrust(
    val status: String = "",
    val rotatedAt: String? = null,
    val renewsAt: String? = null,
    val remedy: String = "",
    /** Updating the device lets it follow the renewal. */
    val updateFollows: Boolean = false,
)

@Serializable
data class DeviceAgentAuthorization(val status: String = "")

@Serializable
data class DevicePushPlan(val reasonCode: String? = null)

/** The owner let this phone's notifications go through the relay. [grantedAt] is Unix ms. */
@Serializable
data class DeviceRelayConsent(val appId: String = "", val grantedAt: Long = 0)

/** What revoking an agent device stops, bound to the revoke by [fingerprint]. */
@Serializable
data class DeviceRevocationImpact(
    val fingerprint: String? = null,
    val corpusCredentials: List<DeviceCorpusCredential>? = null,
)

@Serializable
data class DeviceCorpusCredential(val principalName: String = "", val credentialLabel: String? = null)

/** Another program runs this gateway and depends on parts of its setup, from `/status`. */
@Serializable
data class ManagedInstallation(
    val managerId: String? = null,
    val by: String = "",
    val owns: List<ManagedItem> = emptyList(),
) {
    /** Whether the device must stay paired: revoking it or its tokens is refused. */
    fun keepsDevicePaired(deviceId: String): Boolean = owns.any { it.kind == "device" && it.id == deviceId }
}

@Serializable
data class ManagedItem(val kind: String = "", val id: String? = null)
