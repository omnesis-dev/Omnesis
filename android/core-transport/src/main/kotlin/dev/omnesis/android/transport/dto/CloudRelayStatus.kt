// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import java.time.Instant

/**
 * `GET /admin/cloud-relay` and the answer of every operation under it: the gateway's
 * `CloudRelayManagementStatus` (`packages/cloud-relay/src/management.ts`).
 *
 * Every field is optional and every state is a plain string, so a gateway that adds a field,
 * a state or an error code still decodes; the screen treats what it does not know as absent.
 */
@Serializable
data class CloudRelayStatus(
    val enabled: Boolean? = null,
    val serviceConfigured: Boolean? = null,
    val serviceError: String? = null,
    val gatewayId: String? = null,
    val hostname: String? = null,
    val publicOrigin: String? = null,
    val config: CloudRelayConfig? = null,
    val enrollment: CloudRelayEnrollment? = null,
    val tunnel: CloudRelayTunnel? = null,
    val certificate: CloudRelayCertificate? = null,
    val publicMcp: CloudRelayPublicMcp? = null,
    val google: CloudRelayGoogleLink? = null,
    val account: CloudRelayAccountLink? = null,
    val connect: CloudRelayConnect? = null,
    val deviceEnrollment: DeviceEnrollmentSettings? = null,
    val identities: List<CloudRelayIdentity>? = null,
    val directCertificate: CloudRelayDirectCertificate? = null,
    val recovery: CloudRelayRecovery? = null,
    val certificateMonitor: CloudRelayCertificateMonitor? = null,
    val can: CloudRelayAbilities? = null,
    /**
     * Whether the relay creates new accounts, present only while this gateway is not on one:
     * `{"inviteOnly":true}` or `{"closed":true}`. Kept as raw JSON so a shape this build does not
     * know never fails the whole status; read it with [relaySignupAccess].
     */
    val signup: JsonElement? = null,
    /** A connection that stopped before it finished, with the address it reserved still held. */
    val unfinished: CloudRelayUnfinished? = null,
    /** What happened to the account link elsewhere: `account-deleted` or `gateway-removed`. */
    val notice: String? = null,
    /** Present while a certificate problem holds every new device for approval. */
    val incidentHold: JsonElement? = null,
)

@Serializable
data class CloudRelayUnfinished(val error: String? = null)

/**
 * Who may create an Omnesis account on the gateway's relay. Signing in to an account that exists
 * is never affected. [Open] is also what an older gateway, or one whose relay has not answered,
 * looks like: no restriction is known.
 */
enum class RelaySignupAccess { Open, InviteOnly, Closed }

/** The gateway's `signup` field; anything absent, malformed or unknown reads as [RelaySignupAccess.Open]. */
fun relaySignupAccess(status: CloudRelayStatus): RelaySignupAccess {
    val signup = status.signup as? JsonObject ?: return RelaySignupAccess.Open
    fun flag(name: String) = (signup[name] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull == true
    return when {
        flag("closed") -> RelaySignupAccess.Closed
        flag("inviteOnly") -> RelaySignupAccess.InviteOnly
        else -> RelaySignupAccess.Open
    }
}

@Serializable
data class CloudRelayConfig(
    val relayUrl: String? = null,
    val acmeDirectoryUrl: String? = null,
    val acmeTermsUrl: String? = null,
)

/** `state`: `unconfigured`, `pending`, `enrolled` or `failed`. */
@Serializable
data class CloudRelayEnrollment(val state: String? = null, val error: String? = null)

/** `state`: `disabled`, `offline`, `connecting` or `online`. */
@Serializable
data class CloudRelayTunnel(
    val state: String? = null,
    val lastConnectedAt: JsonElement? = null,
    val lastError: String? = null,
)

/** `state`: `unconfigured`, `bootstrap`, `valid`, `expiring`, `expired` or `failed`. */
@Serializable
data class CloudRelayCertificate(
    val state: String? = null,
    val expiresAt: JsonElement? = null,
    val lastRenewedAt: JsonElement? = null,
    val lastError: String? = null,
)

@Serializable
data class CloudRelayPublicMcp(val ready: Boolean? = null, val url: String? = null, val lastError: String? = null)

/** The Google-only link that predates Omnesis accounts. */
@Serializable
data class CloudRelayGoogleLink(
    val configured: Boolean? = null,
    val linked: Boolean? = null,
    val canLink: Boolean? = null,
    val canUnlink: Boolean? = null,
    val lastError: String? = null,
)

@Serializable
data class CloudRelayAccountLink(
    val activated: Boolean? = null,
    val configured: Boolean? = null,
    val linked: Boolean? = null,
    val canLink: Boolean? = null,
    val canUnlink: Boolean? = null,
    val pendingUnlink: Boolean? = null,
    val lastError: String? = null,
)

/**
 * Progress of connecting by sign-in. `state`: `idle`, `waiting`, `registering`, `linking`,
 * `done` or `failed`. The addresses and the code are present only while waiting.
 */
@Serializable
data class CloudRelayConnect(
    val state: String? = null,
    val authorizeUrl: String? = null,
    val connectUrl: String? = null,
    val connectShortUrl: String? = null,
    val code: String? = null,
    val expiresAt: JsonElement? = null,
    val error: String? = null,
    val verification: CloudRelayVerification? = null,
    /** The owner chose to create an account and signed in with one that already existed. */
    val existingAccount: Boolean? = null,
    /** The invite sent with that choice is still good. */
    val inviteUnused: Boolean? = null,
)

/** An independent security check before allocating a new gateway address. Expiry is epoch milliseconds. */
@Serializable
data class CloudRelayVerification(val url: String? = null, val expiresAt: JsonElement? = null)

@Serializable
data class CloudRelayIdentity(
    val id: String? = null,
    val names: List<String>? = null,
    val label: String? = null,
    val kind: String? = null,
    val state: String? = null,
    val expiresAt: JsonElement? = null,
)

@Serializable
data class CloudRelayDirectCertificate(val state: String? = null, val expiresAt: JsonElement? = null)

/** `receipt`: `missing`, `present`, `expired` or `invalid`. */
@Serializable
data class CloudRelayRecovery(val receipt: String? = null, val expiresAt: JsonElement? = null)

@Serializable
data class CloudRelayCertificateMonitor(
    val state: String? = null,
    val lastCompletedAt: JsonElement? = null,
    val lastError: String? = null,
    val incidents: List<CloudRelayCertificateIncident>? = null,
)

/** A certificate naming this gateway that was issued for a key the gateway does not hold. */
@Serializable
data class CloudRelayCertificateIncident(
    val hostname: String? = null,
    val spkiFingerprint: String? = null,
    val certificateFingerprint: String? = null,
    val issuer: String? = null,
    val serial: String? = null,
    val validFrom: JsonElement? = null,
    val validTo: JsonElement? = null,
    val observedAt: JsonElement? = null,
    val providerEntryId: String? = null,
)

@Serializable
data class CloudRelayAbilities(
    val configure: Boolean? = null,
    val enable: Boolean? = null,
    val disable: Boolean? = null,
    val reconnect: Boolean? = null,
    val startOver: Boolean? = null,
)

/**
 * A moment the gateway sent as an ISO string, milliseconds or Unix seconds, in epoch
 * milliseconds. Null for anything else.
 */
fun relayEpochMillis(value: JsonElement?): Long? {
    val primitive = value as? JsonPrimitive ?: return null
    if (primitive.isString) return runCatching { Instant.parse(primitive.content).toEpochMilli() }.getOrNull()
    val number = primitive.doubleOrNull?.takeIf { it.isFinite() } ?: return null
    return (if (number < 1e12) number * 1000 else number).toLong()
}

@Serializable
internal data class CloudRelayConnectBody(val termsAccepted: Boolean, val intent: String, val invite: String? = null)

@Serializable
internal class CloudRelayEmptyBody

/** The Omnesis account settings a paired admin device can read and change on its gateway. */
interface CloudRelayManaging {
    /**
     * [signup]: the read is for the screen that offers to create an account, so the gateway may
     * ask its relay whether new accounts need an invite or are closed. Every other read stays local.
     */
    suspend fun cloudRelayStatus(signup: Boolean = false): CloudRelayStatus

    /**
     * Start connecting by sign-in. [intent] is `create` for a new account, `existing` otherwise.
     * [invite] lets the relay create the account while new ones need an invitation.
     */
    suspend fun connectCloudRelay(intent: String, invite: String? = null): CloudRelayStatus
    suspend fun cancelCloudRelayConnect(): CloudRelayStatus

    /** One of the bodiless operations: `enable`, `disable`, `reconnect`, `start-over`, `connect/acknowledge` or `account/unlink`. */
    suspend fun cloudRelayOperation(operation: String): CloudRelayStatus
    suspend fun setCloudRelayEnrollmentPolicy(policy: String): CloudRelayStatus
}
