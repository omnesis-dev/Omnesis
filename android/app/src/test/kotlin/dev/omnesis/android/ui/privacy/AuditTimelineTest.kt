// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.transport.dto.DirectAuditSession
import dev.omnesis.android.transport.dto.PrivacyExchangePresentation
import dev.omnesis.android.transport.dto.PrivacyExchangeWatchFiring
import dev.omnesis.android.transport.dto.PrivacyExternalAgentIdentity
import dev.omnesis.android.transport.dto.PrivacyInterpretedCondition
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.PrivacySubscriptionResolver
import dev.omnesis.android.transport.dto.WatchActivityCallSubject
import dev.omnesis.android.transport.dto.WatchActivityConnection
import dev.omnesis.android.transport.dto.WatchActivityWatch
import dev.omnesis.android.transport.dto.WatchAgentActivity
import dev.omnesis.android.ui.common.CursorPagingState
import java.time.LocalDate
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The unified Audit timeline's logic: a port of the portal's `timeline.test.ts` and friends. */
class AuditTimelineTest {
    private val maya = PrivacyExternalAgentIdentity(displayName = "Maya Reeves", source = "oauth", clientName = "Claude Code")
    private val jamie = PrivacyExternalAgentIdentity(displayName = "Jamie Lopez", source = "token")

    private fun answer(id: String, at: Long, outcome: String = "shared", agent: PrivacyExternalAgentIdentity = maya) =
        AuditTimelineEntry.Answer(
            PrivacyExchangePresentation(taskId = id, question = "Q $id", outcome = outcome, createdAt = at, externalAgent = agent),
        )

    private fun direct(id: String, at: Long) = AuditTimelineEntry.Direct(DirectAuditSession(id = id, createdAt = at))

    private fun activity(id: String, at: Long, kind: String = "call", block: WatchAgentActivity.() -> WatchAgentActivity = { this }) =
        AuditTimelineEntry.Activity(
            WatchAgentActivity(id = id, at = at, kind = kind, connection = WatchActivityConnection(externalAgent = jamie)).block(),
        )

    @Test
    fun a_watch_audit_includes_linked_answers_reviews_calls_and_activity_only() {
        val scope = AuditWatch("w", "sub")
        assertTrue(scope.includes(AuditTimelineEntry.Answer(answer("a", 20).exchange.copy(
            watchFiring = PrivacyExchangeWatchFiring("f", "sub"),
        ))))
        assertFalse(scope.includes(answer("other", 20)))
        assertFalse(scope.includes(direct("d", 20)))
        assertTrue(scope.includes(AuditTimelineEntry.Review(PrivacySubscriptionApprovalSummary(subscriptionId = "sub"))))
        assertFalse(scope.includes(AuditTimelineEntry.Review(PrivacySubscriptionApprovalSummary(subscriptionId = "other"))))
        assertTrue(scope.includes(activity("call", 10) { copy(subject = WatchActivityCallSubject(watchId = "w")) }))
        assertTrue(scope.includes(activity("event", 10) { copy(watch = WatchActivityWatch("w")) }))
        assertFalse(scope.includes(activity("unrelated", 10) { copy(watchId = "another", subscriptionId = "sub") }))
        assertFalse(AuditWatch("w", "").matches(null, ""))
    }

    /* ── The window ── */

    @Test
    fun complete_streams_merge_newest_first_with_ties_broken_by_id() {
        val window = auditTimelineWindow(
            listOf(
                AuditTimelineStream(AuditSource.ANSWER, listOf(answer("b", 300), answer("a", 100)), hasMore = false),
                AuditTimelineStream(AuditSource.DIRECT, listOf(direct("c", 300), direct("d", 200)), hasMore = false),
            ),
        )
        assertEquals(listOf("answer:b", "direct:c", "direct:d", "answer:a"), window.entries.map { it.id })
        assertEquals(Double.NEGATIVE_INFINITY, window.boundary, 0.0)
        assertTrue(window.next.isEmpty())
    }

    @Test
    fun a_partial_stream_withholds_older_rows_until_its_next_page_passes_them() {
        val window = auditTimelineWindow(
            listOf(
                AuditTimelineStream(AuditSource.ANSWER, listOf(answer("a1", 500), answer("a2", 400)), hasMore = true),
                AuditTimelineStream(AuditSource.WATCHES, listOf(activity("w1", 450), activity("w2", 100)), hasMore = true),
            ),
        )
        // The answers' oldest loaded row (400) is the line; the watch row at 100 waits.
        assertEquals(400.0, window.boundary, 0.0)
        assertEquals(listOf("answer:a1", "watch:call:w1"), window.entries.map { it.id })
        // Only the answers' next page can move the line; the watches already passed it.
        assertEquals(listOf(AuditSource.ANSWER), window.next)
    }

    @Test
    fun the_strict_boundary_never_claims_an_order_across_a_tie() {
        val window = auditTimelineWindow(
            listOf(
                AuditTimelineStream(AuditSource.ANSWER, listOf(answer("a", 200)), hasMore = true),
                AuditTimelineStream(AuditSource.REVIEWS, listOf(AuditTimelineEntry.Review(PrivacySubscriptionApprovalSummary(id = "r", createdAt = 200))), hasMore = true),
            ),
        )
        assertTrue(window.entries.isEmpty())
        assertEquals(listOf(AuditSource.ANSWER, AuditSource.REVIEWS), window.next)
    }

    @Test
    fun an_empty_partial_stream_holds_back_everything() {
        val window = auditTimelineWindow(
            listOf(
                AuditTimelineStream(AuditSource.ANSWER, listOf(answer("a", 200)), hasMore = false),
                AuditTimelineStream(AuditSource.WATCHES, emptyList(), hasMore = true),
            ),
        )
        assertTrue(window.entries.isEmpty())
        assertEquals(listOf(AuditSource.WATCHES), window.next)
    }

    @Test
    fun a_capped_direct_listing_is_partial_with_nothing_to_load() {
        val window = auditTimelineWindow(
            listOf(
                AuditTimelineStream(AuditSource.ANSWER, listOf(answer("a", 300), answer("b", 50)), hasMore = false),
                AuditTimelineStream(AuditSource.DIRECT, listOf(direct("d", 100)), hasMore = false, partial = true),
            ),
        )
        // Nothing older than Direct's oldest listed session can be placed, Direct's own included.
        assertEquals(listOf("answer:a"), window.entries.map { it.id })
        assertEquals(100.0, window.boundary, 0.0)
        assertTrue(window.next.isEmpty())
    }

    /* ── Kinds and filters ── */

    @Test
    fun kinds_follow_what_the_gateway_offers() {
        assertEquals(AuditKind.entries, auditKindOptions(directAvailable = true, watchesAvailable = true))
        assertEquals(listOf(AuditKind.ALL, AuditKind.ANSWERS), auditKindOptions(directAvailable = false, watchesAvailable = false))
        assertEquals(AuditKind.ALL, auditEffectiveKind(AuditKind.WATCHES, listOf(AuditKind.ALL, AuditKind.ANSWERS)))
        assertEquals(setOf(AuditSource.REVIEWS, AuditSource.WATCHES), auditKindSources(AuditKind.WATCHES))
    }

    @Test
    fun the_feed_drops_pinned_answers_pending_reviews_and_plumbing_and_filters_outcomes_only_for_answers() {
        val entries = listOf(
            answer("pinned", 900, outcome = "needs_review"),
            answer("shared", 800),
            answer("failed", 700, outcome = "failed", agent = jamie),
            AuditTimelineEntry.Review(PrivacySubscriptionApprovalSummary(id = "pending", status = "pending", integration = maya)),
            AuditTimelineEntry.Review(PrivacySubscriptionApprovalSummary(id = "done", status = "approved", integration = maya)),
            activity("ticket", 600) { copy(method = "get_watch_ticket", outcome = "ok") },
            activity("handled", 500, kind = "outcome") { copy(outcome = "handled") },
            activity("future", 400, kind = "future_kind"),
            activity("call", 300) { copy(method = "list_watches", outcome = "ok") },
        )
        val all = auditTimelineFeed(entries, AuditTimelineFilter(outcome = PrivacyFeedFilter.FAILED, pinnedTaskIds = setOf("pinned")))
        assertEquals(
            listOf("answer:shared", "answer:failed", "review:done", "watch:call:call"),
            all.map { it.id },
        )
        val answers = auditTimelineFeed(
            entries,
            AuditTimelineFilter(kind = AuditKind.ANSWERS, outcome = PrivacyFeedFilter.FAILED, pinnedTaskIds = setOf("pinned")),
        )
        assertEquals(listOf("answer:failed"), answers.filterIsInstance<AuditTimelineEntry.Answer>().map { it.id })
        val jamieOnly = auditTimelineFeed(entries, AuditTimelineFilter(agent = "Jamie Lopez"))
        assertEquals(listOf("answer:failed", "watch:call:call"), jamieOnly.map { it.id })
        assertEquals(listOf("Jamie Lopez", "Maya Reeves"), auditTimelineAgents(entries).keys.toList())
    }

    @Test
    fun days_group_without_reordering_and_keep_undated_rows() {
        val zone = ZoneOffset.UTC
        val day = 86_400_000L
        val days = auditTimelineDays(listOf(answer("a", 2 * day + 5), answer("b", 2 * day + 1), answer("c", day), answer("d", 0)), zone)
        assertEquals(listOf(LocalDate.parse("1970-01-03"), LocalDate.parse("1970-01-02"), null), days.map { it.date })
        assertEquals(listOf("answer:a", "answer:b"), days.first().entries.map { it.id })
    }

    @Test
    fun empty_copy_says_whether_to_look_further_back() {
        assertEquals("No matching activity loaded" to "Load older activity to look further back.", auditTimelineEmptyCopy(AuditKind.ALL, true, false))
        assertEquals("No matching activity loaded", auditTimelineEmptyCopy(AuditKind.ANSWERS, false, true).first)
        assertEquals("No Direct reads recorded", auditTimelineEmptyCopy(AuditKind.DIRECT, false, false).first)
        assertEquals("Nothing has left this machine", auditTimelineEmptyCopy(AuditKind.ANSWERS, false, false).first)
        assertEquals("No activity recorded", auditTimelineEmptyCopy(AuditKind.WATCHES, false, false).first)
    }

    /* ── Row wording ── */

    @Test
    fun answer_rows_are_quiet_and_say_when_they_were_about_a_firing() {
        val held = PrivacyExchangePresentation(outcome = "needs_review")
        assertEquals(AuditTone.KEPT, answerAuditStatus(held).tone)
        assertEquals(AuditTone.DONE, answerAuditStatus(PrivacyExchangePresentation(outcome = "shared")).tone)
        assertEquals(AuditTone.FAILED, answerAuditStatus(PrivacyExchangePresentation(outcome = "failed")).tone)
        assertNull(answerAuditDetail(held))
        assertEquals(
            "About a watch firing",
            answerAuditDetail(held.copy(watchFiring = PrivacyExchangeWatchFiring(firingId = "firing-1"))),
        )
    }

    @Test
    fun review_rows_name_who_decided() {
        val request = PrivacySubscriptionApprovalSummary(
            integration = maya,
            revision = 1,
            interpretedCondition = PrivacyInterpretedCondition(summary = " Invoices from Studio Northstar "),
        )
        assertEquals("Maya Reeves asked for a watch", watchReviewSentence(request))
        assertEquals("Maya Reeves asked to change a watch", watchReviewSentence(request.copy(revision = 2)))
        assertEquals("Invoices from Studio Northstar", watchReviewQuote(request))
        assertEquals(AuditStatus("Waiting for you", AuditTone.KEPT), watchReviewStatus(request))
        assertEquals(AuditStatus("Your privacy policy asks you", AuditTone.KEPT), watchReviewStatus(request.copy(reviewed = true)))
        assertEquals(
            AuditStatus("You approved", AuditTone.DONE),
            watchReviewStatus(request.copy(status = "approved", resolvedBy = PrivacySubscriptionResolver.OWNER)),
        )
        assertEquals(
            AuditStatus("Refused by your privacy policy", AuditTone.KEPT),
            watchReviewStatus(request.copy(status = "denied", resolvedBy = PrivacySubscriptionResolver.POLICY)),
        )
        assertEquals(
            AuditStatus("Approved by the approval service", AuditTone.DONE),
            watchReviewStatus(request.copy(status = "approved", resolvedBy = PrivacySubscriptionResolver.HOOK)),
        )
        assertEquals(
            AuditStatus("Denied by the approval service", AuditTone.KEPT),
            watchReviewStatus(request.copy(status = "denied", resolvedBy = PrivacySubscriptionResolver.HOOK)),
        )
        assertEquals(AuditTone.NEUTRAL, watchReviewStatus(request.copy(status = "expired")).tone)
        assertEquals(AuditStatus("Unknown", AuditTone.NEUTRAL), watchReviewStatus(request.copy(status = "later")))
    }

    private val invoices = WatchActivityWatch(watchId = "w1", condition = "c", label = "Invoices")

    private fun display(kind: String, block: WatchAgentActivity.() -> WatchAgentActivity) =
        watchActivityDisplay(
            WatchAgentActivity(id = "x", kind = kind, connection = WatchActivityConnection(externalAgent = jamie)).block(),
        )

    @Test
    fun activity_rows_say_what_happened_and_link_the_watch() {
        val created = display("call") {
            copy(method = "create_watch", outcome = "ok", subject = WatchActivityCallSubject(watchId = "w1"), watch = invoices)
        }
        assertEquals("Jamie Lopez created a watch: “Invoices”", created.sentence)
        assertNull(created.status)
        assertEquals("w1", created.watchId)

        val refused = display("call") { copy(method = "delete_watch", outcome = "refused") }
        assertEquals("Jamie Lopez tried to delete a watch", refused.sentence)
        assertEquals(AuditStatus("Refused", AuditTone.KEPT), refused.status)

        val gone = display("call") { copy(method = "get_watch", outcome = "ok", subject = WatchActivityCallSubject(watchId = "w9")) }
        assertEquals("That watch no longer exists.", gone.detail)
        assertNull(gone.watchId)

        assertEquals("Jamie Lopez made a watch call", display("call") { copy(method = "sha256:abc", outcome = "ok") }.sentence)

        val delivered = display("delivery") {
            copy(status = "delivered", attempts = 3, webhookHost = "hooks.example.com", watch = invoices)
        }
        assertEquals("Omnesis told Jamie Lopez that “Invoices” fired", delivered.sentence)
        assertEquals(AuditStatus("Delivered", AuditTone.DONE), delivered.status)
        assertEquals("to hooks.example.com · after 3 attempts", delivered.detail)

        val abandoned = display("delivery") { copy(status = "abandoned", lastError = "HTTP 503", watchId = "w1") }
        assertEquals(AuditStatus("Not delivered", AuditTone.FAILED), abandoned.status)
        assertEquals("HTTP 503", abandoned.detail)
        assertEquals("w1", abandoned.watchId)

        assertEquals(AuditTone.WAITING, display("delivery") { copy(status = "pending") }.status?.tone)
        assertNull(display("delivery") { copy(status = "delivered", deliveryKind = "terminated", watchId = "w1") }.watchId)

        val unsent = display("unsent") { copy(watch = invoices) }
        assertEquals("“Invoices” fired, but Jamie Lopez had no webhook for it", unsent.sentence)
        assertEquals(AuditTone.FAILED, unsent.status?.tone)

        val followUp = display("outcome") { copy(outcome = "followed_up", reason = "unhandled", watch = invoices) }
        assertEquals("Omnesis told you “Invoices” fired and no agent handled it", followUp.sentence)
        assertEquals("No agent asked about it within 30 minutes.", followUp.detail)
    }

    @Test
    fun decision_rows_say_what_the_owner_chose() {
        val approved = display("decision") { copy(decision = "instructions_approved", watch = invoices) }
        assertEquals("You approved Jamie Lopez's new instructions for “Invoices”", approved.sentence)
        assertEquals(AuditStatus("You approved", AuditTone.DONE), approved.status)
        val kept = display("decision") { copy(decision = "instructions_kept", watch = invoices) }
        assertEquals("You kept the current instructions for “Invoices”", kept.sentence)
        assertEquals(AuditStatus("You kept them", AuditTone.KEPT), kept.status)
    }

    /* ── Logos ── */

    @Test
    fun logos_come_from_the_app_a_caller_signed_in_from() {
        for (name in listOf("Claude Code", "claude-code 19", "Claude_CLI_23")) {
            assertEquals(AgentLogo.Provider("anthropic"), agentLogoFor(name))
        }
        assertEquals(AgentLogo.Provider("meta"), agentLogoFor("Muse 15"))
        assertNull(agentLogoFor("Muse studio"))
        assertNull(agentLogoFor("Museum"))
        assertEquals(AgentLogo.PortalAsset("claude.svg"), agentLogoFor("claude_desktop"))
        assertEquals(AgentLogo.Provider("openai"), agentLogoFor("codex-cli-rs"))
        assertEquals(AgentLogo.Provider("openai"), agentLogoFor("ChatGPT"))
        assertEquals(AgentLogo.PortalAsset("hermes.png"), agentLogoFor("Hermes Agent"))
        assertNull(agentLogoFor("Studio Northstar bot"))
        assertNull(agentLogoFor(" "))
        assertNull(agentLogoFor(null))
        assertEquals(AuditCaller("Claude Code", null), auditCaller(answer("a", 1)))
        // Every portal logo a caller can map to is one the transport may fetch.
        val portalAssets = listOf("Claude", "Antigravity", "OpenClaw", "Hermes")
            .map { (agentLogoFor(it) as AgentLogo.PortalAsset).file }
        assertTrue(dev.omnesis.android.transport.client.AGENT_LOGO_FILES.containsAll(portalAssets))
    }

    @Test
    fun agent_menu_and_art_requests_include_direct_even_when_viewing_only_answers() {
        val registered = maya.copy(displayName = "Garden planner", clientName = "Claude Code 19")
        val unknown = jamie.copy(displayName = "Muse 15", connectionName = "Claude CLI 23")
        val state = PrivacyUiState(
            loading = false,
            exchanges = listOf(answer("a", 3, agent = registered).exchange, answer("b", 2, agent = unknown).exchange),
        )
        val session = DirectAuditSession(id = "d", principalName = "Roadmap", clientName = "Muse 15")
        val direct = DirectAuditUiState(loading = false, sessions = listOf(session))
        val view = auditTimelineView(state, direct, AuditKind.ANSWERS, null, PrivacyFeedFilter.ALL)
        val anthropic = AgentLogo.Provider("anthropic")
        val meta = AgentLogo.Provider("meta")
        assertEquals(setOf(anthropic, meta), auditLogos(state, direct))
        assertEquals(setOf(meta), auditLogos(PrivacyUiState(), direct))
        assertEquals(anthropic, view.agents.getValue("Garden planner").logo)
        assertEquals(meta, view.agents.getValue("Roadmap").logo)
        assertNull(view.agents.getValue("Muse 15").logo)
        assertNull(auditCaller(unknown).logo)
        val conflicting = direct.copy(sessions = listOf(session.copy(principalName = "Garden planner")))
        val mixed = auditTimelineView(state, conflicting, AuditKind.ALL, null, PrivacyFeedFilter.ALL)
        assertEquals(anthropic, mixed.agents.getValue("Garden planner").logo)
        val device = answer("device", 4, agent = unknown.copy(deviceKind = "cli"))
        val fallback = answer("fallback", 6, agent = unknown)
        val branded = answer("branded", 1, agent = unknown.copy(clientName = "Muse"))
        assertEquals("cli", auditTimelineAgents(listOf(fallback, device)).getValue("Muse 15").deviceKind)
        assertEquals(meta, auditTimelineAgents(listOf(fallback, device, branded)).getValue("Muse 15").logo)
        assertNull(auditCaller(fallback).logo)
        assertEquals(meta, auditCaller(AuditTimelineEntry.Direct(session)).logo)
    }

    /* ── The screen's model ── */

    @Test
    fun an_old_gateway_offers_answers_only_and_never_reads_watches() {
        val view = auditTimelineView(
            PrivacyUiState(loading = false, exchanges = listOf(PrivacyExchangePresentation(taskId = "t", outcome = "shared", createdAt = 5))),
            DirectAuditUiState(loading = false, unavailable = true),
            AuditKind.WATCHES,
            agent = null,
            outcome = PrivacyFeedFilter.ALL,
        )
        assertEquals(listOf(AuditKind.ALL, AuditKind.ANSWERS), view.options)
        assertEquals(AuditKind.ALL, view.kind)
        assertEquals(listOf(AuditSource.ANSWER), view.ledgers.map { it.source })
        assertTrue(view.loaded)
        assertTrue(view.pinnedWatches.isEmpty())
    }

    @Test
    fun watches_kind_reads_reviews_and_activity_and_waits_for_both() {
        val state = PrivacyUiState(
            loading = false,
            watchesEnabled = true,
            subscriptionApprovals = listOf(
                PrivacySubscriptionApprovalSummary(id = "p", status = "pending", createdAt = 10),
                PrivacySubscriptionApprovalSummary(id = "d", status = "denied", createdAt = 9),
            ),
            subscriptionApprovalsLoaded = true,
        )
        val waiting = auditTimelineView(state, DirectAuditUiState(loading = false), AuditKind.WATCHES, null, PrivacyFeedFilter.ALL)
        assertFalse(waiting.loaded)
        assertEquals(listOf("p"), waiting.pinnedWatches.map { it.id })

        val loaded = auditTimelineView(
            state.copy(watchActivityLoaded = true),
            DirectAuditUiState(loading = false),
            AuditKind.WATCHES,
            null,
            PrivacyFeedFilter.ALL,
        )
        assertTrue(loaded.loaded)
        assertEquals(listOf("review:d"), loaded.feed.map { it.id })
    }

    @Test
    fun a_failed_ledger_is_named_and_an_older_page_error_reaches_the_footer() {
        val refresh = CursorPagingState().beginRefresh()
        val failure = IllegalStateException("fictional failure")
        val view = auditTimelineView(
            PrivacyUiState(
                loading = false,
                exchanges = listOf(PrivacyExchangePresentation(taskId = "t", createdAt = 500)),
                exchangesPaging = CursorPagingState(nextCursor = "older", paginationError = failure),
                watchesEnabled = true,
                subscriptionApprovalsLoaded = true,
                watchActivityLoaded = true,
                watchActivityPaging = refresh.state.failRefresh(refresh.request, failure),
            ),
            DirectAuditUiState(loading = false, sessions = List(DIRECT_AUDIT_SESSION_LIMIT) { DirectAuditSession(id = "s$it", createdAt = 100L + it) }),
            AuditKind.ALL,
            null,
            PrivacyFeedFilter.ALL,
        )
        assertEquals(listOf(AuditSource.WATCHES), view.errors.map { it.source })
        assertEquals("watch activity", auditSourceLabel(view.errors.single().source))
        assertEquals(listOf(AuditSource.ANSWER), view.window.next)
        assertEquals(failure, view.olderError)
        assertTrue(view.cappedDirect)
    }
}
