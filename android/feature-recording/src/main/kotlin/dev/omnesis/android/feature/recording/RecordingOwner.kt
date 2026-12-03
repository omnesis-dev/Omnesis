// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import java.net.URI
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

/**
 * The canonical paired origin and device, never a transient LAN/relay route or
 * a rotating token. A different canonical origin is deliberately a different
 * owner: recordings stay on the phone until their original pairing returns.
 */
fun recordingOwnerKey(gatewayUrl: String, deviceId: String?): String? {
    val device = deviceId ?: return null
    return runCatching {
        require(UUID.fromString(device).toString().equals(device, ignoreCase = true))
        val url = URI(gatewayUrl)
        require(url.scheme.equals("https", ignoreCase = true) && url.host != null)
        require(url.rawUserInfo == null && url.rawQuery == null && url.rawFragment == null)
        require(url.rawPath.isNullOrEmpty() || url.rawPath == "/")
        require(url.port == -1 || url.port in 1..65535)
        val origin = URI("https", null, url.host.lowercase(Locale.ROOT),
            if (url.port == 443) -1 else url.port, null, null, null).toASCIIString()
        val bytes = MessageDigest.getInstance("SHA-256").digest("$origin\u001f${device.lowercase(Locale.ROOT)}".toByteArray(Charsets.UTF_8))
        "recording-owner-v1:" + bytes.joinToString("") { "%02x".format(it) }
    }.getOrNull()
}

/** Legacy unowned audio is retained, but never assigned to whichever gateway is now paired. */
fun OutboxSession.heldForOwner(currentOwner: String?): String? = when {
    ownerKey == null -> "This recording was saved without a gateway identity. Its audio stays on this phone; delete this local copy or make a new recording."
    currentOwner != ownerKey -> "Pair with this recording’s original gateway to upload it. Its audio stays on this phone."
    else -> null
}
