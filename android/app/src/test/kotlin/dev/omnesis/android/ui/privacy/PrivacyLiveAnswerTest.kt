// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.transport.client.PrivacyLiveAnswerEvent
import dev.omnesis.android.transport.dto.PrivacyAnswerAgentTrace
import dev.omnesis.android.transport.dto.PrivacyExchangePresentation
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerBegin
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerDone
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerMessages
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerTranscript
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * How the exchange screen follows a running answer's live transcript, and what
 * it shows of it. All fixture data is invented.
 */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class PrivacyLiveAnswerTest {
    private fun toolUse(id: String, tool: String = "search_many") = buildJsonObject {
        put("kind", JsonPrimitive("tool_use"))
        put("toolCallId", JsonPrimitive(id))
        put("tool", JsonPrimitive(tool))
        put(
            "args",
            buildJsonObject {
                put(
                    "queries",
                    buildJsonArray {
                        add(buildJsonObject { put("query", JsonPrimitive("marathon training plan")) })
                        add(buildJsonObject { put("query", JsonPrimitive("spring race calendar")) })
                    },
                )
            },
        )
    }

    private fun toolResult(id: String) = buildJsonObject {
        put("kind", JsonPrimitive("tool_result"))
        put("toolCallId", JsonPrimitive(id))
        put(
            "result",
            buildJsonObject {
                put("kind", JsonPrimitive("search.batch"))
                put(
                    "items",
                    buildJsonArray {
                        listOf("marathon training plan", "spring race calendar").forEach { query ->
                            add(
                                buildJsonObject {
                                    put("kind", JsonPrimitive("search.results"))
                                    put("query", JsonPrimitive(query))
                                    put("results", buildJsonArray { })
                                },
                            )
                        }
                    },
                )
            },
        )
    }

    private fun message(role: String, vararg parts: JsonElement) = buildJsonObject {
        put("role", JsonPrimitive(role))
        put("parts", buildJsonArray { parts.forEach { add(it) } })
    }

    private val snapshot = PrivacyLiveAnswerEvent.Snapshot(
        PrivacyLiveAnswerTranscript(taskId = "task_example", startedAt = 1_796_700_000_000),
    )
    private val begin = PrivacyLiveAnswerEvent.Begin(PrivacyLiveAnswerBegin("example-provider", "example-model"))
    private val firstCall = PrivacyLiveAnswerEvent.Messages(
        PrivacyLiveAnswerMessages(from = 0, messages = listOf(message("assistant", toolUse("call_1")))),
    )
    private val done = PrivacyLiveAnswerEvent.Done(PrivacyLiveAnswerDone(1_796_700_009_000))

    /** One scripted feed per time the follower opens one; a feed past the script fails the test. */
    private class Feeds(vararg scripted: Flow<PrivacyLiveAnswerEvent>) {
        private val remaining = scripted.toMutableList()
        var opened = 0
        val open: () -> Flow<PrivacyLiveAnswerEvent> = {
            opened += 1
            remaining.removeAt(0)
        }
    }

    private fun feed(vararg events: PrivacyLiveAnswerEvent, failure: Throwable? = null) = flow {
        events.forEach { emit(it) }
        failure?.let { throw it }
    }

    @Test
    fun theTranscriptGrowsWithTheFeedAndIsDroppedOnceTheExchangeWasReRead() = runTest {
        val feeds = Feeds(feed(snapshot, begin, firstCall, done), feed(PrivacyLiveAnswerEvent.Unavailable))
        val log = mutableListOf<String>()
        var pauses = 0

        followPrivacyLiveAnswer(
            events = feeds.open,
            show = { log += it?.let { shown -> "${shown.state}:${shown.model}:${shown.messages.size}" } ?: "none" },
            onDone = { log += "re-read" },
            pause = { pauses += 1 },
        )

        assertEquals(
            listOf(
                "running:null:0",
                "running:example-model:0",
                "running:example-model:1",
                // The finished transcript stays up while the exchange is re-read, so the
                // stored one replaces it without a gap.
                "done:example-model:1",
                "re-read",
                "none",
                // The exchange may start another turn: the feed is asked once more.
                "none",
            ),
            log,
        )
        assertEquals(2, feeds.opened)
        assertEquals(1, pauses)
    }

    @Test
    fun aGatewayWithNoFeedToOfferIsAskedOnce() = runTest {
        val feeds = Feeds(feed(PrivacyLiveAnswerEvent.Unavailable))
        val shown = mutableListOf<PrivacyLiveAnswerTranscript?>()
        var reReads = 0
        var pauses = 0

        followPrivacyLiveAnswer(feeds.open, { shown += it }, { reReads += 1 }, { pauses += 1 })

        assertEquals(listOf<PrivacyLiveAnswerTranscript?>(null), shown)
        assertEquals(1, feeds.opened)
        assertEquals(0, reReads)
        assertEquals(0, pauses)
    }

    @Test
    fun aFeedThatFailsIsOpenedOnceMoreAndThenLeftAlone() = runTest {
        val feeds = Feeds(
            feed(snapshot, begin, firstCall, failure = java.io.IOException("stream reset")),
            feed(failure = java.io.IOException("connection refused")),
        )
        val shown = mutableListOf<PrivacyLiveAnswerTranscript?>()
        var reReads = 0
        var pauses = 0

        followPrivacyLiveAnswer(feeds.open, { shown += it }, { reReads += 1 }, { pauses += 1 })

        assertEquals(2, feeds.opened)
        assertEquals(1, pauses)
        assertEquals(0, reReads)
        // What was followed so far stays on screen; the periodic re-read replaces it.
        assertEquals(1, shown.last()?.messages?.size)
    }

    @Test
    fun aFeedThatEndsEarlyIsResumedFromANewSnapshot() = runTest {
        val resumed = PrivacyLiveAnswerEvent.Snapshot(
            PrivacyLiveAnswerTranscript(
                taskId = "task_example",
                model = "example-model",
                messages = listOf(message("assistant", toolUse("call_1")), message("user", toolResult("call_1"))),
            ),
        )
        val feeds = Feeds(feed(snapshot, firstCall), feed(resumed, done), feed(PrivacyLiveAnswerEvent.Unavailable))
        val sizes = mutableListOf<Int?>()
        var reReads = 0

        followPrivacyLiveAnswer(feeds.open, { sizes += it?.messages?.size }, { reReads += 1 }, { })

        assertEquals(listOf(0, 1, 2, 2, null, null), sizes)
        assertEquals(3, feeds.opened)
        assertEquals(1, reReads)
    }

    @Test
    fun aSecondEarlyEndStopsTheFollowing() = runTest {
        val feeds = Feeds(feed(snapshot), feed(snapshot))
        var pauses = 0

        followPrivacyLiveAnswer(feeds.open, { }, { }, { pauses += 1 })

        assertEquals(2, feeds.opened)
        assertEquals(1, pauses)
    }

    @Test
    fun nothingAfterDoneChangesTheTranscript() = runTest {
        val feeds = Feeds(feed(snapshot, firstCall, done, firstCall, snapshot), feed(PrivacyLiveAnswerEvent.Unavailable))
        val states = mutableListOf<String?>()

        followPrivacyLiveAnswer(feeds.open, { states += it?.state }, { }, { })

        assertEquals(listOf("running", "running", "done", null, null), states)
    }

    @Test
    fun leavingTheScreenEndsTheFollowingWithoutARetry() = runTest {
        val feeds = Feeds(flow { emit(snapshot); awaitCancellation() })
        val shown = mutableListOf<PrivacyLiveAnswerTranscript?>()
        var pauses = 0

        val following = launch { followPrivacyLiveAnswer(feeds.open, { shown += it }, { }, { pauses += 1 }) }
        runCurrent()
        following.cancel()
        runCurrent()

        assertTrue(following.isCancelled)
        assertEquals(1, shown.size)
        assertEquals(1, feeds.opened)
        assertEquals(0, pauses)
    }

    /* ── What the screen follows and shows ── */

    private val running = PrivacyExchangePresentation(
        taskId = "task_example",
        question = "When is the invented review?",
        status = "running",
        outcome = "checking",
    )

    private fun live(
        model: String? = "example-model",
        messages: List<JsonElement> = emptyList(),
        omittedParts: Int = 0,
    ) = PrivacyLiveAnswerTranscript(
        taskId = "task_example",
        startedAt = 1_796_700_000_000,
        provider = model?.let { "example-provider" },
        model = model,
        messages = messages,
        omittedParts = omittedParts,
    )

    @Test
    fun onlyTheRouteExchangeIsFollowedAndOnlyWhileItRuns() {
        val other = running.copy(taskId = "task_other")

        assertEquals("task_example", privacyLiveAnswerTaskId("task_example", listOf(other, running)))
        assertNull(privacyLiveAnswerTaskId("task_example", listOf(running.copy(status = "pending"))))
        assertNull(privacyLiveAnswerTaskId("task_example", listOf(other)))
        // The conversation-wide route names no task and shows no agent transcripts.
        assertNull(privacyLiveAnswerTaskId(null, listOf(running)))
    }

    @Test
    fun aLiveAttemptNeedsItsModelOrAMessage() {
        assertNull(privacyLiveAttempt(running, null))
        assertNull(privacyLiveAttempt(running, live(model = null)))
        assertNull(privacyLiveAttempt(running, live(model = " ")))

        val named = checkNotNull(privacyLiveAttempt(running, live()))
        assertEquals(1, named.attempt)
        assertEquals("Attempt 1 · example-provider / example-model", liveAgentTraceAttemptHeader(named))
        assertTrue(agentTraceToolCalls(named).isEmpty())

        val unnamed = checkNotNull(
            privacyLiveAttempt(running, live(model = null, messages = listOf(message("assistant", toolUse("call_1"))))),
        )
        assertEquals("Attempt 1", liveAgentTraceAttemptHeader(unnamed))
        assertEquals(listOf("search_many"), agentTraceToolCalls(unnamed).map { it.tool })
    }

    @Test
    fun aLiveAttemptBelongsToItsOwnRunningExchange() {
        assertNull(privacyLiveAttempt(running.copy(taskId = "task_other"), live()))
        assertNull(privacyLiveAttempt(running.copy(status = "pending", outcome = "needs_review"), live()))
        assertNull(privacyLiveAttempt(running.copy(status = "done", outcome = "shared"), live()))
    }

    @Test
    fun theLiveAttemptIsNumberedAfterEveryStoredOne() {
        fun stored(attempt: Int) = PrivacyAnswerAgentTrace(
            attempt = attempt,
            provider = "example-provider",
            model = "example-model",
            sessionId = "session_example_$attempt",
        )

        assertEquals(2, privacyLiveAttempt(running.copy(agentTraces = listOf(stored(1))), live())?.attempt)
        // Stored ordinals count attempts this bounded view left out.
        assertEquals(5, privacyLiveAttempt(running.copy(agentTraces = listOf(stored(4), stored(3))), live())?.attempt)
        assertEquals(
            4,
            privacyLiveAttempt(
                running.copy(agentTraces = listOf(stored(1)), agentTraceOmittedAttempts = 2),
                live(),
            )?.attempt,
        )
    }

    @Test
    fun aLiveTranscriptSaysWhatItLeftOut() {
        assertNull(liveAgentTraceOmittedNote(checkNotNull(privacyLiveAttempt(running, live()))))
        assertEquals(
            "1 observable transcript part is not shown here.",
            liveAgentTraceOmittedNote(checkNotNull(privacyLiveAttempt(running, live(omittedParts = 1)))),
        )
        assertEquals(
            "3 observable transcript parts are not shown here.",
            liveAgentTraceOmittedNote(checkNotNull(privacyLiveAttempt(running, live(omittedParts = 3)))),
        )
    }

    @Test
    fun aCallThatHasNotReturnedReadsAsRunningNotAsEmpty() {
        val pending = checkNotNull(
            privacyLiveAttempt(running, live(messages = listOf(message("assistant", toolUse("call_1"))))),
        )
        val returned = checkNotNull(
            privacyLiveAttempt(
                running,
                live(messages = listOf(message("assistant", toolUse("call_1")), message("user", toolResult("call_1")))),
            ),
        )

        // The queries read before anything is found, one card each, as their results will.
        val waiting = agentTraceCards(agentTraceToolCalls(pending).single(), pendingNote = "Running…")
        assertEquals(listOf("marathon training plan", "spring race calendar"), waiting.map { it.content.arg })
        assertEquals(listOf("search_documents", "search_documents"), waiting.map { it.tool })
        assertTrue(waiting.all { it.content.note == "Running…" && !it.content.showsEmpty })

        // Once the result is in, the cards read exactly as stored ones do.
        val call = agentTraceToolCalls(returned).single()
        assertEquals(agentTraceCards(call), agentTraceCards(call, pendingNote = "Running…"))
        assertEquals(waiting.map { it.content.arg }, agentTraceCards(call).map { it.content.arg })
        assertTrue(agentTraceCards(call).all { it.content.note == null && it.content.showsEmpty })

        // A stored transcript whose call never returned still says so.
        val stored = agentTraceCards(agentTraceToolCalls(pending).single()).single().content
        assertTrue(stored.showsEmpty)
        assertNull(stored.note)
    }

    @Test
    fun anyOtherCallThatHasNotReturnedKeepsItsCardAndReadsAsRunning() {
        val pending = checkNotNull(
            privacyLiveAttempt(
                running,
                live(messages = listOf(message("assistant", toolUse("call_1", tool = "list_loops")))),
            ),
        )

        val card = agentTraceCards(agentTraceToolCalls(pending).single(), pendingNote = "Running…").single()

        assertEquals("list_loops", card.tool)
        assertEquals("Running…", card.content.note)
        assertEquals(false, card.content.showsEmpty)
    }
}
