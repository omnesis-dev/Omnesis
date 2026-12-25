// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.ui.document.DOCUMENT_ITEM_ARGUMENT
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The shell's launch-time navigation on the real graph: what a tapped privacy notification
 * lands on, and how the held answer read on becoming active yields to it.
 */
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class HomeScaffoldLaunchNavigationTest {
    @get:Rule(order = 0)
    val hilt = HiltAndroidRule(this)

    @get:Rule(order = 1)
    val hostActivity = HomeScaffoldHostActivityRule()

    @get:Rule(order = 2)
    val compose = createAndroidComposeRule<HomeScaffoldHostActivity>()

    private lateinit var harness: HomeScaffoldHarness

    @Before
    fun setUp() {
        harness = HomeScaffoldHarness(compose)
        harness.pair()
    }

    @After
    fun tearDown() {
        harness.close()
    }

    @Test
    fun aPrivacyApprovalLaunchLandsOnTheDecisionItNamesWithoutExperimentalMode() {
        harness.composeShell()
        harness.waitUntil { "/status" in harness.gateway.requestPaths }
        assertFalse(harness.session.experimentalEnabled.value)

        harness.launchBus.postPrivacyApproval("approval-launch")
        harness.waitUntil { harness.currentRoute == HomeScaffoldHarness.PRIVACY_APPROVAL_ROUTE }

        assertEquals("approval-launch", harness.currentApprovalId)
        assertEquals("agent", harness.nav.previousBackStackEntry?.destination?.route)
        assertFalse(harness.session.experimentalEnabled.value)
        compose.runOnIdle { assertNull(harness.launchBus.privacyApproval.value) }
    }

    @Test
    fun aWatchNotificationOpensTheClaudeTaskAndItsOwnAudit() {
        val confirmed = java.util.concurrent.atomic.AtomicBoolean()
        val path = "/admin/watch/watches/watch-example"
        harness.gateway.statusJson = """{"documents":{"total":0,"bySource":{}},"experimental":true,
            "lab":{"watches":true},"capabilities":{"watchTaskConfirm":{"min":1,"max":1}}}"""
        harness.gateway.extraRoutes = { request ->
            val payload = when (request.path?.substringBefore('?')) {
                "/admin/watch/watches" -> """{"watches":[{"id":"watch-example","name":"Delivery","status":"active",
                    "disclosure":{"subscriptionId":"sub-example","status":"active","authoredBy":"integration"},
                    "awaitingTaskConfirmation":${!confirmed.get()}}]}"""
                "$path/firings" -> """{"firings":[]}"""
                "$path/hook" -> """{"hook":{"id":"hook-1","watchId":"watch-example","format":"claude_task",
                    "triggerId":"trigger-1","suppliedBy":"agent","awaitingOwner":true,"askGrantId":"planner"},
                    "askConnections":[{"grantId":"planner","name":"Planner"},{"grantId":"reader","name":"Reader"}]}"""
                "$path/hook/confirm" -> {
                    confirmed.set(true)
                    """{"hook":{"awaitingOwner":false}}"""
                }
                "/admin/privacy/exchanges" -> """{"exchanges":[]}"""
                "/admin/privacy/subscription-approvals" -> """{"approvals":[],"totalCount":0}"""
                // An older gateway may ignore the filter and send both watches.
                "/admin/watch/agents/activity" -> """{"items":[
                    {"kind":"delivery","id":"1","status":"delivered","watch":{"watchId":"watch-example","condition":"Parcel arrived"}},
                    {"kind":"delivery","id":"2","status":"delivered","watch":{"watchId":"other","condition":"Other parcel"}}]}"""
                else -> null
            }
            payload?.let { okhttp3.mockwebserver.MockResponse().setBody(it) }
        }
        harness.composeShell()
        harness.waitUntil { harness.viewModel.lab.value.watches && harness.session.watchTaskConfirm.value }
        harness.launchBus.postWatchFiring("watch-example", null)
        harness.waitUntil { compose.onAllNodesWithTag("watch-task-connection").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("watch-task-connection").performClick()
        compose.onNodeWithText("Reader").performClick()
        compose.onNodeWithTag("privacy-watch-task-confirm").performClick()
        harness.waitUntil { confirmed.get() && compose.onAllNodesWithTag("privacy-watch-task-confirm").fetchSemanticsNodes().isEmpty() }
        val sent = harness.gateway.recordedRequests.single { it.path == "$path/hook/confirm" }
        assertEquals("POST", sent.method)
        assertEquals("""{"askGrantId":"reader"}""", sent.body.clone().readUtf8())
        compose.onNodeWithText("Watch activity", substring = true).performScrollTo().performClick()
        harness.waitUntil { compose.onAllNodesWithText("Parcel arrived", substring = true).fetchSemanticsNodes().isNotEmpty() }
        assertTrue(compose.onAllNodesWithText("Other parcel", substring = true).fetchSemanticsNodes().isEmpty())
        assertTrue(harness.gateway.requestPaths.any { it.startsWith("/admin/watch/agents/activity?") && "watchId=watch-example" in it })
    }

    @Test
    fun aNotificationAboutOneItemOpensItsDocumentAtThatItemWithoutTheWatchesLab() {
        harness.composeShell()
        harness.waitUntil { "/status" in harness.gateway.requestPaths }
        assertFalse(harness.viewModel.lab.value.watches)

        // Ids with every character a route has to carry: separators, a space, a query mark, an emoji.
        for ((documentId, itemId) in listOf("doc-workshop" to "workshop:2026-03-14/w:5", "doc/next day" to "w:20?a=b&c 🎉")) {
            harness.launchBus.postDocumentItem(documentId, itemId)
            harness.waitUntil {
                harness.currentRoute == DOCUMENT_ROUTE &&
                    harness.nav.currentBackStackEntry?.arguments?.getString("id") == documentId
            }
            assertEquals(itemId, harness.nav.currentBackStackEntry?.arguments?.getString(DOCUMENT_ITEM_ARGUMENT))
            compose.runOnIdle { assertNull(harness.launchBus.documentItem.value) }
        }
    }

    @Test
    fun aSecondNotificationForTheSameWatchOpensItsOwnFiring() {
        harness.gateway.statusJson = """{"documents":{"total":0,"bySource":{}},"experimental":true,"lab":{"watches":true}}"""
        harness.composeShell()
        harness.waitUntil { harness.viewModel.lab.value.watches }

        for (key in listOf("watch-example:1", "watch-example:2")) {
            harness.launchBus.postWatchFiring("watch-example", key)
            harness.waitUntil {
                harness.currentRoute == WATCH_DETAIL_ROUTE &&
                    harness.nav.currentBackStackEntry?.arguments?.getString("firingKey") == key
            }
            assertEquals("agent", harness.nav.previousBackStackEntry?.destination?.route)
            compose.runOnIdle { assertNull(harness.launchBus.watchFiring.value) }
        }
    }

    @Test
    fun aWatchApprovalLaunchUsesTheSubscriptionReviewDestinationWithoutExperimentalMode() {
        harness.composeShell()
        harness.waitUntil { "/status" in harness.gateway.requestPaths }
        harness.launchBus.postPrivacyApproval("approval-watch", dev.omnesis.android.notifications.NotificationApprovalKind.WATCH)
        harness.waitUntil { harness.currentRoute == "privacy/subscription-approvals/{subscriptionApprovalId}" }
        assertEquals("approval-watch", harness.nav.currentBackStackEntry?.arguments?.getString("subscriptionApprovalId"))
        assertFalse(harness.session.experimentalEnabled.value)
        compose.runOnIdle { assertNull(harness.launchBus.privacyApproval.value) }
    }

    /**
     * ON_START arms the queue read; the launch arrives while the read is in flight; the read's
     * reply lands last. The reply must not stack a second decision on the one the operator
     * asked for — and the session's single presentation must still be available afterwards.
     */
    @Test
    fun anExplicitLaunchHandledBeforeALateQueueReplyWinsAndLeavesThePresentationUnspent() {
        harness.gateway.heldApprovalId = "approval-held"
        val hold = harness.gateway.holdApprovalsReplies()

        harness.composeShell()
        harness.waitUntil { harness.gateway.approvalsReads() >= 1 }

        harness.launchBus.postPrivacyApproval("approval-launch")
        harness.waitUntil { harness.currentApprovalId == "approval-launch" }

        hold.release()
        harness.waitUntil { harness.viewModel.pendingDecisions.value.total == 1 }
        compose.waitForIdle()

        assertEquals(listOf("approval-launch"), harness.approvalsOpened)
        assertEquals("approval-launch", harness.currentApprovalId)
        assertEquals("agent", harness.nav.previousBackStackEntry?.destination?.route)

        // The presentation was not spent on the dropped offer: the next foreground, with no
        // launch of its own, opens the held answer.
        compose.runOnIdle { harness.nav.popBackStack() }
        harness.background()
        harness.foreground()
        harness.waitUntil { harness.currentApprovalId == "approval-held" }

        assertEquals(listOf("approval-launch", "approval-held"), harness.approvalsOpened)
    }

    /**
     * Stopping the session is what ends the background work a paired session starts — the
     * device socket's reconnect loop and the launch reads above all — so the gateway hears
     * nothing more from it. A request already on the wire when the session stopped may still
     * reach the gateway just after; the gateway must settle within [SETTLE_DEADLINE_MILLIS]
     * and then stay quiet for longer than any loop's backoff.
     */
    @Test
    fun stoppingTheSessionLeavesTheGatewayQuiet() {
        harness.composeShell()
        harness.waitUntil { "/status" in harness.gateway.requestPaths }

        harness.stopSession()
        assertTrue(harness.session.state.value is SessionManager.AppState.Unpaired)
        assertNull(harness.session.session)

        val requestsAtStop = harness.gateway.requestPaths.size
        val settled = awaitGatewaySettled()
        assertTrue(
            "the gateway never settled after stop: ${harness.gateway.requestPaths.drop(requestsAtStop)}",
            settled != null,
        )
        Thread.sleep(QUIET_WINDOW_MILLIS)
        assertEquals(
            "requests after the gateway settled: ${harness.gateway.requestPaths.drop(settled!!)}",
            settled,
            harness.gateway.requestPaths.size,
        )
    }

    /**
     * The request count once no new request has arrived for [SETTLE_MILLIS], or null when it
     * keeps changing until [SETTLE_DEADLINE_MILLIS]. The settle interval is shorter than the
     * device socket's smallest reconnect backoff, so a surviving loop settles between attempts
     * and its next attempt lands inside the quiet window.
     */
    private fun awaitGatewaySettled(): Int? {
        val deadline = System.nanoTime() + SETTLE_DEADLINE_MILLIS * 1_000_000
        var count = harness.gateway.requestPaths.size
        var stableSince = System.nanoTime()
        while (System.nanoTime() < deadline) {
            Thread.sleep(POLL_MILLIS)
            val now = harness.gateway.requestPaths.size
            if (now != count) {
                count = now
                stableSince = System.nanoTime()
            } else if (System.nanoTime() - stableSince >= SETTLE_MILLIS * 1_000_000) {
                return count
            }
        }
        return null
    }

    /** With no launch, becoming active opens the held answer once per session, and not again. */
    @Test
    fun theHeldAnswerIsPresentedOnForegroundOnceInASession() {
        harness.gateway.heldApprovalId = "approval-held"

        harness.composeShell()
        harness.waitUntil { harness.currentApprovalId == "approval-held" }
        assertEquals("agent", harness.nav.previousBackStackEntry?.destination?.route)

        val readsBefore = harness.gateway.approvalsReads()
        harness.background()
        harness.foreground()
        harness.waitUntil { harness.gateway.approvalsReads() > readsBefore }
        compose.waitForIdle()

        assertTrue(harness.viewModel.pendingDecisions.value.total == 1)
        assertEquals(listOf("approval-held"), harness.approvalsOpened)
    }

    @Test
    fun aDismissedApprovalIsOfferedAgainOnResume() {
        harness.gateway.heldApprovalId = "approval-held"
        harness.composeShell()
        harness.waitUntil { harness.currentApprovalId == "approval-held" }
        compose.runOnIdle { harness.nav.popBackStack() }
        harness.background()
        harness.foreground()
        harness.waitUntil { harness.approvalsOpened.size == 2 }
        assertEquals("approval-held", harness.currentApprovalId)
    }

    @Test
    fun aNewRequestIsPresentedWhileTheAppRemainsOpen() {
        harness.composeShell()
        harness.waitUntil { harness.gateway.approvalsReads() >= 1 }
        harness.gateway.heldApprovalId = "approval-new"
        compose.runOnIdle { harness.viewModel.refreshPrivacyPending(offerPendingApproval = true) }
        harness.waitUntil { harness.currentApprovalId == "approval-new" }
        harness.gateway.heldApprovalId = null
        compose.runOnIdle { harness.viewModel.refreshPrivacyPending(offerPendingApproval = true) }
        harness.waitUntil { harness.viewModel.pendingDecisions.value.total == 0 }
        harness.gateway.heldApprovalId = "approval-other"
        compose.runOnIdle { harness.viewModel.refreshPrivacyPending(offerPendingApproval = true) }
        harness.waitUntil { harness.viewModel.pendingDecisions.value.total == 1 }
        compose.waitForIdle()
        assertEquals("approval-new", harness.currentApprovalId)
    }

    @Test
    fun aSlowSubscriptionBadgeCannotDelayApprovalPresentation() {
        harness.gateway.statusJson = """{"documents":{"total":0,"bySource":{}},"experimental":true,"lab":{"watches":true}}"""
        val hold = java.util.concurrent.CountDownLatch(1)
        val watchRequested = java.util.concurrent.CountDownLatch(1)
        harness.gateway.extraRoutes = { request ->
            if (request.path?.startsWith("/admin/privacy/subscription-approvals") == true) {
                watchRequested.countDown()
                hold.await(10, java.util.concurrent.TimeUnit.SECONDS)
                okhttp3.mockwebserver.MockResponse().setBody("""{"approvals":[],"totalCount":0}""")
            } else null
        }
        try {
            harness.composeShell()
            harness.waitUntil { harness.viewModel.lab.value.watches }
            harness.gateway.heldApprovalId = "approval-fast"
            compose.runOnIdle { harness.viewModel.refreshPrivacyPending(offerPendingApproval = true) }
            harness.waitUntil { watchRequested.count == 0L && harness.currentApprovalId == "approval-fast" }
            assertEquals(1L, hold.count)
        } finally { hold.countDown() }
    }

    @Test
    fun dismissingAReviewAfterResumeDoesNotImmediatelyReopenIt() {
        harness.gateway.heldApprovalId = "approval-held"
        harness.composeShell()
        harness.waitUntil { harness.currentApprovalId == "approval-held" }
        harness.background()
        harness.foreground()
        compose.runOnIdle { harness.nav.popBackStack() }
        harness.gateway.heldApprovalId = null
        compose.runOnIdle { harness.viewModel.refreshPrivacyPending(offerPendingApproval = true) }
        harness.waitUntil { harness.viewModel.pendingDecisions.value.total == 0 }
        harness.gateway.heldApprovalId = "approval-held"
        compose.runOnIdle { harness.viewModel.refreshPrivacyPending(offerPendingApproval = true) }
        harness.waitUntil { harness.viewModel.pendingDecisions.value.total == 1 }
        assertEquals("agent", harness.currentRoute)
        assertEquals(listOf("approval-held"), harness.approvalsOpened)
    }

    @Test
    fun aBadgeRefreshCannotDiscardTheStartupApprovalOffer() {
        harness.gateway.heldApprovalId = "approval-held"
        val hold = harness.gateway.holdApprovalsReplies()
        harness.composeShell()
        harness.waitUntil { harness.gateway.approvalsReads() >= 1 }
        val reads = harness.gateway.approvalsReads()
        compose.runOnIdle { harness.viewModel.refreshPrivacyPending() }
        harness.waitUntil { harness.gateway.approvalsReads() > reads }
        hold.release()
        harness.waitUntil { harness.currentApprovalId == "approval-held" }
    }

    @Test
    fun aRemotelyDecidedReviewAdvancesOnlyAfterItsExactStatusIsConfirmed() {
        harness.gateway.heldApprovalId = "approval-first"
        harness.composeShell()
        harness.waitUntil { harness.currentApprovalId == "approval-first" }
        harness.gateway.extraRoutes = { request ->
            if (request.path == "/admin/privacy/approvals/approval-first") {
                okhttp3.mockwebserver.MockResponse().setBody(
                    """{"approval":{"id":"approval-first","status":"approved"}}""",
                )
            } else null
        }
        harness.gateway.heldApprovalId = "approval-next"
        compose.runOnIdle { harness.viewModel.refreshPrivacyPending(offerPendingApproval = true) }
        harness.waitUntil { harness.currentApprovalId == "approval-next" }
        assertEquals(listOf("approval-first", "approval-next"), harness.approvalsOpened)
    }

    @Test
    fun aPendingReviewOutsideTheBoundedQueueIsNotReplacedByANewerRequest() {
        harness.gateway.statusJson = """{"documents":{"total":0,"bySource":{}},"experimental":true,"lab":{"watches":true}}"""
        harness.gateway.heldApprovalId = "approval-first"
        harness.composeShell()
        harness.waitUntil { harness.currentApprovalId == "approval-first" && harness.viewModel.lab.value.watches }
        val confirmed = java.util.concurrent.atomic.AtomicBoolean(false)
        harness.gateway.extraRoutes = { request ->
            when {
                request.path == "/admin/privacy/approvals/approval-first" -> {
                    confirmed.set(true)
                    okhttp3.mockwebserver.MockResponse().setBody(
                        """{"approval":{"id":"approval-first","status":"pending","candidateAnswer":"An invented answer."}}""",
                    )
                }
                request.path?.startsWith("/admin/privacy/subscription-approvals") == true ->
                    okhttp3.mockwebserver.MockResponse().setBody(
                        """{"approvals":[],"totalCount":${if (confirmed.get()) 3 else 0}}""",
                    )
                else -> null
            }
        }
        harness.gateway.heldApprovalId = "approval-next"
        compose.runOnIdle { harness.viewModel.refreshPrivacyPending(offerPendingApproval = true) }
        // The independent badge completes after the exact-detail read. Waiting for its
        // count proves the pending verdict has been processed, rather than asserting early.
        harness.waitUntil { confirmed.get() && harness.viewModel.pendingDecisions.value.total == 4 }
        assertEquals("approval-first", harness.currentApprovalId)
        assertEquals(listOf("approval-first"), harness.approvalsOpened)
    }

    @Test
    fun aCommittedDecisionWithAFailedReplyReconcilesBeforeAdvancingToTheNextReview() {
        harness.gateway.heldApprovalId = "approval-first"
        harness.composeShell()
        harness.waitUntil { harness.currentApprovalId == "approval-first" }
        harness.waitUntil { compose.onAllNodesWithText("Share once").fetchSemanticsNodes().isNotEmpty() }
        val posting = java.util.concurrent.CountDownLatch(1)
        val finish = java.util.concurrent.CountDownLatch(1)
        harness.gateway.extraRoutes = { request ->
            when {
                request.method == "POST" && request.path == "/admin/privacy/approvals/approval-first/approve" -> {
                    posting.countDown()
                    finish.await(10, java.util.concurrent.TimeUnit.SECONDS)
                    okhttp3.mockwebserver.MockResponse().setResponseCode(500)
                }
                posting.count == 0L && request.path == "/admin/privacy/approvals/approval-first" ->
                    okhttp3.mockwebserver.MockResponse().setBody(
                        """{"approval":{"id":"approval-first","status":"approved"}}""",
                    )
                else -> null
            }
        }
        try {
            compose.onNodeWithText("Share once").performClick()
            harness.waitUntil { posting.count == 0L }
            harness.gateway.heldApprovalId = "approval-next"
            val reads = harness.gateway.approvalsReads()
            compose.runOnIdle { harness.viewModel.refreshPrivacyPending(offerPendingApproval = true) }
            harness.waitUntil { harness.gateway.approvalsReads() > reads }
            assertEquals("approval-first", harness.currentApprovalId)
            finish.countDown()
            harness.waitUntil { harness.currentApprovalId == "approval-next" }
        } finally { finish.countDown() }
    }

    @Test
    fun inspectingTheActiveReviewsPolicySurvivesResumeAndANewerRequest() {
        harness.gateway.statusJson = """{"documents":{"total":0,"bySource":{}},"experimental":true,"lab":{"watches":true}}"""
        harness.gateway.heldApprovalId = "approval-first"
        harness.composeShell()
        harness.waitUntil { harness.currentApprovalId == "approval-first" && harness.viewModel.lab.value.watches }
        val confirmed = java.util.concurrent.atomic.AtomicBoolean(false)
        harness.gateway.extraRoutes = { request ->
            when {
                request.path == "/admin/privacy/policies/policy-example" ->
                    okhttp3.mockwebserver.MockResponse().setBody("""{"policy":"Ask before sharing exact schedules.","revision":"example"}""")
                request.path == "/admin/privacy/approvals/approval-first" -> {
                    confirmed.set(true)
                    okhttp3.mockwebserver.MockResponse().setBody(
                        """{"approval":{"id":"approval-first","status":"pending","candidateAnswer":"An invented answer."}}""",
                    )
                }
                request.path?.startsWith("/admin/privacy/subscription-approvals") == true ->
                    okhttp3.mockwebserver.MockResponse().setBody(
                        """{"approvals":[],"totalCount":${if (confirmed.get()) 3 else 0}}""",
                    )
                else -> null
            }
        }
        compose.runOnIdle { harness.nav.navigate(policyRoute("policy-example", "Everyday policy")) }
        harness.waitUntil { harness.currentRoute == POLICY_ROUTE_PATTERN }
        harness.background()
        harness.foreground()
        assertEquals(POLICY_ROUTE_PATTERN, harness.currentRoute)
        harness.gateway.heldApprovalId = "approval-next"
        compose.runOnIdle { harness.viewModel.refreshPrivacyPending(offerPendingApproval = true) }
        harness.waitUntil { confirmed.get() && harness.viewModel.pendingDecisions.value.total == 4 }
        assertEquals(POLICY_ROUTE_PATTERN, harness.currentRoute)
        assertEquals("approval-first", harness.nav.previousBackStackEntry?.arguments?.getString("approvalId"))
        assertEquals(listOf("approval-first"), harness.approvalsOpened)
    }

    private companion object {
        /** Longer than the socket's largest early reconnect backoff, so a surviving loop would show. */
        const val QUIET_WINDOW_MILLIS = 3_000L

        /** Shorter than the socket's smallest reconnect backoff (one second). */
        const val SETTLE_MILLIS = 500L
        const val SETTLE_DEADLINE_MILLIS = 10_000L
        const val POLL_MILLIS = 50L

        const val DOCUMENT_ROUTE = "document/{id}?$DOCUMENT_ITEM_ARGUMENT={$DOCUMENT_ITEM_ARGUMENT}"
    }
}
