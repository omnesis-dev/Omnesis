// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.sourcesetup.SignInAddress
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInRequest
import dev.omnesis.android.transport.sourcesetup.SignInStep
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsEntry
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsSpec
import dev.omnesis.android.transport.sourcesetup.SourceHost
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.transport.sourcesetup.SourceSetupGateway
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject

/** Why a sign-in did not go through, and what can be done about it. */
data class SignInProblem(
    val message: Words,
    val remedy: String? = null,
    /** When a new attempt is worth making. */
    val wait: Words? = null,
    /** The credentials the provider lacks, when that is what stopped it. */
    val missingCredentials: String? = null,
    /** The provider, or the source, turned the credentials down. */
    val areCredentialsRejected: Boolean = false,
) {
    companion object {
        fun of(record: SignInRecord): SignInProblem {
            val detail = record.errorDetail
            return SignInProblem(
                message = record.errorMessage?.let(Words::Said) ?: words(R.string.add_source_sign_in_failed),
                remedy = detail?.remedy,
                wait = SourceMoment.wait(detail?.retryAfterMs),
                missingCredentials = detail?.fileKey?.takeIf { detail.code == "missing-credentials" },
                areCredentialsRejected = detail?.code == "credential-rejected",
            )
        }
    }
}

/**
 * One running sign-in, followed by reading its record until it is over.
 *
 * The record holds everything the screen needs, so the person can leave for a browser for as long
 * as the sign-in lives: the next read picks up wherever it has got to. Its state is snapshot state,
 * which the screens read directly.
 *
 * [detached] outlives the screen, so leaving it can still stop the sign-in on the gateway.
 */
class SourceSignIn(
    private val gateway: SourceSetupGateway,
    private val detached: CoroutineScope,
    private val intervalMs: Long = 1_200,
    initialStep: SignInStep = SignInStep.Starting,
) {
    sealed interface Outcome {
        data class Finished(val record: SignInRecord) : Outcome

        data class Failed(val problem: SignInProblem) : Outcome

        /** The person left; nobody is waiting for the result. */
        data object Cancelled : Outcome
    }

    var step by mutableStateOf(initialStep)
        private set

    /** What the provider says is going on while its question stands. */
    var status by mutableStateOf<String?>(null)
        private set

    /** The gateway cannot be reached; the sign-in itself goes on there. */
    var isReconnecting by mutableStateOf(false)
        private set

    /** An answer is on its way. */
    var isSending by mutableStateOf(false)
        private set

    /** Why the last answer was not taken. */
    var answerProblem by mutableStateOf<Words?>(null)
        private set

    /** What came of the last answer, when nothing is wrong. */
    var note by mutableStateOf<Words?>(null)
        private set

    private var flowId: String? = null
    private var isCancelled = false
    private val wake = Channel<Unit>(Channel.CONFLATED)

    /** Starts the sign-in and follows it to its end. */
    suspend fun run(request: SignInRequest, acceptsAuthCode: Boolean): Outcome {
        val started = try {
            gateway.startSignIn(request)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            return if (isCancelled) Outcome.Cancelled else Outcome.Failed(SignInProblem(failureWords(error)))
        }
        // The person left while the gateway was starting it.
        if (isCancelled) {
            stop(started)
            return Outcome.Cancelled
        }
        flowId = started
        return follow(started, acceptsAuthCode)
    }

    private suspend fun follow(flowId: String, acceptsAuthCode: Boolean): Outcome {
        var failures = 0
        while (!isCancelled) {
            try {
                val record = gateway.signIn(flowId)
                if (isCancelled) break
                failures = 0
                isReconnecting = false
                if (record.state == "completed") return Outcome.Finished(record)
                if (record.state == "error") return Outcome.Failed(SignInProblem.of(record))
                status = record.message.takeIf { record.pendingChallenge != null }
                show(SignInStep.of(record, acceptsAuthCode))
            } catch (error: CancellationException) {
                throw error
            } catch (_: GatewayException.NotFound) {
                return if (isCancelled) Outcome.Cancelled else Outcome.Failed(SignInProblem(words(R.string.add_source_sign_in_expired)))
            } catch (error: Exception) {
                if (isCancelled) break
                if (!isPassing(error)) {
                    stop(flowId)
                    return Outcome.Failed(SignInProblem(failureWords(error)))
                }
                failures += 1
                // One lost read is what coming back from the browser looks like.
                isReconnecting = failures > 1
            }
            withTimeoutOrNull(intervalMs * failures.coerceIn(1, 6)) { wake.receive() }
        }
        return Outcome.Cancelled
    }

    private fun show(next: SignInStep) {
        if (next == step) return
        step = next
        answerProblem = null
        note = null
    }

    /** Reads the record now, for when the app is back in front. */
    fun readNow() {
        wake.trySend(Unit)
    }

    /** Leaves the sign-in, and has the gateway stop it. */
    fun cancel() {
        if (isCancelled) return
        isCancelled = true
        flowId?.let(::stop)
        readNow()
    }

    private fun stop(flowId: String) {
        this.flowId = null
        detached.launch { runCatching { gateway.cancelSignIn(flowId) } }
    }

    /** Sends the last page's address, or the code in it. */
    suspend fun submitCode(input: String) {
        when (val pasted = SignInAddress.codeIn(input)) {
            is SignInAddress.Pasted.Code ->
                send(words(R.string.add_source_code_submitted)) { gateway.sendSignInCode(it, pasted.code) }
            is SignInAddress.Pasted.Problem -> answerProblem = words(
                when (pasted) {
                    SignInAddress.Pasted.Problem.EMPTY -> R.string.add_source_code_empty
                    SignInAddress.Pasted.Problem.UNREADABLE_ADDRESS -> R.string.add_source_code_bad_url
                    SignInAddress.Pasted.Problem.NO_CODE_IN_ADDRESS -> R.string.add_source_code_no_param
                    SignInAddress.Pasted.Problem.NOT_A_CODE -> R.string.add_source_code_invalid
                    SignInAddress.Pasted.Problem.UNDECODABLE -> R.string.add_source_code_decode
                },
            )
        }
    }

    suspend fun answer(questionId: String, answer: Map<String, String>) =
        send(settled = null) { gateway.answerSignIn(it, questionId, answer) }

    /**
     * Passes on what the provider's own window reported. It can report more than once, and the
     * sign-in goes on until the provider is done.
     */
    suspend fun submitWidgetResult(token: String, metadata: JsonObject) =
        send(words(R.string.add_source_waiting)) { gateway.sendWidgetResult(it, token, metadata) }

    private suspend fun send(settled: Words?, request: suspend (String) -> Unit) {
        val flowId = flowId ?: return
        if (isSending) return
        isSending = true
        answerProblem = null
        try {
            request(flowId)
            note = settled
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if (error is GatewayException.ServerError && error.status == 409) {
                note = words(R.string.add_source_code_already)
            } else if (!isCancelled) {
                answerProblem = failureWords(error)
            }
        } finally {
            isSending = false
            readNow()
        }
    }
}

/** The credentials a sign-in needs before it can start. */
data class CredentialsAsk(
    val providerName: String,
    /** With the gateway's own address written in. */
    val spec: SourceCredentialsSpec,
    val deviceName: String,
) {
    /**
     * The credentials are the account itself: they go with the sign-in and are stored by the
     * source once it knows whose they are.
     */
    val isAccount: Boolean get() = spec.perAccount
}

/**
 * What the sign-in screens drive, whether a source is being added or an account signed in to again.
 */
interface SignInHost {
    fun submitCredentials(fields: Map<String, String>)
    fun retrySignIn()
    fun changeCredentials()
}

/**
 * The credentials to ask for before [offer]'s sign-in, or null when it can start. A lookup that
 * fails does not stop it: the sign-in says itself when credentials are missing.
 */
internal suspend fun SourceSetupGateway.credentialsBefore(offer: SourceOffer, device: SourceHost, isAdded: (String) -> Boolean): CredentialsAsk? {
    val spec = offer.credentials ?: return null
    val entries = try {
        credentialsEntries(device.id)
    } catch (error: CancellationException) {
        throw error
    } catch (_: Exception) {
        return null
    }
    val entry = entries.firstOrNull { it.fileKey == spec.fileKey }
    return entry?.takeIf { needsCredentials(spec, it, isAdded) }?.let { ask(it, device) }
}

/** The credentials the provider keeps under [fileKey]. */
internal suspend fun SourceSetupGateway.credentialsUnder(fileKey: String, device: SourceHost): CredentialsAsk? =
    credentialsEntries(device.id).firstOrNull { it.fileKey == fileKey }?.let { ask(it, device) }

private suspend fun SourceSetupGateway.ask(entry: SourceCredentialsEntry, device: SourceHost) =
    CredentialsAsk(entry.providerName, entry.spec.expanding(gatewayOrigin()), device.name)
