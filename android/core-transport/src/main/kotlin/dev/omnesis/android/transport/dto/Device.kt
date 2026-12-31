// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

/**
 * `GET /admin/devices`. Mirrors the iOS `DeviceRecord`. `online` is appended by the
 * gateway from current WebSocket connection state (not part of the stored record).
 * `capabilities` is decoded just far enough to surface a host name or external-agent
 * integration identity; the rest of the capability blob is ignored. A revoked device
 * keeps its row (and the sources it hosts) with [revokedAt] set; only a forget removes it.
 */
@Serializable
data class DeviceRecord(
    val id: String,
    val name: String = "",
    val kind: String = "",
    val pairedAt: Long = 0,
    val lastSeenAt: Long? = null,
    val capabilities: DeviceCapabilities? = null,
    val online: Boolean? = null,
    val revokedAt: Long? = null,
    /** Advisory transport status, never authentication evidence. */
    val connectionPath: String? = null,
    /** How a sign-in enrollment joined this device; absent for every other pairing. */
    val enrollment: DeviceEnrollmentRecord? = null,
    /** The access level an integration's questions are answered under; null refuses them. */
    val accessLevelId: String? = null,
    /** The build the device last reported, and the gateway's verdict on it. */
    val version: String? = null,
    val versionState: String? = null,
    val updateDisposition: DeviceUpdateDisposition? = null,
    /** Where the last update asked of the device stands, and the version it was asked to reach. */
    val updateState: String? = null,
    val updateDetail: String? = null,
    val desiredVersion: String? = null,
    /** Revoked while it still hosts sources, so they wait for it to be repaired. */
    val needsPairing: Boolean = false,
    val pushTransport: String? = null,
    val pushPlan: DevicePushPlan? = null,
    val relayConsent: DeviceRelayConsent? = null,
    val tlsTrust: DeviceTlsTrust? = null,
    val agentAuthorization: DeviceAgentAuthorization? = null,
    val revocationImpact: DeviceRevocationImpact? = null,
) {
    val revoked: Boolean get() = revokedAt != null

    /** Whether what this device collected waits for it to be paired again. An older gateway never says so. */
    val isToPairAgain: Boolean get() = revoked && needsPairing && kind != "portal"
}

/** `method` is `automatic` or `approved`, `signIn` is `google` or `passkey`. See docs/device-enrollment.md. */
@Serializable
data class DeviceEnrollmentRecord(
    val method: String = "",
    val signIn: String? = null,
    val joinedAt: Long? = null,
    /** The trusted sign-in it joined with; absent when that was not recorded. */
    val signInId: String? = null,
)

/**
 * Subset of a device's `capabilities` blob the device list surfaces: the
 * software-side `hostname` and an external-agent integration identity.
 */
@Serializable
data class DeviceCapabilities(
    val hostname: String? = null,
    val agentIntegration: AgentIntegrationCapability? = null,
    val hostableSourceTypes: List<String>? = null,
)

/** Display-safe portion of `capabilities.agentIntegration`. */
@Serializable
data class AgentIntegrationCapability(
    val harness: String = "",
    val deliveryProtocolMin: Int = 2,
    val deliveryProtocolMax: Int = 2,
    val maxConcurrentRuns: Int = 1,
)

/** Reviewed `GET /admin/devices/:id/forget-impact` source impact. */
@Serializable
data class DeviceForgetImpact(
    val sources: List<DeviceForgetSourceImpact> = emptyList(),
    val fingerprint: String,
) {
    val hasSources: Boolean get() = sources.isNotEmpty()
    val keepsSharedData: Boolean get() = sources.any { it.deleteScope == "none" }
}

@Serializable
data class DeviceForgetSourceImpact(
    val id: String,
    val type: String,
    val multiDeviceMode: String,
    val otherDeviceCount: Int,
    val deleteScope: String,
)

/** Historical data is kept unless the owner explicitly chooses deletion. */
enum class DeviceForgetData(val wireValue: String, val title: String) {
    Keep("keep", "Keep historical data"),
    Delete("delete", "Delete this device’s data"),
}
