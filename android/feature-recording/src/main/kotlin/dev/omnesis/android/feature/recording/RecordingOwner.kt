// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import java.security.MessageDigest
import java.util.UUID
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * The canonical paired base address and device, never a transient LAN/relay route or
 * a rotating token. A different canonical base address is deliberately a different
 * owner: recordings stay on the phone until their original pairing returns.
 */
fun recordingOwnerKey(gatewayUrl: String, deviceId: String?): String? {
    val device = deviceId ?: return null
    return runCatching {
        require(UUID.fromString(device).toString().equals(device, ignoreCase = true))
        val url = requireNotNull(gatewayUrl.toHttpUrlOrNull())
        require(url.isHttps && url.username.isEmpty() && url.password.isEmpty())
        // Use the transport's URL parser: pinned/manual pairings can keep a
        // reverse proxy path prefix. Preserve path distinctions, including
        // repeated slashes, while an ordinary final slash is interchangeable.
        val origin = url.newBuilder().encodedPath("/").query(null).fragment(null)
            .build().toString().removeSuffix("/")
        // Query routing reaches the server; fragments do not. Keep the former
        // in the destination identity, without conflating trailing path slashes.
        val base = origin + url.encodedPath.removeSuffix("/") +
            (url.encodedQuery?.let { "?$it" } ?: "")
        val bytes = MessageDigest.getInstance("SHA-256").digest("$base\u001f${device.lowercase(java.util.Locale.ROOT)}".toByteArray(Charsets.UTF_8))
        "recording-owner-v1:" + bytes.joinToString("") { "%02x".format(it) }
    }.getOrNull()
}

/** Legacy unowned audio is retained, but never assigned to whichever gateway is now paired. */
fun OutboxSession.heldForOwner(currentOwner: String?): String? = when {
    ownerKey == null -> "This recording was saved without a gateway identity. Its audio stays on this phone; delete this local copy or make a new recording."
    currentOwner != ownerKey -> "Pair with this recording’s original gateway to upload it. Its audio stays on this phone."
    else -> null
}
