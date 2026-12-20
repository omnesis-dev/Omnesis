// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.transport.client.PrivacyLiveAnswerEvent
import dev.omnesis.android.transport.client.reducePrivacyLiveAnswer
import dev.omnesis.android.transport.dto.PrivacyAnswerAgentTrace
import dev.omnesis.android.transport.dto.PrivacyExchangePresentation
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerTranscript
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow

/*
 * A running answer's agent transcript, followed while its turn runs.
 *
 * The exchange carries a turn's transcript only once the turn has ended. Until
 * then the gateway serves what the turn has done so far as a live feed, and
 * this keeps the screen's copy in step with it. The feed is an addition to the
 * screen's periodic re-read of the exchange, never a replacement: a gateway
 * that has no feed to offer, or a feed that drops, leaves that re-read as the
 * only source, exactly as on a gateway without live transcripts.
 */

private const val LIVE_ANSWER_PAUSE_MS = 3_000L

private enum class LiveAnswerFeedEnd { DONE, UNAVAILABLE, DROPPED }

/**
 * Follow one task's live transcript until the gateway has none left to offer.
 *
 * [show] receives the transcript after every event, and null once nothing is
 * held. When a turn ends, [onDone] re-reads the exchange, which by then carries
 * the stored transcript, and the live one is dropped; the feed is then opened
 * again after [pause], because an exchange that is still running may start
 * another turn. A feed that fails or ends early is opened once more after
 * [pause]; a second failure stops the following for good and leaves the last
 * transcript on screen.
 */
internal suspend fun followPrivacyLiveAnswer(
    events: () -> Flow<PrivacyLiveAnswerEvent>,
    show: (PrivacyLiveAnswerTranscript?) -> Unit,
    onDone: suspend () -> Unit,
    pause: suspend () -> Unit = { delay(LIVE_ANSWER_PAUSE_MS) },
) {
    var retried = false
    while (true) {
        when (collectPrivacyLiveAnswer(events, show)) {
            LiveAnswerFeedEnd.UNAVAILABLE -> return
            LiveAnswerFeedEnd.DONE -> {
                onDone()
                show(null)
            }
            LiveAnswerFeedEnd.DROPPED -> {
                if (retried) return
                retried = true
            }
        }
        pause()
    }
}

private suspend fun collectPrivacyLiveAnswer(
    events: () -> Flow<PrivacyLiveAnswerEvent>,
    show: (PrivacyLiveAnswerTranscript?) -> Unit,
): LiveAnswerFeedEnd {
    var transcript: PrivacyLiveAnswerTranscript? = null
    var end = LiveAnswerFeedEnd.DROPPED
    try {
        events().collect { event ->
            if (end != LiveAnswerFeedEnd.DROPPED) return@collect
            transcript = reducePrivacyLiveAnswer(transcript, event)
            when (event) {
                is PrivacyLiveAnswerEvent.Done -> end = LiveAnswerFeedEnd.DONE
                PrivacyLiveAnswerEvent.Unavailable -> end = LiveAnswerFeedEnd.UNAVAILABLE
                else -> Unit
            }
            show(transcript)
        }
    } catch (cancellation: CancellationException) {
        throw cancellation
    } catch (_: Throwable) {
        // The re-read of the exchange carries on; a dropped feed is not the owner's problem.
    }
    return end
}

/**
 * The task whose live transcript a detail screen follows: the exchange its
 * route names ([routeTaskId]), while that exchange's answer is being drafted.
 */
internal fun privacyLiveAnswerTaskId(routeTaskId: String?, exchanges: List<PrivacyExchangePresentation>): String? =
    routeTaskId?.takeIf { id -> exchanges.any { it.taskId == id && privacyExchangeNeedsPolling(it) } }

/**
 * The attempt a live transcript stands for under [exchange], shaped like a
 * stored attempt so the transcript view renders both the same way; null when
 * there is nothing to show yet.
 *
 * Nothing is shown before the turn has reached its model or produced a
 * message, and nothing for an exchange that is no longer running: its stored
 * transcript is the record from then on. The live attempt follows every stored
 * one, so it is numbered after them.
 */
internal fun privacyLiveAttempt(
    exchange: PrivacyExchangePresentation,
    live: PrivacyLiveAnswerTranscript?,
): PrivacyAnswerAgentTrace? {
    if (live == null || live.taskId != exchange.taskId || !privacyExchangeNeedsPolling(exchange)) return null
    val model = live.model?.takeIf { it.isNotBlank() }
    if (model == null && live.messages.isEmpty()) return null
    val stored = exchange.agentTraces
    val storedAttempts = maxOf(
        stored.maxOfOrNull { it.attempt } ?: 0,
        stored.size + exchange.agentTraceOmittedAttempts.coerceAtLeast(0),
    )
    return PrivacyAnswerAgentTrace(
        attempt = storedAttempts + 1,
        provider = live.provider.orEmpty(),
        model = model.orEmpty(),
        sessionId = "live:${live.taskId}",
        messages = live.messages,
        createdAt = live.startedAt,
        truncated = live.omittedParts > 0,
        omittedParts = live.omittedParts.takeIf { it > 0 },
    )
}

/** Header line for the running attempt: "Attempt N · provider / model", as far as the model is known. */
internal fun liveAgentTraceAttemptHeader(live: PrivacyAnswerAgentTrace): String {
    val model = listOf(live.provider, live.model).filter { it.isNotBlank() }.joinToString(" / ")
    return if (model.isEmpty()) "Attempt ${live.attempt}" else "Attempt ${live.attempt} · $model"
}

/** What a live transcript left out to stay within its bounds, or null when it is complete so far. */
internal fun liveAgentTraceOmittedNote(live: PrivacyAnswerAgentTrace): String? {
    val omitted = live.omittedParts?.takeIf { it > 0 } ?: return null
    return "$omitted observable transcript ${if (omitted == 1) "part is" else "parts are"} not shown here."
}
