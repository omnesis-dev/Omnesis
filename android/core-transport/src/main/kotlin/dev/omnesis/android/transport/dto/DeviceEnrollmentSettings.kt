// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/** The gateway's local choice about new devices (`CloudRelayManagementStatus.deviceEnrollment`). */
@Serializable
data class DeviceEnrollmentSettings(
    /** `automatic` or `ask`. */
    val policy: String = "ask",
    /** The gateway's own page, where a passkey is confirmed. */
    val confirmOrigin: String? = null,
    /** The sign-ins on the account that this gateway has on record. */
    val trustedSignIns: List<AccountSignIn>? = null,
    /** Those confirmed here, whose devices may join by themselves. */
    val confirmedSignIns: List<AccountSignIn>? = null,
)

/** A passkey, Google or Apple sign-in on the account, as the gateway records it. */
@Serializable
data class AccountSignIn(
    val type: String = "",
    val id: String = "",
    val label: String? = null,
    /** How it was confirmed on this gateway. */
    val via: String? = null,
    val createdAt: JsonElement? = null,
    val addedAt: JsonElement? = null,
    val at: JsonElement? = null,
)

@Serializable
internal data class DeviceEnrollmentPolicyBody(val policy: String)
