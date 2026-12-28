// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.omnesis.android.R
import dev.omnesis.android.session.SignInBrowser
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInRequest
import dev.omnesis.android.transport.sourcesetup.SourceHost
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.transport.sourcesetup.SourceSetupGateway
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Signing in again to an account whose sources are already there. */
class SignInAgainFlow(
    val group: SignInAgainGroup,
    deviceName: String,
    private val gateway: SourceSetupGateway,
    private val scope: CoroutineScope,
    private val detached: CoroutineScope,
    private val browser: SignInBrowser,
    /** Called when the account's sources have been renewed. */
    private val onChange: () -> Unit = {},
) : SignInHost {
    sealed interface Stage {
        data class Working(val text: Words) : Stage

        /** Nothing can run the sign-in while its computer is offline. */
        data object Offline : Stage

        data class Credentials(val ask: CredentialsAsk) : Stage

        data class SigningIn(val signIn: SourceSignIn) : Stage

        data class SignInFailed(val problem: SignInProblem) : Stage

        /** The browser was signed in to another account. */
        data class WrongAccount(val account: String) : Stage

        data class Done(val record: SignInRecord) : Stage

        data class Failed(val text: Words) : Stage
    }

    var stage by mutableStateOf<Stage>(Stage.Working(words(R.string.add_source_starting)))
        private set
    var offer by mutableStateOf<SourceOffer?>(null)
        private set
    var deviceName by mutableStateOf(deviceName)
        private set
    var isSavingCredentials by mutableStateOf(false)
        private set
    var credentialsProblem by mutableStateOf<Words?>(null)
        private set

    private var accountCredentials: Map<String, String>? = null

    /** What was picked in the credentials guide, for when they have to be entered again. */
    private var credentialChoices: Map<String, String> = emptyMap()
    private var hasLeft = false

    /** Finds the source's sign-in on its computer and starts it. */
    fun start() = perform(Stage.Working(words(R.string.add_source_starting))) {
        val found = gateway.sourceOffers().firstOrNull { it.id == group.sourceType }
        val host = found?.hosts?.firstOrNull { it.id == group.deviceId } ?: return@perform Stage.Offline
        offer = found
        deviceName = host.name
        newSignIn()
    }

    /** Leaves the flow, and stops a sign-in that is still running. */
    fun leave() {
        hasLeft = true
        (stage as? Stage.SigningIn)?.signIn?.cancel()
    }

    /** Tries again from wherever it stopped. */
    override fun retrySignIn() {
        accountCredentials = null
        if (offer == null) start() else goTo(newSignIn())
    }

    private fun perform(whileWorking: Stage?, action: suspend () -> Stage?) {
        if (hasLeft) return
        whileWorking?.let { stage = it }
        scope.launch {
            val next = try {
                action()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                Stage.Failed(failureWords(error))
            }
            if (!hasLeft && next != null) goTo(next)
        }
    }

    private fun newSignIn() = Stage.SigningIn(SourceSignIn(gateway, detached, browser))

    private fun goTo(next: Stage) {
        stage = next
        if (next is Stage.SigningIn) follow(next.signIn)
    }

    private fun follow(signIn: SourceSignIn) {
        val offer = offer ?: return
        val request = SignInRequest(offer.id, group.deviceId, group.accountId, credentials = accountCredentials)
        scope.launch {
            val outcome = signIn.run(request, offer.acceptsAuthCode)
            if (!hasLeft && (stage as? Stage.SigningIn)?.signIn === signIn) settle(outcome)
        }
    }

    private fun settle(outcome: SourceSignIn.Outcome) {
        when (outcome) {
            SourceSignIn.Outcome.Cancelled -> Unit
            is SourceSignIn.Outcome.Failed -> {
                val missing = outcome.problem.missingCredentials
                if (missing != null) askForCredentials(missing) else stage = Stage.SignInFailed(outcome.problem)
            }
            is SourceSignIn.Outcome.Finished -> {
                val accounts = outcome.record.accountIds
                when {
                    group.accountId in accounts -> finish(outcome.record)
                    accounts.isEmpty() -> stage = Stage.SignInFailed(SignInProblem(words(R.string.add_source_sign_in_failed)))
                    else -> stage = Stage.WrongAccount(accounts.joinToString(", "))
                }
            }
        }
    }

    private fun finish(record: SignInRecord) = perform(Stage.Working(words(R.string.add_source_refreshing))) {
        gateway.finishSigningInAgain(group.deviceId, group.providerType, group.accountId)
        onChange()
        Stage.Done(record)
    }

    override fun changeCredentials() {
        offer?.credentials?.let { askForCredentials(it.fileKey, again = true) }
    }

    private fun askForCredentials(fileKey: String, again: Boolean = false) = perform(Stage.Working(words(R.string.add_source_checking))) {
        gateway.credentialsUnder(fileKey, SourceHost(group.deviceId, deviceName))
            ?.let { Stage.Credentials(it.copy(opensOnFields = again, choices = credentialChoices)) }
            ?: Stage.Failed(words(R.string.add_source_error_fallback))
    }

    override fun submitCredentials(fields: Map<String, String>) {
        val ask = (stage as? Stage.Credentials)?.ask ?: return
        if (isSavingCredentials) return
        credentialsProblem = null
        credentialChoices = ask.choicesIn(fields)
        if (ask.isAccount) {
            accountCredentials = fields
            goTo(newSignIn())
            return
        }
        isSavingCredentials = true
        perform(null) {
            try {
                gateway.saveCredentials(ask.spec.fileKey, group.deviceId, fields)
                newSignIn()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                credentialsProblem = failureWords(error)
                null
            } finally {
                isSavingCredentials = false
            }
        }
    }
}
