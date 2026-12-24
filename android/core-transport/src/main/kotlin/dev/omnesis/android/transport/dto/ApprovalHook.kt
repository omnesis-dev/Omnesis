// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

/**
 * The service the owner lets decide pending privacy approvals. [publicKey] is the PEM key it signs
 * decisions with, or null when it holds only the bearer credential.
 */
@Serializable
data class ApprovalHookSettings(
    val enabled: Boolean,
    val url: String? = null,
    val publicKey: String? = null,
)

/** Saved settings with the credential the gateway shows only once. */
@Serializable
data class ApprovalHookGrant(
    val enabled: Boolean,
    val url: String? = null,
    val publicKey: String? = null,
    val bearerToken: String,
) {
    val settings: ApprovalHookSettings get() = ApprovalHookSettings(enabled, url, publicKey)

    override fun toString(): String = "ApprovalHookGrant(url=$url)"
}
