// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import dev.omnesis.android.transport.gatewayCaptureOwnerKey

/** Capture authority shared with phone notes and dictation. */
fun recordingOwnerKey(gatewayUrl: String, deviceId: String?): String? =
    gatewayCaptureOwnerKey(gatewayUrl, deviceId)

/** Legacy unowned audio is retained, but never assigned to whichever gateway is now paired. */
fun OutboxSession.heldForOwner(currentOwner: String?): String? = when {
    ownerKey == null -> "This recording was saved without a gateway identity. Its audio stays on this phone; delete this local copy or make a new recording."
    currentOwner != ownerKey -> "Pair with this recording’s original gateway to upload it. Its audio stays on this phone."
    else -> null
}
