// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings

import dev.omnesis.android.pairing.PairingTlsMode

/**
 * What re-pairing does to this phone's own state. Queued recordings and notes stay bound to the
 * pairing they were made under, so the line promises only the settings.
 */
internal const val REPAIR_DATA_LINE = "If you pair with the same gateway, this phone keeps its settings."

internal const val REPAIR_CONFIRM_TITLE = "Re-pair with gateway?"

internal const val REPAIR_CONFIRM_BODY =
    "This phone stops using its current pairing and returns to the pairing screen. Data already on your gateway is " +
        "untouched. $REPAIR_DATA_LINE"

/**
 * The dialog that opens from the gateway address's Change button and from Fix connection.
 * [offersAddressEdit] is false for a system-trusted pairing: its credentials are sent only to the
 * origin its certificate was verified for, so a new address takes a new pairing code.
 */
internal data class GatewayRecoveryCopy(
    val title: String,
    val body: String,
    val offersAddressEdit: Boolean,
)

internal fun gatewayRecoveryCopy(tlsMode: PairingTlsMode): GatewayRecoveryCopy {
    val systemTrust = tlsMode == PairingTlsMode.SYSTEM
    val explanation = if (systemTrust) {
        "This pairing is protected by your gateway's HTTPS certificate, so Omnesis won't send this phone's " +
            "credentials to a different address on its own. To use a new address, open your gateway's portal " +
            "at that address, create a pairing code and scan it here."
    } else {
        "If only the address changed, edit it and this phone keeps its pairing. If the gateway was reinstalled " +
            "or its certificate changed, re-pair with a new code."
    }
    return GatewayRecoveryCopy(
        title = "Gateway address changed?",
        body = "$explanation\n\n$REPAIR_DATA_LINE",
        offersAddressEdit = !systemTrust,
    )
}
