// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

/**
 * Body of `POST /admin/devices/pair` — mint a one-time pairing code. The
 * gateway grants the kind's canonical scopes; the paired device names itself.
 */
@Serializable
data class CreatePairingBody(
    val kind: String,
    val repairDeviceId: String? = null,
    /** An integration is named with its code; every other kind names itself when it redeems one. */
    val name: String? = null,
    val accessLevelId: String? = null,
)

/**
 * Response of `POST /admin/devices/pair`. Mirrors `PendingPairing` in the
 * gateway's `DeviceRepository.ts`; only the fields the pairing UI renders are
 * decoded — the one-time `pairingCode` and its `expiresAt` (unix ms).
 */
@Serializable
data class PendingPairing(
    val pairingCode: String,
    val expiresAt: Long,
    /** Only a browser's code carries it, and older gateways never do. */
    val browserCertificate: BrowserCertificateVerdict? = null,
)

/**
 * The gateway's own words on whether the browser extension can reach it with the certificate it
 * serves. A trusted certificate has neither title nor message.
 */
@Serializable
data class BrowserCertificateVerdict(
    val status: String? = null,
    val title: String? = null,
    val message: String? = null,
    val remedy: String? = null,
    val docsUrl: String? = null,
)

/**
 * Body of `POST /admin/devices/pair-qr` — the gateway encodes the QR payload
 * server-side so every client shares the versioned trust policy. `gatewayUrl` is which
 * network identity the new device should reach.
 */
@Serializable
data class PairQrBody(
    val pairingCode: String,
    val gatewayUrl: String,
    val trustMode: String? = null,
)

/** Response of `POST /admin/devices/pair-qr` — the JSON string to QR-encode. */
@Serializable
data class PairQrResponse(
    val qrPayload: String,
)

/** Body of `POST /admin/devices/pair-addresses`. The code travels in the body so request logs cannot keep it. */
@Serializable
data class PairAddressesBody(val pairingCode: String)

/** What a command needs to trust the gateway's own certificate, where no public authority vouches for it. */
@Serializable
data class PairingCertificatePin(
    /** For `--trust-fingerprint`, exactly as the flag takes it. */
    val fingerprint: String,
    /** For `curl --pinnedpubkey`; absent when the gateway does not know it. */
    val publicKey: String? = null,
)

/**
 * One address a device could pair with, judged by the gateway for that device
 * (`PairingAddressOption` in `packages/core/src/pairing-address.ts`). Every string shown to
 * the person comes from here; the app words none of it.
 */
@Serializable
data class PairingAddressOption(
    /** Passed to `pair-qr` exactly as given. */
    val gatewayUrl: String,
    val host: String = "",
    val label: String = "",
    val usable: Boolean = false,
    /** Why the device cannot use it; set when [usable] is false. */
    val reason: String? = null,
    /** Where a device paired with it works; set when [usable] is true. */
    val summary: String? = null,
    /** `this-computer`, `local-network`, `tailnet` or `anywhere`. */
    val reach: String? = null,
    /** The gateway encodes it with system trust, so it can also be typed by hand. */
    val systemTrust: Boolean = false,
    /** `relay` on the gateway's Omnesis address, absent otherwise. */
    val kind: String? = null,
    /** On a code redeemed by a command, where the gateway presents a certificate of its own. */
    val certificatePin: PairingCertificatePin? = null,
)

/** What to do when no offered address reaches beyond the local network. */
@Serializable
data class AwayFromHomeHint(val onTailnet: Boolean = false, val tailscaleName: String? = null)

/** The gateway's answer to `POST /admin/devices/pair-addresses`: usable addresses best first, then the refused ones. */
@Serializable
data class PairingAddressPlan(
    /** `ios` or `android`: the phone the code was minted for. */
    val platform: String? = null,
    val addresses: List<PairingAddressOption> = emptyList(),
    val recommendedUrl: String? = null,
    val awayFromHome: AwayFromHomeHint? = null,
) {
    val usable: List<PairingAddressOption> get() = addresses.filter { it.usable }
    val refused: List<PairingAddressOption> get() = addresses.filterNot { it.usable }

    /** The usable option at [gatewayUrl], or null: a refused address is never selected. */
    fun selected(gatewayUrl: String?): PairingAddressOption? = usable.firstOrNull { it.gatewayUrl == gatewayUrl }
}

