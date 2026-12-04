// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.wear.core

import dev.omnesis.android.wearprotocol.AskOutcome
import dev.omnesis.android.wearprotocol.DictationGate
import dev.omnesis.android.wearprotocol.AskRequest
import dev.omnesis.android.wearprotocol.AskResult
import dev.omnesis.android.wearprotocol.QueuedRelay
import dev.omnesis.android.wearprotocol.RelayPatience
import dev.omnesis.android.wearprotocol.VoiceNudge
import dev.omnesis.android.wearprotocol.WearCodec
import dev.omnesis.android.wearprotocol.WearDataLayer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds

/** How a relayed question ended, and the conversation it ran in when the phone named one. */
data class AskSettlement(val outcome: AskOutcome, val conversationId: String? = null, val unsavedQuestion: String? = null)

/**
 * Relays one question to the phone and waits for how it ended.
 *
 * A phone app the system has evicted takes a while to start, so an
 * unreachable phone is retried for the whole [RelayPatience.DELIVERY_WINDOW];
 * past it the question is queued as a DataItem, which the system delivers
 * whenever the phone app next runs. Only an unreachable phone is retried:
 * every other outcome means the phone has the question, so it is never asked
 * twice.
 */
class AskRelay(
    private val link: PhoneLink,
    private val environment: WatchEnvironment,
    private val log: WatchLog,
    private val captureGate: suspend () -> DictationGate? = { link.gate() },
    private val holdAsk: suspend (AskRequest) -> Unit = { throw java.io.IOException("capture storage unavailable") },
    private val stageAsk: suspend (AskRequest) -> Unit = {},
    private val finishAsk: (String) -> Unit = {},
) {
    private class Pending(val ref: String, val settled: CompletableDeferred<AskSettlement>) {
        var verifiedResult = false
    }

    /**
     * The send in flight, settled by whichever of the phone's reply, its
     * separate result message, or the timeout comes first.
     */
    private var pending: Pending? = null

    /**
     * Relay [request] until the phone takes it or the delivery window closes,
     * then queue it. [onWaking] runs before each pause between attempts.
     * Cancelling the caller stops the relay at once and queues nothing: an
     * answer to a question the person replaced would arrive unprompted.
     */
    suspend fun relay(request: AskRequest, onWaking: () -> Unit): AskSettlement {
        try { stageAsk(request.copy(recoveryOnly = true)) }
        catch (_: java.io.IOException) {
            return AskSettlement(AskOutcome.Failed("Could not keep the question. Its original text remains below."), unsavedQuestion = request.question)
        }
        return try { deliver(request, onWaking) } finally { finishAsk(request.ref) }
    }

    private suspend fun deliver(request: AskRequest, onWaking: () -> Unit): AskSettlement {
        if (captureGate()?.captureOwnershipSupported != true) {
            return try {
                holdAsk(request.copy(recoveryOnly = true))
                AskSettlement(AskOutcome.Failed("Kept on your Watch. Update Omnesis on your phone to send."))
            } catch (_: java.io.IOException) { AskSettlement(AskOutcome.Failed("Could not keep this question. Its original text remains below."), unsavedQuestion = request.question) }
        }
        val started = environment.now()
        var attempts = 0
        var lastCode: Int? = null
        while (true) {
            waitForReachability()
            attempts += 1
            val attempt = sendOnce(request)
            val elapsed = (environment.now() - started).milliseconds
            if (attempt.settlement.outcome != AskOutcome.PhoneUnreachable) {
                log.info("Relay reached the phone on attempt $attempts after ${elapsed.inWholeMilliseconds} ms")
                return if (attempt.uncertain) keepUncertain(request) else attempt.settlement
            }
            lastCode = attempt.code
            log.info("Relay attempt $attempts found the phone unreachable after ${elapsed.inWholeMilliseconds} ms (code $lastCode)")
            if (attempt.phoneCannotReceive) {
                return keepUncertain(request)
            }
            val pause = RelayPatience.pause(attempts, elapsed) ?: break
            onWaking()
            delay(pause)
        }
        val queued = QueuedRelay(request, environment.now(), relayAttempts = attempts, relayLastError = lastCode)
        if (!link.putItem(WearDataLayer.queuedPath(request.ref), WearCodec.encode(queued))) {
            return keepUncertain(request)
        }
        link.send(WearDataLayer.VOICE_NUDGE_PATH, WearCodec.encode(VoiceNudge))
        log.info("Relay queued for the phone after $attempts live attempts")
        return AskSettlement(AskOutcome.QueuedForPhone)
    }

    private suspend fun keepUncertain(request: AskRequest): AskSettlement {
        // A listener on an older/wrong peer may refuse the new path, while
        // an ambiguous timeout may already have taken the question. Keep
        // its original text without automatically replaying it anywhere.
        return try {
            holdAsk(request.copy(recoveryOnly = true))
            AskSettlement(AskOutcome.Failed(RECOVERY_REASON))
        } catch (_: java.io.IOException) {
            log.error("Could not retain the original question for recovery")
            AskSettlement(AskOutcome.Failed("Could not keep the question. Check your phone before asking again."), unsavedQuestion = request.question)
        }
    }

    /**
     * The phone's result message for [ref], sent beside its reply so a lost
     * reply does not strand the wait. A result for any other question is
     * ignored.
     */
    fun resolve(ref: String, result: AskResult) {
        val waiting = pending?.takeIf { it.ref == ref } ?: return
        waiting.verifiedResult = true
        waiting.settled.complete(AskSettlement(result.toOutcome(), result.conversationId))
    }

    private class Attempt(val settlement: AskSettlement, val phoneCannotReceive: Boolean = false, val code: Int? = null, val uncertain: Boolean = false)

    private suspend fun sendOnce(request: AskRequest): Attempt = coroutineScope {
        val settled = CompletableDeferred<AskSettlement>()
        val waiting = Pending(request.ref, settled)
        pending = waiting
        var unreachable: LinkReply.Unreachable? = null
        val send = launch {
            val reply = link.request(WearDataLayer.ASK_PATH, WearCodec.encode(request))
            unreachable = reply as? LinkReply.Unreachable
            waiting.verifiedResult = reply is LinkReply.Reply && (WearCodec.decode(reply.payload) as? AskResult)?.ref == request.ref
            settled.complete(settlement(reply, request.ref))
        }
        try {
            // Without this cap a reply the Data Layer lost would leave the watch waiting forever.
            val settlement = withTimeoutOrNull(RelayPatience.SEND_TIMEOUT) { settled.await() }
                ?: AskSettlement(AskOutcome.AnswerOnPhone)
            Attempt(settlement, unreachable?.phoneCannotReceive == true, unreachable?.code,
                uncertain = !waiting.verifiedResult && settlement.outcome != AskOutcome.PhoneUnreachable)
        } finally {
            send.cancel()
            if (pending === waiting) pending = null
        }
    }

    private fun settlement(reply: LinkReply, ref: String): AskSettlement = when (reply) {
        is LinkReply.Reply -> {
            val result = WearCodec.decode(reply.payload) as? AskResult
            if (result == null || (result.ref != null && result.ref != ref)) {
                AskSettlement(AskOutcome.RelayFailed)
            } else {
                AskSettlement(result.toOutcome(), result.conversationId)
            }
        }
        is LinkReply.Unreachable -> AskSettlement(AskOutcome.PhoneUnreachable)
        // The phone took the question but its answer outran the wait; the
        // phone delivers it as a notification.
        is LinkReply.TimedOut -> AskSettlement(AskOutcome.StillWorking)
        is LinkReply.LinkDown -> AskSettlement(AskOutcome.WatchLinkInactive)
        is LinkReply.Failed -> AskSettlement(AskOutcome.RelayFailed)
    }

    /**
     * Give the link a moment to report the phone connected. Returns either
     * way: an unreachable send still ends in the stated failure.
     */
    private suspend fun waitForReachability() {
        repeat(REACHABILITY_POLLS) {
            if (link.phoneReachable()) return
            delay(REACHABILITY_POLL_INTERVAL)
        }
    }

    companion object {
        private const val REACHABILITY_POLLS = 20
        private val REACHABILITY_POLL_INTERVAL: Duration = 150.milliseconds
        const val RECOVERY_REASON = "Kept on your Watch for recovery. Check your phone before asking again."
    }

}
