// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.wear

import dev.omnesis.android.wearprotocol.AskActivityEvent
import dev.omnesis.android.wearprotocol.AskActivitySnapshot
import dev.omnesis.android.wearprotocol.AskActivityTimeline
import dev.omnesis.android.wearprotocol.AskOutcome
import dev.omnesis.android.wearprotocol.AskProgress
import dev.omnesis.android.wearprotocol.AskRequest
import dev.omnesis.android.wearprotocol.AskResult
import dev.omnesis.android.wearprotocol.LiveAskLedger
import dev.omnesis.android.wearprotocol.NoteAck
import dev.omnesis.android.wearprotocol.NoteCaptureTime
import dev.omnesis.android.wearprotocol.NoteOutcome
import dev.omnesis.android.wearprotocol.QueuedRelay
import dev.omnesis.android.wearprotocol.RelayInbox
import dev.omnesis.android.wearprotocol.TextNote
import dev.omnesis.android.wearprotocol.WearDataLayer
import java.time.ZoneOffset
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Sends one question's progress to the watch, a step at a time and in the
 * order the steps happened. Best effort: a watch that misses one keeps the
 * previous step on screen, and no failure here reaches the question.
 *
 * [report] is called from whatever runs the turn and never suspends; [deliver]
 * sends what was reported and returns once [finish] has been called and the
 * last step is out.
 */
internal class AskProgressReporter(
    private val gateway: WearGateway,
    private val nodeId: String,
    private val ref: String?,
) {
    private val timeline = AskActivityTimeline()
    private val pending = Channel<AskProgress>(Channel.UNLIMITED)
    private var sent: AskActivitySnapshot? = null

    @Synchronized
    fun report(event: AskActivityEvent) {
        val snapshot = timeline.apply(event)
        // A replayed event leaves the snapshot as it was; the watch already shows it.
        if (snapshot == sent) return
        sent = snapshot
        pending.trySend(AskProgress.of(snapshot, ref))
    }

    fun finish() {
        pending.close()
    }

    suspend fun deliver() {
        for (progress in pending) {
            attempt { gateway.sendMessage(nodeId, WearDataLayer.PROGRESS_PATH, progress) }
        }
    }

    companion object {
        /** How long a finished question waits for its last step to leave before the result follows. */
        val DRAIN_TIMEOUT: Duration = 500.milliseconds

        /**
         * Runs [turn] with a reporter whose steps are sent while it runs, and
         * returns once the steps reported are out or [DRAIN_TIMEOUT] has passed,
         * so the result that follows never overtakes them.
         */
        suspend fun <T> reporting(
            gateway: WearGateway,
            nodeId: String?,
            ref: String?,
            turn: suspend (report: (AskActivityEvent) -> Unit) -> T,
        ): T {
            if (nodeId == null) return turn {}
            return coroutineScope {
                val reporter = AskProgressReporter(gateway, nodeId, ref)
                val delivery = launch { reporter.deliver() }
                try {
                    turn(reporter::report)
                } finally {
                    reporter.finish()
                    withTimeoutOrNull(DRAIN_TIMEOUT) { delivery.join() }
                    delivery.cancel()
                }
            }
        }
    }
}

/**
 * Answers a question the watch sent as a request. The reply is the result;
 * the same result is also sent on its own first, so a reply lost on the way
 * back does not strand the watch on an answer that exists. A later copy of a
 * question already taken is answered from the first and never asked again.
 */
class TextAskRelay(
    private val gateway: WearGateway,
    private val asker: WatchAsker,
    private val handled: HandledRefs,
    private val recovery: WatchNoteSaver? = null,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val ledger = LiveAskLedger<CompletableDeferred<AskResult>>()

    suspend fun onRequest(nodeId: String, request: AskRequest): AskResult {
        val ref = request.ref.takeIf { it.isNotEmpty() }
        val question = request.trimmedQuestion ?: return AskResult.of(AskOutcome.Failed(), ref)
        val original = asker.forOwner(request.ownerKey)
        if (original == null || request.recoveryOnly) return retainQuestion(nodeId, request, question, ref)
        if (ref != null) {
            val waiter = CompletableDeferred<AskResult>()
            when (val claim = synchronized(ledger) { ledger.claim(ref, handled.claim(ref), waiter) }) {
                LiveAskLedger.Claim.Run -> Unit
                LiveAskLedger.Claim.Held -> return waiter.await()
                is LiveAskLedger.Claim.Reply -> return claim.result
                // Taken from a queued copy, or too long ago to remember: the answer is on its way another way.
                LiveAskLedger.Claim.Untracked -> return AskResult.of(AskOutcome.StillWorking, ref)
            }
        }
        // Whatever ends the turn, it is settled: a later copy of the question waits on this one.
        val run = attempt {
            AskProgressReporter.reporting(gateway, nodeId, ref) { report ->
                report(AskActivityEvent.RelayReceived)
                original.ask(question, request.resumedConversationId, report)
            }
        } ?: AskRun(AskOutcome.Failed())
        val result = if (asker.forOwner(request.ownerKey) == null) retainQuestion(nodeId, request, question, ref)
            else if (!acceptedTurn(run.outcome)) {
                val recovered = retainQuestion(nodeId, request, question, ref)
                if (handled.isCaptureKept(request.ref)) AskResult.of(run.outcome, ref, run.conversationId, run.messageId) else recovered
            } else {
                if (ref != null) {
                    handled.settleCapture(ref)
                    attempt { gateway.sendMessage(nodeId, WearDataLayer.NOTE_ACK_PATH, NoteAck.of(NoteOutcome.QUEUED_ON_PHONE, ref)) }
                }
                AskResult.of(run.outcome, ref, run.conversationId, run.messageId)
            }
        attempt { gateway.sendMessage(nodeId, WearDataLayer.RESULT_PATH, result) }
        if (ref != null) synchronized(ledger) { ledger.settle(ref, result) }.forEach { it.complete(result) }
        return result
    }
    private suspend fun retainQuestion(nodeId: String, request: AskRequest, question: String, ref: String?): AskResult {
        val retained = "Kept on your phone for local recovery. Open Unsent notes."
        val recoveryRef = "recovery:${request.ref}"
        if (handled.isHandled(recoveryRef)) return AskResult.of(AskOutcome.Failed(retained), ref)
        if (!handled.claim(recoveryRef, durable = false)) return AskResult.of(AskOutcome.Failed("This question is still being kept. Try again shortly."), ref)
        val saved = attempt { recovery?.save(question, NoteCaptureTime.at(now(), ZoneOffset.UTC), request.ref,
            audio = null, locale = null, ownerKey = request.ownerKey, holdForRecovery = true) }
        val kept = saved == NoteOutcome.SAVED || saved == NoteOutcome.QUEUED_ON_PHONE
        if (kept) {
            handled.settle(request.ref)
            handled.settleCapture(request.ref)
            handled.settle(recoveryRef)
            attempt { gateway.sendMessage(nodeId, WearDataLayer.NOTE_ACK_PATH, NoteAck.of(NoteOutcome.QUEUED_ON_PHONE, request.ref)) }
        } else handled.release(recoveryRef)
        return AskResult.of(AskOutcome.Failed(if (kept) retained else "The original pairing is unavailable. Keep this question and try again."), ref)
    }

}

/**
 * Saves a note the watch dictated as text and acknowledges durable custody.
 * A refused note is retained for local recovery; a failed save leaves the
 * watch's copy eligible for redelivery.
 */
class TextNoteRelay(
    private val notes: WatchNoteSaver,
    private val handled: HandledRefs,
    private val notifier: RelayNotifier,
) {
    suspend fun onRequest(note: TextNote): NoteAck {
        val text = note.trimmedText
        val captureTime = note.captureTime
        if (text == null || captureTime == null) return NoteAck.of(NoteOutcome.RELAY_FAILED, note.ref)
        // A concurrent save is not durable custody: its copy must stay on the watch.
        if (!handled.claimCapture(note.ref)) return NoteAck.of(if (handled.isCaptureKept(note.ref)) NoteOutcome.REACHED_PHONE else NoteOutcome.CAPTURE_FAILED, note.ref)
        return NoteAck.of(save(text, captureTime, note.ref, note.ownerKey), note.ref)
    }

    /**
     * Saves a note whose ref the caller has claimed, telling the person when
     * it could not be kept. The claim is written down only once the save has
     * returned, so a process that dies before then saves the note from its
     * next copy.
     */
    suspend fun save(text: String, captureTime: NoteCaptureTime, ref: String, ownerKey: String? = null, holdForRecovery: Boolean = false): NoteOutcome {
        var outcome = attempt { notes.save(text, captureTime, ref, audio = null, locale = null, ownerKey = ownerKey, holdForRecovery = holdForRecovery) }
            ?: NoteOutcome.CAPTURE_FAILED
        if (outcome == NoteOutcome.REJECTED && !holdForRecovery) {
            outcome = attempt { notes.save(text, captureTime, ref, audio = null, locale = null, ownerKey = ownerKey, holdForRecovery = true) }
                ?: NoteOutcome.CAPTURE_FAILED
        }
        if (outcome == NoteOutcome.SAVED || outcome == NoteOutcome.QUEUED_ON_PHONE || outcome == NoteOutcome.REACHED_PHONE) handled.settleCapture(ref)
        else handled.releaseCapture(ref)
        if (outcome == NoteOutcome.REJECTED || outcome == NoteOutcome.CAPTURE_FAILED) {
            notifier.post(RelayNotice.textNoteFailed)
        }
        return outcome
    }
}

/**
 * Acts on a relay the watch queued because the phone app never took it live.
 * A note is saved like a live one. A question is handed to the gateway and its
 * answer reaches the person as a notification: the gateway's push, or a local
 * one when the turn settled before a push was armed. A question too old to
 * answer is reported once, not dropped in silence. The item is deleted once
 * dealt with, whatever became of it.
 */
class QueuedRelayHandler(
    private val gateway: WearGateway,
    private val asker: WatchAsker,
    private val notes: TextNoteRelay,
    private val handled: HandledRefs,
    private val notifier: RelayNotifier,
    private val now: () -> Long,
) {
    suspend fun handle(item: WearItem): RelayInbox.Action? {
        val queued = item.payload as? QueuedRelay
        val queuedAt = queued?.queuedAt ?: now()
        val question = queued?.message as? AskRequest
        val originalAsker = question?.let { asker.forOwner(it.ownerKey) }
        if (question != null && handled.isCaptureKept(question.ref)) {
            acknowledge(item, NoteAck.of(NoteOutcome.REACHED_PHONE, question.ref))
            attempt { gateway.deleteItem(item.path, item.sourceNodeId) }
            return null
        }
        if (question != null &&
            (handled.isHandled(question.ref) || question.recoveryOnly || originalAsker == null || dev.omnesis.android.wearprotocol.RelayQueue.askIsAbandoned(queuedAt, now()))) {
            retainQuestion(item, question, queuedAt)
            return null
        }
        val action = queued?.let { handled.route(it, now()) }
        when (action) {
            is RelayInbox.Action.SaveNote -> {
                val outcome = notes.save(action.text, action.captureTime, action.ref, (queued?.message as? TextNote)?.ownerKey)
                if (outcome != NoteOutcome.SAVED && outcome != NoteOutcome.QUEUED_ON_PHONE && outcome != NoteOutcome.REACHED_PHONE) return action
                acknowledge(item, NoteAck.of(outcome, action.ref))
            }
            is RelayInbox.Action.Ask -> {
                val run = originalAsker?.handOff(action.question, action.conversationId) ?: return null
                if (question != null && (asker.forOwner(question.ownerKey) == null || !acceptedTurn(run.outcome))) {
                    if (!acceptedTurn(run.outcome)) RelayNotice.queuedAsk(run.outcome, run.conversationId)?.let(notifier::post)
                    retainQuestion(item, question, queuedAt)
                    return action
                }
                handled.settleCapture(action.ref)
                acknowledge(item, NoteAck.of(NoteOutcome.QUEUED_ON_PHONE, action.ref))
                RelayNotice.queuedAsk(run.outcome, run.conversationId)?.let(notifier::post)
            }
            is RelayInbox.Action.Drop -> when (action.reason) {
                // Said once: the item is deleted below, but a copy the Data Layer delivers again must
                // not repeat the notice, nor report a question that was in fact answered live.
                RelayInbox.DropReason.EXPIRED ->
                    if (handled.claim((queued?.message as? AskRequest)?.ref)) notifier.post(RelayNotice.questionExpired)
                // The live copy of a note was saved; its queued copy only needs releasing.
                RelayInbox.DropReason.DUPLICATE -> (queued?.message as? TextNote)?.let {
                    // The live or another queued copy may still be saving.
                    // Only durable custody permits releasing the watch's copy.
                    if (!handled.isCaptureKept(it.ref)) return action
                    acknowledge(item, NoteAck.of(NoteOutcome.REACHED_PHONE, it.ref))
                }
                RelayInbox.DropReason.NOTE_WITHOUT_CAPTURE_TIME, RelayInbox.DropReason.UNKNOWN_KIND -> Unit
            }
            null -> Unit
        }
        attempt { gateway.deleteItem(item.path, item.sourceNodeId) }
        return action
    }

    /** A taken question is never replayed; its original text remains recoverable. */
    private suspend fun retainQuestion(item: WearItem, question: AskRequest, queuedAt: Long) {
        val recoveryRef = "recovery:${question.ref}"
        if (!handled.isHandled(recoveryRef)) {
            val text = question.trimmedQuestion ?: return
            if (!handled.claim(recoveryRef, durable = false)) return
            val outcome = notes.save(text, NoteCaptureTime.at(queuedAt, ZoneOffset.UTC), question.ref,
                question.ownerKey, holdForRecovery = true)
            if (outcome != NoteOutcome.SAVED && outcome != NoteOutcome.QUEUED_ON_PHONE && outcome != NoteOutcome.REACHED_PHONE) {
                handled.release(recoveryRef)
                return
            }
            handled.settle(question.ref)
            handled.settle(recoveryRef)
        }
        acknowledge(item, NoteAck.of(NoteOutcome.QUEUED_ON_PHONE, question.ref))
        attempt { gateway.deleteItem(item.path, item.sourceNodeId) }
    }

    /**
     * Tells the watch its outbox may release the note. A watch out of reach
     * misses it, hands the note over again when it next can, and is told then
     * that it already arrived.
     */
    private suspend fun acknowledge(item: WearItem, ack: NoteAck) {
        val node = item.sourceNodeId ?: return
        attempt { gateway.sendMessage(node, WearDataLayer.NOTE_ACK_PATH, ack) }
    }
}

/** These outcomes follow an accepted gateway turn, so its original question is durable. */
private fun acceptedTurn(outcome: AskOutcome): Boolean = outcome is AskOutcome.Answered ||
    outcome == AskOutcome.EmptyAnswer || outcome == AskOutcome.StillWorking
