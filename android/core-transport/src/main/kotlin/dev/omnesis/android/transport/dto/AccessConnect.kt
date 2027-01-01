// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * The `oauth` block of `GET /admin/access`: every address an agent can sign in at, and what each presents.
 * Unknown states and kinds stay plain strings, so a newer gateway's values never fail the read.
 */
@Serializable
data class AccessOAuthAddresses(
    val resource: String,
    val loopbackOnly: Boolean? = null,
    val resources: List<Resource>? = null,
    val tlsFingerprintSha256: String? = null,
    val certificate: Certificate? = null,
    val thisComputer: ThisComputer? = null,
    /** Absent while the gateway listens on its own computer only. */
    val homeNetwork: HomeNetwork? = null,
) {
    /** One address, always ending in `/mcp`. */
    @Serializable
    data class Resource(
        val resource: String,
        /** Whether this address presents the gateway's own certificate. */
        val servedByGateway: Boolean? = null,
        /** Whether it reaches the gateway's own listener with no proxy in front. */
        val direct: Boolean? = null,
        val publiclyTrusted: Boolean? = null,
        val certificatePending: Boolean? = null,
        /** `private` or `public` for the Tailscale address of the gateway's computer. */
        val tailscaleHost: String? = null,
        /** False where the certificate presented there does not name the address; an older gateway does not say. */
        val namesAddress: Boolean? = null,
        /** Whether a machine can be paired there only from the owner's Tailscale network. */
        val pairsOnTailnetOnly: Boolean? = null,
    )

    /** The gateway's own certificate: `mkcert`, `self-signed` or another kind, and the file that vouches for it. */
    @Serializable
    data class Certificate(val kind: String, val trustFile: String? = null)

    /** The plain address for agents on the gateway's own computer. */
    @Serializable
    data class ThisComputer(
        val state: String,
        val resource: String? = null,
        val port: Int? = null,
        val gatewayUrl: String? = null,
        /** False where the gateway's certificate does not name [gatewayUrl]. */
        val namesAddress: Boolean? = null,
    )

    @Serializable
    data class HomeNetwork(val allowed: Boolean? = null, val resources: List<Resource>? = null)

    /** Every address a sign-in is accepted at. */
    val authorized: List<Resource> get() = resources?.takeIf { it.isNotEmpty() } ?: listOf(Resource(resource))
}

/** What the connect guide reads of the gateway's own Tailscale device: `GET /admin/tailscale`. */
@Serializable
data class AgentTailscaleAddress(
    val connection: String? = null,
    val url: String? = null,
    /** Whether the device's address also answers from the Internet. */
    @SerialName("public") val publicAccess: PublicAccess? = null,
) {
    @Serializable
    data class PublicAccess(val state: String? = null)
}

/**
 * Where a connection moves: onto a level that exists, on the revision the owner was looking at, or onto a
 * new one that copies the permissions the connection has now.
 */
sealed interface AccessLevelTarget {
    data class Existing(val id: String, val revision: Int) : AccessLevelTarget
    data class New(val name: String) : AccessLevelTarget
}
