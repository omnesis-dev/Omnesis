// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.omnesis.android.R
import dev.omnesis.android.session.SignInBrowser
import dev.omnesis.android.session.SignInVisit
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.sourcesetup.CatchPlan
import dev.omnesis.android.transport.sourcesetup.SignInAddress
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInRequest
import dev.omnesis.android.transport.sourcesetup.SignInReturn
import dev.omnesis.android.transport.sourcesetup.SignInReturns
import dev.omnesis.android.transport.sourcesetup.SignInStep
import dev.omnesis.android.transport.sourcesetup.SignInWay
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsEntry
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsSpec
import dev.omnesis.android.transport.sourcesetup.SourceHost
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.transport.sourcesetup.SourceSetupGateway
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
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
    /** The person said no at the provider, which is an answer and not an error. */
    val isDeclined: Boolean = false,
) {
    companion object {
        fun of(record: SignInRecord): SignInProblem {
            val detail = record.errorDetail
            // A source also reports "denied" when a platform turns the account down, so its own
            // words are kept wherever it gave any.
            if (detail?.code == "denied") return declined(record.errorMessage, detail.remedy)
            return SignInProblem(
                message = record.errorMessage?.let(Words::Said) ?: words(R.string.add_source_sign_in_failed),
                remedy = detail?.remedy,
                wait = SourceMoment.wait(detail?.retryAfterMs),
                missingCredentials = detail?.fileKey?.takeIf { detail.code == "missing-credentials" },
                areCredentialsRejected = detail?.code == "credential-rejected",
            )
        }

        /** The person said no, or the source turned them down for the reason it [said]. */
        fun declined(said: String? = null, remedy: String? = null) = SignInProblem(
            message = words(R.string.add_source_cancelled_title),
            remedy = listOfNotNull(said, remedy).filter(String::isNotBlank).joinToString("\n").ifEmpty { null },
            isDeclined = true,
        )
    }
}

/**
 * One running sign-in, followed by reading its record until it is over.
 *
 * The record holds everything the screen needs, so the person can leave for a browser for as long
 * as the sign-in lives: the next read picks up wherever it has got to. Its state is snapshot state,
 * which the screens read directly.
 *
 * A sign-in that ends on `localhost` ends on this phone when it is opened here: the app listens on
 * that address, and passes on what the browser brings. Other sign-ins end on the provider's sign-in
 * page, which opens this app, or on the gateway, whose record then says so. Where a way does not
 * work, the sign-in is started again for the next one the gateway offers.
 *
 * [detached] outlives the screen, so leaving it can still stop the sign-in on the gateway.
 */
class SourceSignIn(
    private val gateway: SourceSetupGateway,
    private val detached: CoroutineScope,
    private val browser: SignInBrowser,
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

    /** The code that came back is here until the gateway can be reached. */
    var isCodeWaiting by mutableStateOf(false)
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

    /** A page on its way to the browser, until [show] has shown it. */
    class Opening(val address: String)

    var opening by mutableStateOf<Opening?>(null)
        private set

    /** The page being shown has been opened, and has not come back yet. */
    var isAwaitingReturn by mutableStateOf(false)
        private set

    /** The address this sign-in ends on is taken on this phone, and there is no way around it. */
    private var isAddressTaken by mutableStateOf(false)

    /** Whether the page being shown brings the person back here by itself. */
    val comesBack: Boolean
        get() = (step as? SignInStep.Page)
            ?.let { it.start != null || it.finishesOnGateway || (it.catchPlan != null && !isAddressTaken) } == true

    /** Whether a sign-in that ends on `localhost` ends on this phone, rather than on the collector's computer. */
    val catchesLoopback: Boolean
        get() = (step as? SignInStep.Page)?.catchable == true && !isAddressTaken

    /** What leads to another way to sign in than the page being shown; null when there is none. */
    val otherWay: List<String>?
        get() = (step as? SignInStep.Page)?.otherWay?.takeIf { it != skipped }

    @Volatile private var flowId: String? = null
    private var isCancelled = false
    private val wake = Channel<Unit>(Channel.CONFLATED)

    /** The browser brought a code, which the gateway has not refused. */
    var hasReturned by mutableStateOf(false)
        private set

    /** Where [run]'s own work goes on. */
    private var running: CoroutineScope? = null
    private var visit: SignInVisit? = null
    private var listener: AutoCloseable? = null
    private var listenerEnd: Job? = null

    /** What the browser brought back, and the sign-in it was sent there for. */
    private class Returned(val flowId: String, val back: SignInReturn)

    private val returns = Channel<Returned>(Channel.UNLIMITED)

    /** The ways the running sign-in was told to skip. */
    private var skipped: List<String>? = null

    /** The ways to skip in the sign-in that is to be started instead of the running one. */
    @Volatile private var nextSkip: List<String>? = null

    /** The person was sent to the browser, and has not been seen here since. */
    private var isInBrowser = false

    /** Whether the next page is opened without another tap. */
    private var opensNextPage = false

    /** How the sign-in ended in the browser. */
    private var ended: Outcome? = null

    /** Starts the sign-in and follows it to its end. */
    suspend fun run(request: SignInRequest, acceptsAuthCode: Boolean): Outcome = coroutineScope {
        val opened = browser.visit(::openedWith)
        visit = opened
        running = this
        val returning = launch { for (returned in returns) take(returned.flowId, returned.back) }
        try {
            val outcome = start(request) ?: follow(request, acceptsAuthCode)
            if (outcome != Outcome.Cancelled) leaveBrowser()
            outcome
        } finally {
            returning.cancel()
            stopListening()
            running = null
            visit = null
            opened.close()
        }
    }

    /** Has the gateway start the sign-in; answers how it ended when it did not start. */
    private suspend fun start(request: SignInRequest): Outcome? {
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
        return null
    }

    private suspend fun startAnotherWay(request: SignInRequest, skip: List<String>): Outcome? {
        nextSkip = null
        skipped = skip
        isAddressTaken = false
        opensNextPage = true
        // Stopped before the next one starts: both would use the same address on the computer.
        val left = flowId
        flowId = null
        left?.let { runCatching { gateway.cancelSignIn(it) } }
        return start(request.copy(returns = request.returns.copy(skip = skip)))
    }

    private suspend fun follow(request: SignInRequest, acceptsAuthCode: Boolean): Outcome {
        var failures = 0
        while (!isCancelled) {
            ended?.let { return it }
            nextSkip?.let { skip -> startAnotherWay(request, skip)?.let { return it } }
            val flowId = flowId ?: break
            try {
                val record = gateway.signIn(flowId)
                if (isCancelled) break
                if (ended != null) continue
                failures = 0
                isReconnecting = false
                if (record.state == "completed") return Outcome.Finished(record)
                if (nextSkip != null) continue
                if (record.state == "error") return Outcome.Failed(SignInProblem.of(record))
                status = record.message.takeIf { record.pendingChallenge != null }
                show(SignInStep.of(record, acceptsAuthCode, hasStartedOver = skipped != null))
            } catch (error: CancellationException) {
                throw error
            } catch (_: GatewayException.NotFound) {
                if (ended != null || nextSkip != null) continue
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
        isAwaitingReturn = false
        answerProblem = null
        note = null
        leaveBrowser()
        if (next !is SignInStep.Page) return
        if (opensNextPage) {
            opensNextPage = false
            if (comesBack) openPage()
        }
        if (comesBack) visit?.prepare()
    }

    /** Takes the browser away when the sign-in has gone past the page it shows. */
    private fun leaveBrowser() {
        if (!isInBrowser) return
        isInBrowser = false
        visit?.comeBack()
    }

    /** Starts the sign-in over on the next way back, and opens its page. */
    fun goAnotherWay() {
        otherWay?.let(::startOver)
    }

    /** Starts the sign-in over on [way], and opens its page. */
    fun goThrough(way: SignInWay) {
        if (!way.isCurrent) startOver(way.skip)
    }

    private fun startOver(skip: List<String>) {
        nextSkip = skip
        stopListening()
        hasReturned = false
        isCodeWaiting = false
        opening = null
        isAwaitingReturn = false
        step = SignInStep.Starting
        status = null
        answerProblem = null
        note = null
        readNow()
    }

    /**
     * Opens the page in the browser, once this phone is ready for its return. Where the address is
     * taken the sign-in goes another way; without one, the page is left for the person to open.
     */
    fun openPage() {
        val page = step as? SignInStep.Page ?: return
        val plan = page.catchPlan
        if (plan != null && !isAddressTaken && !listen(plan)) {
            if (otherWay != null) goAnotherWay() else isAddressTaken = true
            return
        }
        val address = page.start ?: page.url
        if (!SignInAddress.isWebPage(address)) return
        opening = Opening(address)
        isAwaitingReturn = true
    }

    /** Puts [opening] in front of the person, over the screen of [from]. */
    suspend fun show(opening: Opening, from: Context) {
        isInBrowser = true
        visit?.open(from, opening.address)
        if (this.opening === opening) this.opening = null
    }

    /** Answers false when the address is taken. */
    private fun listen(plan: CatchPlan): Boolean {
        if (listener != null) return true
        val visit = visit ?: return false
        val flowId = flowId ?: return false
        listener = visit.listen(plan) { back ->
            if (isCurrent(flowId)) visit.comeBack()
            returns.trySend(Returned(flowId, back))
        } ?: return false
        listenerEnd = running?.launch {
            delay(LISTENING_MS)
            stopListening()
        }
        return true
    }

    private fun stopListening() {
        listenerEnd?.cancel()
        listener?.close()
        listener = null
    }

    /** The sign-in page opened the app; other addresses than this sign-in's own are nobody's. */
    private fun openedWith(address: String) {
        val page = (step as? SignInStep.Page)?.takeIf { it.start != null } ?: return
        val flowId = flowId ?: return
        SignInReturns.readAppAddress(page.url, address)?.let { returns.trySend(Returned(flowId, it)) }
    }

    /** Whether [flowId] is the sign-in being followed, and not one the person is leaving for another way. */
    private fun isCurrent(flowId: String) = flowId == this.flowId && nextSkip == null

    /** Takes what the provider sent the browser back with for [flowId]; nothing of a sign-in that was left. */
    private suspend fun take(flowId: String, back: SignInReturn) {
        if (!isCurrent(flowId)) return
        stopListening()
        isInBrowser = false
        when (back) {
            is SignInReturn.Code -> {
                hasReturned = true
                var attempt = 0
                // The code is good for one sign-in only, so it is not dropped over a lost connection.
                while (send(settled = null, to = flowId) { gateway.sendSignInCode(it, back.code, back.scope) }) {
                    attempt += 1
                    // It is sent again without being asked for, so there is nothing to answer for.
                    answerProblem = null
                    isCodeWaiting = true
                    delay(intervalMs * attempt.coerceAtMost(6))
                    if (!isCurrent(flowId)) return
                }
                if (!isCurrent(flowId)) return
                isCodeWaiting = false
                if (answerProblem != null) hasReturned = false
            }
            is SignInReturn.Refused -> {
                stop(flowId, back)
                ended = Outcome.Failed(
                    if (back.denied) SignInProblem.declined()
                    else SignInProblem(words(R.string.add_source_refused_by_provider)),
                )
                readNow()
            }
        }
    }

    /** The person has this app in front of them. */
    fun isInFront() {
        isInBrowser = false
        readNow()
    }

    private fun readNow() {
        wake.trySend(Unit)
    }

    /** Leaves the sign-in, and has the gateway stop it. */
    fun cancel() {
        if (isCancelled) return
        isCancelled = true
        flowId?.let(::stop)
        readNow()
    }

    private fun stop(flowId: String, refused: SignInReturn.Refused? = null) {
        this.flowId = null
        detached.launch { runCatching { gateway.cancelSignIn(flowId, refused) } }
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

    suspend fun answer(questionId: String, answer: Map<String, String>) {
        send(settled = null) { gateway.answerSignIn(it, questionId, answer) }
    }

    /**
     * Passes on what the provider's own window reported. It can report more than once, and the
     * sign-in goes on until the provider is done.
     */
    suspend fun submitWidgetResult(token: String, metadata: JsonObject) {
        send(words(R.string.add_source_waiting)) { gateway.sendWidgetResult(it, token, metadata) }
    }

    /** Sends an answer to the sign-in [to]; true when it did not get there and the same one may well do so later. */
    private suspend fun send(settled: Words?, to: String? = flowId, request: suspend (String) -> Unit): Boolean {
        val flowId = to ?: return false
        if (isSending) return true
        isSending = true
        answerProblem = null
        try {
            request(flowId)
            if (isCurrent(flowId)) note = settled
            return false
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if (!isCurrent(flowId)) return false
            if (error is GatewayException.ServerError && error.status == 409) {
                note = words(R.string.add_source_code_already)
            } else if (!isCancelled) {
                answerProblem = failureWords(error)
            }
            return !isCancelled && isPassing(error)
        } finally {
            isSending = false
            readNow()
        }
    }

    /** Where a sign-in that comes back through the sign-in page starts. */
    private val SignInStep.Page.start: String? get() = signInPage?.let { SignInReturns.signInPageStart(it, url) }

    private companion object {
        /** As long as a gateway keeps a sign-in open. */
        const val LISTENING_MS = 15 * 60_000L
    }
}

/** The credentials a sign-in needs before it can start. */
data class CredentialsAsk(
    val providerName: String,
    /** With the gateway's own address written in. */
    val spec: SourceCredentialsSpec,
    val deviceName: String,
    /** The credentials are there and were turned down, so the fields come first and the guide is a step back. */
    val opensOnFields: Boolean = false,
    /** What was picked in the guide's steps before, by field name. */
    val choices: Map<String, String> = emptyMap(),
) {
    /** What [fields] holds that the person picked in the guide rather than typed. */
    fun choicesIn(fields: Map<String, String>): Map<String, String> =
        fields.filterKeys { name -> spec.fields.any { it.name == name && it.hidden } }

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
