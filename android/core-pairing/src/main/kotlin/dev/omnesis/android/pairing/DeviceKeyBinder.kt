// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.pairing

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.postJson
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

/**
 * Puts this install's device key on the gateway's row for the device it is paired as, so a later
 * sign-in with the same key (after unpairing, or to move to the Omnesis account) lands on that
 * row instead of creating a new device. A device paired with a code has no key there until this
 * runs; a device that joined by sign-in already holds it and the gateway answers the same way.
 *
 * Opportunistic: it never throws and never blocks the session. A pairing is settled once the
 * gateway has answered for it — bound, or holding a different key — and is not asked again.
 * Any other outcome, including a gateway without these routes, is retried a day later. A new
 * pairing generation is asked again: a re-pair or repair clears the key from the row, and after
 * a token rotation the gateway simply answers that the row already holds it.
 */
class DeviceKeyBinder(
    private val keys: DeviceKeyStore,
    private val now: () -> Long = System::currentTimeMillis,
) {
    @Serializable private data class Empty(val unused: String? = null)
    @Serializable private data class Challenge(val challenge: String)
    @Serializable private data class BindBody(val devicePublicKey: String, val challenge: String, val signature: String)
    @Serializable private data class Bound(val bound: Boolean)

    /** What the last attempt learned, for the one pairing it names. */
    @Serializable
    private data class Attempt(
        val url: String,
        val deviceId: String,
        val pairingGeneration: String? = null,
        val settled: Boolean,
        val attemptedAt: Long,
    ) {
        fun isFor(pairing: Pairing) =
            url == pairing.url && deviceId == pairing.deviceId && pairingGeneration == pairing.pairingGeneration
    }

    fun due(pairing: Pairing, service: PairingService): Boolean {
        if (pairing.deviceId == null) return false
        val last = try {
            service.deviceKeyBindingAttempt()?.let { OmnesisJson.decodeFromString<Attempt>(it) }
        } catch (_: Exception) {
            null
        }
        if (last == null || !last.isFor(pairing)) return true
        if (last.settled) return false
        val elapsed = now() - last.attemptedAt
        return elapsed < 0 || elapsed >= RETRY_INTERVAL_MILLIS
    }

    /** True when the gateway settled this pairing's key, now or on an earlier attempt. */
    suspend fun bind(pairing: Pairing, http: GatewayHttp, service: PairingService): Boolean {
        if (!due(pairing, service)) return false
        val deviceId = pairing.deviceId ?: return false
        val settled = try {
            val key = withContext(Dispatchers.Default) { keys.loadOrCreate() }
            val challenge = http.postJson<Empty, Challenge>("devices/key/challenge", Empty()).challenge
            val signature = withContext(Dispatchers.Default) {
                key.sign(DeviceEnrollmentContract.deviceKeyBindingTranscript(deviceId, challenge, key.publicKey))
            }
            http.postJson<BindBody, Bound>("devices/key/bind", BindBody(key.publicKey, challenge, signature)).bound
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (conflict: GatewayException.ServerError) {
            conflict.status == 409 && conflict.code in SETTLING_CONFLICTS
        } catch (_: Exception) {
            false
        }
        try {
            service.recordDeviceKeyBindingAttempt(
                pairing,
                OmnesisJson.encodeToString(Attempt(pairing.url, deviceId, pairing.pairingGeneration, settled, now())),
            )
        } catch (_: Exception) {
            // Unrecorded, the next session asks again; the gateway answers a repeat the same way.
        }
        return settled
    }

    companion object {
        const val RETRY_INTERVAL_MILLIS = 24L * 60 * 60 * 1000

        /** The row holds another key, or another row holds this one: asking again changes nothing. */
        private val SETTLING_CONFLICTS = setOf("DEVICE_KEY_DIFFERS", "DEVICE_KEY_HELD_ELSEWHERE")
    }
}
