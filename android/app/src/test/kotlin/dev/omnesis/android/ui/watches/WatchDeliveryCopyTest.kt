// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.PrivacySubscriptionFiring
import dev.omnesis.android.transport.dto.SubscriptionFiringDetail
import dev.omnesis.android.transport.dto.WatchAgentActivity
import dev.omnesis.android.transport.dto.WatchDeliveryReceipt
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchFiringDocumentDto
import dev.omnesis.android.transport.dto.WatchFiringDto
import dev.omnesis.android.transport.dto.WatchFiringEstimate
import dev.omnesis.android.transport.dto.WatchFiringItem
import dev.omnesis.android.transport.dto.WatchHook
import dev.omnesis.android.transport.dto.WatchHookDestination
import dev.omnesis.android.transport.dto.WatchHookTest
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchPageDelivery
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.dto.WatchRestampReport
import dev.omnesis.android.transport.dto.WatchRoute
import dev.omnesis.android.transport.dto.WatchRouteTest
import dev.omnesis.android.transport.http.GatewayStepUpException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What the watch's pages say about a route, a firing, a hook and a failure. Invented data. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en")
class WatchDeliveryCopyTest {
    private val resources = ApplicationProvider.getApplicationContext<Context>().resources

    private fun page(json: String) = OmnesisJson.decodeFromString(WatchPage.serializer(), json)

    @Test fun `a waiting firing is told apart from one in flight by its route`() {
        fun label(route: WatchRoute?) =
            resources.watchFiringOutcome(WatchDeliveryReceipt("sending"), route, null, "Assistant").label
        assertEquals("Waiting for Assistant…", label(WatchRoute("stream")))
        assertEquals("Waiting for Assistant to check", label(WatchRoute("poll")))
        assertEquals("Sending to Assistant…", label(WatchRoute("webhook")))
        assertEquals(
            "Unknown",
            resources.watchFiringOutcome(WatchDeliveryReceipt("from-the-future"), null, null, null).label,
        )
    }

    @Test fun `a route a newer gateway names reads as nothing received`() {
        assertEquals("No delivery route", resources.watchRouteSummary(WatchRoute("teleport"), null).label)
        assertEquals("Delivery suspended", resources.watchRouteSummary(WatchRoute("webhook", suspended = true), null).label)
    }

    @Test fun `tests say what came back`() {
        val refused = WatchRouteTest(
            WatchRoute("webhook"),
            listOf(WatchRouteTest.Result("a.example.com", delivered = false, failure = "timeout")),
        )
        assertEquals("a.example.com did not accept it: timeout", resources.watchRouteTestLine(refused).label)
        assertEquals(WatchCopyTone.BAD, resources.watchRouteTestLine(WatchRouteTest(null, emptyList())).tone)
        val hook = WatchHook(id = "h", format = "signed", host = "hooks.example.com")
        assertEquals(
            "Test not accepted by the webhook at hooks.example.com: it answered HTTP 500.",
            resources.watchHookTestLine(WatchHookTest(status = 500), hook).label,
        )
    }

    @Test fun `an estimate says how sure it is`() {
        assertNull(resources.watchFiringEstimateText(null))
        assertEquals(
            "About 2.3 a day, judging by recent history. Some older documents could not be read, so this is a rough guess. " +
                "Based on less than a day of history.",
            resources.watchFiringEstimateText(WatchFiringEstimate(2.3, "firings", incomplete = true, shortWindow = true)),
        )
    }

    @Test fun `only a watch held on purpose is resumed by hand`() {
        listOf(
            """{"id":"w","status":"paused","stoppedCause":"drifted"}""",
            """{"id":"w","status":"paused","note":"no longer validates: x"}""",
            """{"id":"w","status":"active","disclosure":{"authoredBy":"integration","subscriptionId":"s","status":"pending_approval"}}""",
            """{"id":"w","status":"retired"}""",
        ).forEach { assertFalse(it, watchOwnerPausable(page(it))) }
        val held = page("""{"id":"w","status":"paused","pausedBy":"owner"}""")
        assertTrue(watchOwnerPausable(held))
        assertEquals("Paused by you", resources.watchPausedByLabel(held))
        assertFalse(watchDrifted("active", "drifted", null))
        assertTrue(watchDrifted("paused", null, "the ontology it reads has changed: x"))
    }

    @Test fun `the history keeps decisions about this watch, in order, and one line for its creation`() {
        val page = page(
            """{"id":"w","status":"active","disclosure":{"authoredBy":"integration","integrationName":"Assistant","subscriptionId":"s",
               "status":"active","approval":{"status":"approved","resolvedBy":"owner","createdAt":10,"resolvedAt":20}}}""",
        )
        val activity = listOf(
            WatchAgentActivity(id = "3", at = 30, kind = "decision", watchId = "w", decision = "approved"),
            WatchAgentActivity(id = "1", at = 10, kind = "call", method = "create_watch", outcome = "ok", watchId = "w"),
            WatchAgentActivity(id = "4", at = 5, kind = "decision", watchId = "another", decision = "approved"),
            WatchAgentActivity(id = "5", at = 40, kind = "delivery", watchId = "w"),
        )
        val entries = resources.watchDecisionEntries(page, activity)
        assertEquals(listOf("asked", "resolved", "decision:3"), entries.map { it.id })
        assertEquals("Assistant asked for this watch", entries.first().sentence)
        assertEquals("You added this watch", resources.watchDecisionEntries(WatchPage(id = "w"), emptyList()).single().sentence)
    }

    @Test fun `a firing names what it matched and opens each thing once`() {
        val documents = listOf(WatchFiringDocumentDto("d", "Studio"), WatchFiringDocumentDto("e", "Invoice"))
        val items = listOf(WatchFiringItem("m", "d"), WatchFiringItem("m", "d"))
        assertEquals("It matched one item in “Studio”.", resources.watchFiringSentence(documents, items.take(1)))
        assertNull(resources.watchFiringSentence(emptyList(), emptyList()))
        val caught = WatchFiringDto(seq = 4, firedAt = "2030-01-02T10:00:00.000Z", documents = documents, items = items)
        val facts = WatchFiringFacts(WatchFiringRow(caught, null), null, null)
        assertEquals(1, facts.shownItems.size)
        assertEquals(listOf("e"), facts.shownDocuments.map { it.id })
    }

    @Test fun `the firing's own delivery outranks the watch's list and the wake outbox`() {
        val row = WatchFiringRow(null, PrivacySubscriptionFiring(id = "f", subscriptionId = "s"))
        val page = WatchPage(
            id = "w",
            delivery = WatchPageDelivery(WatchRoute("poll"), firings = listOf(WatchDeliveryReceipt("handled", firingId = "f"))),
        )
        val outbox = SubscriptionFiringDetail.Outbox(status = "delivered")
        assertEquals("handled", WatchFiringFacts(row, page, SubscriptionFiringDetail("f", outbox = outbox)).receipt?.state)
        val connection = SubscriptionFiringDetail.Connection(WatchDeliveryReceipt("gave_up"), route = "stream", streamOpen = true)
        val facts = WatchFiringFacts(row, page, SubscriptionFiringDetail("f", connection = connection, outbox = outbox))
        assertEquals("gave_up", facts.receipt?.state)
        assertEquals(WatchRoute("stream", open = true), facts.route)
        assertEquals("delivered", WatchFiringFacts(row, null, SubscriptionFiringDetail("f", outbox = outbox)).receipt?.state)
    }

    @Test fun `the gateway's own sentence wins, and a missing route says what to do`() {
        fun text(error: Throwable) = resources.watchFailureText(error, "fallback")
        assertEquals("Stopped for another reason.", text(GatewayException.ServerError(409, "Stopped for another reason.")))
        assertEquals("fallback", text(GatewayException.ServerError(502, "<html></html>")))
        assertTrue("may need an update" in text(GatewayException.NotFound()))
        assertTrue("Update the gateway" in text(GatewayException.Forbidden()))
        assertEquals("fallback", text(IllegalStateException("private detail")))
        assertTrue("passkey" in text(GatewayStepUpException(GatewayStepUpException.Reason.NOT_CONFIRMED)))
    }

    @Test fun `the hook form sends nothing until it is filled in`() {
        fun destination(choice: WatchDestinationChoice, url: String, token: String = "") =
            watchHookDestination(choice, url, token, "grant")
        assertNull(destination(WatchDestinationChoice.SIGNED, "  "))
        assertNull(destination(WatchDestinationChoice.CLAUDE_TASK, "https://a.example.com"))
        assertNull(destination(WatchDestinationChoice.APP, "https://a.example.com"))
        assertEquals(WatchHookDestination.Signed("https://a.example.com"), destination(WatchDestinationChoice.SIGNED, " https://a.example.com "))
        assertEquals(
            WatchHookDestination.ClaudeTask("https://a.example.com", "t", "grant"),
            destination(WatchDestinationChoice.CLAUDE_TASK, "https://a.example.com", " t "),
        )
    }

    @Test fun `past watches and dismissed requests leave the list`() {
        fun watch(id: String, status: String, disclosure: String? = null, cause: String? = null) = WatchRecordDto(
            id = id, name = id, status = status, stoppedCause = cause,
            disclosure = disclosure?.let { WatchDisclosureDto(authoredBy = "integration", subscriptionId = id, status = it) },
        )
        val sections = watchListSections(
            watches = listOf(
                watch("done", "retired"),
                watch("revoked", "active", disclosure = "revoked"),
                watch("stopped", "paused", cause = "drifted"),
                watch("live", "active", disclosure = "active"),
            ),
            pendingApprovals = emptyList(),
            requests = emptyList(),
        )
        assertEquals(listOf("live", "stopped"), sections.watches.map { it.id })
        assertEquals(setOf("done", "revoked"), sections.past.map { it.id }.toSet())
        assertEquals(1, sections.driftedCount)
        assertEquals(
            "Re-stamped 2, resumed 1. 1 refused and left paused.",
            resources.watchRestampSummary(WatchRestampReport(2, 1, 1)),
        )
    }

    @Test fun `dismissed requests are kept on this phone, and only the latest hundred`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val store = DismissedWatchRequests(context)
        repeat(101) { store.add("r$it") }
        val kept = DismissedWatchRequests(context).ids()
        assertEquals(100, kept.size)
        assertFalse("r0" in kept)
        assertTrue("r100" in kept)
    }
}
