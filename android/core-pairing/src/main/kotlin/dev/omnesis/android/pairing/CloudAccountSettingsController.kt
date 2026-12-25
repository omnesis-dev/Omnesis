// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.pairing

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.CloudRelayManaging
import dev.omnesis.android.transport.dto.CloudRelayStatus
import dev.omnesis.android.transport.dto.RelaySignupAccess
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Whether Settings offers "Omnesis account" for this gateway. A gateway without the feature
 * answers 404, and one that can't be asked or refuses the read offers nothing.
 */
suspend fun cloudAccountOffered(client: CloudRelayManaging): Boolean =
    try {
        client.cloudRelayStatus()
        true
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        false
    }

/**
 * Settings' "Omnesis account". The gateway owns every value; this mirrors its last answer.
 * One change runs at a time, and a change outranks a status read already in flight, so an
 * older answer never replaces a newer one.
 */
class CloudAccountSettingsController {
    data class State(
        val status: CloudRelayStatus? = null,
        /** No answer yet, of either kind. */
        val loading: Boolean = true,
        /** The gateway has no such settings (it answered 404), so the app shows no way in. */
        val absent: Boolean = false,
        /** The last status read failed and there is nothing older to show. */
        val unreachable: Boolean = false,
        /** Why there is no status to show. Null while an earlier status is on screen. */
        val loadError: Throwable? = null,
        /** The operation in flight, as its path under `/admin/cloud-relay`. */
        val busy: String? = null,
        val error: String? = null,
        /** The `intent` of the connect in flight, which says which of the two buttons is working. */
        val connectIntent: String? = null,
        /** The sign-in address to open in the browser once; the screen calls [launched] when it has. */
        val launchUrl: String? = null,
        /**
         * The code of a create the gateway just refused because the relay would not make the account
         * (`signup-closed` or `invite-…`). Shown as the choice it leaves, never as a failure, until
         * the next status read says the same from the gateway itself.
         */
        val signupRefusal: String? = null,
    ) {
        val phase: CloudAccountPhase? get() = status?.let(::cloudAccountPhase)

        /** Who may create an account on the gateway's relay, as far as the app knows. */
        val signup: RelaySignupAccess get() = status?.let { cloudAccountSignup(it, signupRefusal) } ?: RelaySignupAccess.Open
    }

    private val mutable = MutableStateFlow(State())
    val state = mutable.asStateFlow()
    private var generation = 0
    private var reading = false
    private var verificationOpened = false

    suspend fun refresh(client: CloudRelayManaging) {
        if (reading || mutable.value.busy != null) return
        reading = true
        val attempt = ++generation
        try {
            // This screen offers to create an account, so the gateway may ask its relay whether it can.
            val status = client.cloudRelayStatus(signup = true)
            if (attempt == generation) {
                val nextUrl = if (status.connect?.verification == null && cloudAccountPhase(status) == CloudAccountPhase.Waiting) cloudAccountConnectUrl(status.connect) else null
                val continueSignIn = verificationOpened && nextUrl != null
                if (continueSignIn || cloudAccountPhase(status) != CloudAccountPhase.Waiting) verificationOpened = false
                mutable.value = mutable.value.copy(status = status, loading = false, absent = false, unreachable = false, loadError = null,
                    signupRefusal = null, launchUrl = if (continueSignIn) nextUrl else mutable.value.launchUrl)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (attempt == generation) {
                mutable.value = when (error) {
                    is GatewayException.NotFound -> State(loading = false, absent = true)
                    // A missed poll keeps the last answer on screen.
                    else -> mutable.value.copy(loading = false, unreachable = mutable.value.status == null, loadError = error.takeIf { mutable.value.status == null })
                }
            }
        } finally {
            reading = false
        }
    }

    suspend fun connect(client: CloudRelayManaging, intent: String, invite: String? = null) {
        if (mutable.value.busy != null) return
        verificationOpened = false
        mutable.value = mutable.value.copy(connectIntent = intent)
        val status = change("connect") { client.connectCloudRelay(intent, invite) } ?: return
        val address = cloudAccountConnectUrl(status.connect)
        if (cloudAccountPhase(status) == CloudAccountPhase.Waiting && address != null) {
            mutable.value = mutable.value.copy(launchUrl = address)
        }
    }

    suspend fun cancelConnect(client: CloudRelayManaging) {
        verificationOpened = false
        change("connect/cancel") { client.cancelCloudRelayConnect() }
    }

    /** `enable`, `disable`, `reconnect`, `start-over`, `connect/acknowledge` or `account/unlink`. */
    suspend fun run(client: CloudRelayManaging, operation: String) {
        change(operation) { client.cloudRelayOperation(operation) }
    }

    suspend fun setPolicy(client: CloudRelayManaging, policy: String) {
        if (policy !in setOf("automatic", "ask") || mutable.value.status?.deviceEnrollment?.policy == policy) return
        change("enrollment") { client.setCloudRelayEnrollmentPolicy(policy) }
    }

    fun launched() {
        verificationOpened = mutable.value.status?.connect?.verification != null
        mutable.value = mutable.value.copy(launchUrl = null)
    }

    fun clear() {
        generation++
        verificationOpened = false
        mutable.value = State()
    }

    /** Runs an operation that answers with the new status. Null when it was refused, failed or skipped. */
    private suspend fun change(operation: String, call: suspend () -> CloudRelayStatus): CloudRelayStatus? {
        if (mutable.value.busy != null) return null
        generation++
        mutable.value = mutable.value.copy(busy = operation, error = null, signupRefusal = null)
        try {
            val status = call()
            mutable.value = mutable.value.copy(status = status, loading = false, unreachable = false, loadError = null)
            return status
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val code = (error as? GatewayException.ServerError)?.code
            mutable.value = when {
                error is GatewayException.NotFound -> State(loading = false, absent = true)
                // The relay won't make the account: the screen offers what is left instead of an error.
                operation == "connect" && cloudAccountCreateRefused(code) -> mutable.value.copy(signupRefusal = code)
                else -> mutable.value.copy(error = operationError(error))
            }
            return null
        } finally {
            mutable.value = mutable.value.copy(busy = null)
        }
    }

    /**
     * The portal's text for a refusal whose code it knows; any other failure reads as a connection
     * problem. A change that needs the owner's passkey is made where the app can ask for it.
     */
    private fun operationError(error: Exception): String =
        if ((error as? GatewayException.ServerError)?.code == "STEP_UP_REQUIRED") CLOUD_ACCOUNT_STEP_UP
        else cloudAccountKnownErrorText((error as? GatewayException.ServerError)?.code) ?: CLOUD_ACCOUNT_REQUEST_FAILED
}
