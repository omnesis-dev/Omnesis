// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * With the app open, a waiting watch request or instruction change opens on its own exactly like a
 * held answer: once per foreground, one at a time, never over another decision, in order.
 */
class PendingDecisionOfferTest {
    @Test fun aColdWatchTapWaitsForStatusAndStillRespectsTheLabGate() = kotlinx.coroutines.test.runTest {
        var enabled = false
        assertTrue(awaitWatchLaunch({ enabled }) { enabled = true })
        assertTrue(awaitWatchLaunch({ enabled }) { error("An enabled watch should open immediately") })
        assertFalse(awaitWatchLaunch({ false }) {})
        assertFalse(awaitWatchLaunch({ false }) { kotlinx.coroutines.awaitCancellation() })
    }

    @Test fun aSecondFiringOrAnInstructionOfferReplacesTheSameWatchPage() {
        fun route(from: String?, to: String?, offer: Boolean = false) =
            decisionNavigation(WATCH_DETAIL_ROUTE, "w", WATCH_DETAIL_ROUTE, "w", from, to, targetOffersChange = offer)
        assertEquals(DecisionNavigation.STAY, route("w:1", "w:1"))
        assertEquals(DecisionNavigation.REPLACE, route("w:1", "w:2"))
        assertEquals(DecisionNavigation.REPLACE, route(null, "w:2"))
        assertEquals(DecisionNavigation.REPLACE, route(null, null, offer = true))
        assertEquals(DecisionNavigation.REPLACE, route(null, null))
    }

    @Test fun answersComeFirstThenWatchRequestsOldestFirstThenInstructionChanges() {
        val queue = pendingDecisionQueue(
            answers = listOf("answer-1"),
            watchRequests = listOf(watchRequest("wr-new", createdAt = 300), watchRequest("wr-old", createdAt = 100)),
            instructionChanges = listOf("w-1"),
        )

        assertEquals(
            listOf(
                PendingDecisionOffer.Answer("answer-1"),
                PendingDecisionOffer.WatchRequest("wr-old"),
                PendingDecisionOffer.WatchRequest("wr-new"),
                PendingDecisionOffer.InstructionChange("w-1"),
            ),
            queue,
        )
    }

    @Test fun aDecidedWatchRequestIsNeverOffered() {
        assertTrue(pendingDecisionQueue(emptyList(), listOf(watchRequest("wr-1", status = "approved"))).isEmpty())
    }

    /** Several watch requests open one after another as each screen is left. */
    @Test fun severalWatchRequestsAreOfferedOneAtATimeInOrder() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()
        val queue = pendingDecisionQueue(
            emptyList(),
            listOf(watchRequest("wr-1", createdAt = 1), watchRequest("wr-2", createdAt = 2)),
        )

        val first = checkNotNull(presentation.nextOffer(queue))
        assertEquals(PendingDecisionOffer.WatchRequest("wr-1"), first)
        assertTrue(presentation.present(first.key, explicitLaunchPending = false))
        val second = checkNotNull(presentation.nextOffer(queue))
        assertEquals(PendingDecisionOffer.WatchRequest("wr-2"), second)
        assertTrue(presentation.present(second.key, explicitLaunchPending = false))
        assertNull(presentation.nextOffer(queue))
    }

    @Test fun aWatchRequestIsOfferedAgainOnTheNextForegroundButNotTwiceInOne() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()
        val offer = PendingDecisionOffer.WatchRequest("wr-1")
        assertTrue(presentation.present(offer.key, explicitLaunchPending = false))
        assertFalse(presentation.present(offer.key, explicitLaunchPending = false))
        presentation.beginForeground()
        assertTrue(presentation.present(offer.key, explicitLaunchPending = false))
    }

    /** A tapped notification names its own destination; the offer gives way. */
    @Test fun anExplicitLaunchWinsOverAWatchOffer() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()
        assertFalse(presentation.present(PendingDecisionOffer.WatchRequest("wr-1").key, explicitLaunchPending = true))
    }

    @Test fun keysAreDistinctAcrossKinds() {
        val keys = listOf(
            PendingDecisionOffer.Answer("x").key,
            PendingDecisionOffer.WatchRequest("x").key,
            PendingDecisionOffer.InstructionChange("x").key,
            PendingDecisionOffer.compilingKey("x"),
        )
        assertEquals(keys.size, keys.toSet().size)
        assertEquals("x", PendingDecisionOffer.answerId(PendingDecisionOffer.Answer("x").key))
        assertNull(PendingDecisionOffer.answerId(PendingDecisionOffer.WatchRequest("x").key))
    }

    @Test fun decisionScreensAreRecognisedByRouteAndArgument() {
        val args = mapOf("approvalId" to "a-1", "subscriptionApprovalId" to "wr-1", "watchId" to "w-1")
        assertEquals("answer:a-1", decisionScreenKey(ANSWER_APPROVAL_ROUTE, args::get))
        assertEquals("watch-request:wr-1", decisionScreenKey(WATCH_REQUEST_ROUTE, args::get))
        assertEquals("compiling:w-1", decisionScreenKey(WATCH_COMPILING_ROUTE, args::get))
        // Reading a watch is not deciding one: a held answer may still open over it.
        assertNull(decisionScreenKey(WATCH_DETAIL_ROUTE, args::get))
        assertNull(decisionScreenKey("watches", args::get))
    }

    /**
     * A watch opened to offer a change to its instructions is that offer's decision screen: no
     * other offer opens over it, and leaving it moves the queue on.
     */
    @Test fun aWatchOpenedToOfferItsChangeIsADecisionScreen() {
        val offered = mapOf("watchId" to "w-1", WATCH_OFFER_ARGUMENT to "true")
        assertEquals(
            PendingDecisionOffer.InstructionChange("w-1").key,
            decisionScreenKey(WATCH_DETAIL_ROUTE, offered::get),
        )
        assertEquals("watches/w%201?offer=true", watchDetailPath("w 1", offer = true) { it.replace(" ", "%20") })
        assertEquals("watches/w-1?firingKey=w-1:3", watchDetailPath("w-1", "w-1:3") { it })
        assertEquals("watches/w-1", watchDetailPath("w-1") { it })
    }

    /**
     * A second watch request's notification, tapped while the first one's screen is in front,
     * opens the second: the screen reads its request once, so it is replaced, not reused.
     */
    @Test fun aSecondDecisionReplacesTheFirstRatherThanReusingItsScreen() {
        assertEquals(DecisionNavigation.REPLACE, decisionNavigation(WATCH_REQUEST_ROUTE, "wr-1", WATCH_REQUEST_ROUTE, "wr-2"))
        assertEquals(DecisionNavigation.STAY, decisionNavigation(WATCH_REQUEST_ROUTE, "wr-1", WATCH_REQUEST_ROUTE, "wr-1"))
        assertEquals(DecisionNavigation.PUSH, decisionNavigation("watches", null, WATCH_REQUEST_ROUTE, "wr-1"))
        assertEquals(DecisionNavigation.PUSH, decisionNavigation(null, null, WATCH_REQUEST_ROUTE, "wr-1"))
    }

    private fun watchRequest(id: String, createdAt: Long = 0, status: String = "pending") =
        PrivacySubscriptionApprovalSummary(id = id, subscriptionId = "sub-$id", status = status, createdAt = createdAt)
}
