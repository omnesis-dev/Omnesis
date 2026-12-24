// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.GatewayClient
import dev.omnesis.android.transport.client.WatchesClient
import dev.omnesis.android.transport.dto.WatchHookDestination
import dev.omnesis.android.transport.dto.WatchInstructionsDecision
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The watch page of a watch an agent keeps, against a live gateway. */
class WatchesLiveE2ETest {
    private lateinit var live: LiveGateway
    private lateinit var watches: WatchesClient
    private val watchId get() = live.fixture.watchId

    @Before
    fun setUp() {
        live = LiveGateway.open()
        watches = WatchesClient(live.http)
    }

    @Test
    fun theGatewaySaysWhatItsWatchesCanDo() = runBlocking<Unit> {
        val status = GatewayClient(live.http).status()
        assertEquals(true, status.watchCompiler?.modelAssigned)
        assertTrue(status.effectiveLabFlags.watches)
        assertTrue(status.ownerActions)
        assertTrue(status.watchInstructionsDecide)
        assertTrue(status.watchOwnerPause)
        assertTrue(status.watchCompileTranscript)
    }

    @Test
    fun aWatchPageSaysWhatItWaitsForAndWhoAsked() = runBlocking<Unit> {
        val listed = watches.list().single { it.id == watchId }
        assertEquals("active", listed.status)
        assertEquals("Tell me whenever a new email arrives so I can file invoices", listed.request)
        val page = watches.page(watchId)
        assertEquals(watchId, page.id)
        assertEquals("Tell me whenever a new email arrives so I can file invoices", page.disclosure?.interpretation)
        assertEquals("approved", page.approval?.status)
        assertNotNull(page.approval?.resolvedAt)
        assertEquals("Fictional mail assistant", page.externalAgent?.displayName)
        assertTrue(page.disclosure?.subscriptionId.orEmpty().isNotBlank())
        assertNotNull(page.addedAt)
        assertNotNull(page.definition)
        assertNotNull(page.delivery?.route)
        assertNull(page.drift)
    }

    @Test
    fun aFiringNamesItsDocumentsAndHowItTravelled() = runBlocking<Unit> {
        val firings = watches.firings(watchId).firings
        assertTrue(firings.isNotEmpty())
        val subscription = watches.page(watchId).disclosure!!.subscriptionId
        val activity = watches.agentActivity(limit = 50, watchId = watchId)
        assertTrue(activity.items.isNotEmpty())
        assertTrue(activity.items.all { it.at > 0 && it.connection.externalAgent.displayName == "Fictional mail assistant" })
        val firingId = activity.items.firstNotNullOf { it.firingId }
        val firing = watches.firing(subscription, firingId)
        assertEquals(firingId, firing.id)
        assertEquals(subscription, firing.subscriptionId)
        assertNotNull(firing.connection)
        assertTrue(firings.filterNot { it.forced }.flatMap { it.documents }.all { it.id.isNotBlank() && it.sourceId.isNotBlank() })
    }

    @Test
    fun howAWatchWasWrittenIsKept() = runBlocking<Unit> {
        val runId = watches.page(watchId).compileRunId!!
        val record = watches.compileRecord(runId)
        assertEquals("Tell me whenever a new email arrives so I can file invoices", record.request)
        assertTrue(record.model.orEmpty().contains("scripted-watch-compiler"))
        assertNotNull(record.startedAt)
        val steps = watches.compileTranscript(runId, record.attempts.first().fileName)
        assertEquals("request", steps.first().kind)
        assertTrue(steps.any { it.kind == "reply" && it.text.contains("file-new-invoices") })
        // The gateway forgets a finished compile's live transcript after a while.
        watches.compile(watchId)?.let { assertEquals("done", it.state) }
        assertTrue(watches.agentRequests().all { it.id.isNotBlank() })
    }

    @Test
    fun aWatchPausesResumesAndIsAcceptedAgain() = runBlocking<Unit> {
        val paused = watches.setPaused(watchId, paused = true)
        assertEquals("paused", paused.status)
        assertEquals("owner", paused.pausedBy)
        assertEquals("active", watches.setPaused(watchId, paused = false).status)
        watches.restamp(watchId)
        val report = watches.restampAll()
        assertEquals(0, report.refused)
        assertEquals("active", watches.page(watchId).status)
    }

    @Test
    fun aWatchReportsToAWebhook() = runBlocking<Unit> {
        assertNull(watches.hook(watchId).hook)
        assertEquals("none", watches.testRoute(watchId).route?.kind)
        val saved = watches.saveHook(watchId, WatchHookDestination.Signed("${live.fixture.receiverOrigin}/watch"), noPasskey)
        assertTrue(saved.secret.orEmpty().isNotBlank())
        assertNotNull(watches.hook(watchId).hook)
        assertNotEquals(saved.secret, watches.rotateHookSecret(watchId, noPasskey).secret)
        assertTrue(watches.testHook(watchId).delivered)
        assertEquals("watch_hook", watches.page(watchId).delivery?.route?.kind)
        watches.removeTask(watchId)
        assertNull(watches.hook(watchId).hook)
    }

    @Test
    fun changedInstructionsWaitForTheOwner() = runBlocking<Unit> {
        assertTrue(watchId in watches.pendingDecisions().watchIds)
        assertTrue(watches.list().single { it.id == watchId }.instructionsChange != null)
        val waiting = watches.instructions(watchId)
        assertEquals("File the invoice under Bills.", waiting.current?.instructions)
        assertEquals("File the invoice under Bills and note its due date.", waiting.change?.proposed?.instructions)
        assertNotNull(waiting.change?.requestedAt)
        val decided = watches.decideInstructions(watchId, waiting.change!!.id, WatchInstructionsDecision.APPROVE, noPasskey)
        assertNull(decided.change)
        assertEquals("File the invoice under Bills and note its due date.", watches.instructions(watchId).current?.instructions)
        assertFalse(watchId in watches.pendingDecisions().watchIds)
    }

    @Test
    fun aRemovedWatchLeavesARecordThatCanBeErased() = runBlocking<Unit> {
        val spare = live.fixture.spareWatchId
        val subscription = watches.page(spare).disclosure!!.subscriptionId
        watches.remove(spare)
        assertFalse(watches.list().any { it.id == spare && it.status == "active" })
        watches.purgeRecord(subscription)
        failure<GatewayException> { watches.purgeRecord(subscription) }
        assertFalse(watches.agentActivity(watchId = spare).items.any { it.subscriptionId == subscription })
    }
}
