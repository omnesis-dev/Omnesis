// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.PrivacyExternalAgentIdentity
import dev.omnesis.android.transport.dto.PrivacyInterpretedCondition
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.WatchAgentRequestDto
import dev.omnesis.android.transport.dto.WatchCompileEntryDto
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchInstructionsChangeRef
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.dto.WatchRequestRefusalDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Watches list joins three reads — the watches, the watch requests waiting for the owner, and
 * the requests still compiling — so that every watch that needs the owner says so, first, and
 * nothing is listed twice. All fixture data is invented.
 */
class WatchListTest {
    @Test fun aWatchWhoseRequestWaitsIsListedOnceAsTheRequestFirst() {
        val sections = watchListSections(
            watches = listOf(
                watch("w-running"),
                watch("w-pending", subscriptionId = "sub-1", disclosureStatus = WATCH_PENDING_APPROVAL),
            ),
            pendingApprovals = listOf(approval("ap-1", "sub-1")),
            requests = emptyList(),
        )

        assertEquals(listOf("approval:ap-1"), sections.needsApproval.map { it.key })
        assertEquals(listOf("w-running"), sections.watches.map { it.id })
    }

    @Test fun everyPendingRequestShowsAndNeverAsRunning() {
        val sections = watchListSections(
            watches = listOf(
                watch("w-a", subscriptionId = "sub-a", disclosureStatus = WATCH_PENDING_APPROVAL),
                watch("w-b", subscriptionId = "sub-b", disclosureStatus = WATCH_PENDING_APPROVAL),
            ),
            pendingApprovals = listOf(approval("ap-a", "sub-a"), approval("ap-b", "sub-b")),
            requests = emptyList(),
        )

        assertEquals(listOf("approval:ap-a", "approval:ap-b"), sections.needsApproval.map { it.key })
        assertTrue(sections.watches.isEmpty())
    }

    /** An older gateway lists no requests, and a failed read lists none: the watch still says so. */
    @Test fun aPendingWatchWithoutARequestRowStillNeedsApproval() {
        val sections = watchListSections(
            watches = listOf(watch("w-pending", subscriptionId = "sub-1", disclosureStatus = WATCH_PENDING_APPROVAL)),
            pendingApprovals = emptyList(),
            requests = emptyList(),
        )

        val entry = sections.needsApproval.single() as WatchListEntry.Watch
        assertEquals(WatchWaiting.REQUEST, entry.waiting)
        assertTrue(sections.watches.isEmpty())
    }

    @Test fun aTaskWaitingOnAnApprovedWatchHasItsOwnDecision() {
        val task = watch("w-task").copy(awaitingTaskConfirmation = true)
        val sections = watchListSections(listOf(task), emptyList(), emptyList())
        assertEquals(WatchWaiting.TASK_CONFIRMATION, (sections.needsApproval.single() as WatchListEntry.Watch).waiting)
        assertTrue(sections.watches.isEmpty())
    }

    @Test fun aWatchWhoseInstructionChangeWaitsJoinsTheGroup() {
        val sections = watchListSections(
            watches = listOf(watch("w-change", change = WatchInstructionsChangeRef(id = "change-1")), watch("w-plain")),
            pendingApprovals = emptyList(),
            requests = emptyList(),
        )

        assertEquals(WatchWaiting.INSTRUCTIONS_CHANGE, (sections.needsApproval.single() as WatchListEntry.Watch).waiting)
        assertEquals(listOf("w-plain"), sections.watches.map { it.id })
    }

    /** A retired watch's waiting change decides nothing: it is listed as a watch and never offered. */
    @Test fun aRetiredWatchsChangeIsNotOffered() {
        val retired = watch("w-retired", status = "retired", change = WatchInstructionsChangeRef(id = "change-1"))
        val sections = watchListSections(watches = listOf(retired), pendingApprovals = emptyList(), requests = emptyList())

        assertTrue(sections.needsApproval.isEmpty())
        assertEquals(listOf("w-retired"), sections.watches.map { it.id })
        assertFalse(watchHasInstructionChange(retired))
        assertTrue(watchHasInstructionChange(watch("w-change", change = WatchInstructionsChangeRef(id = "change-2"))))
    }

    @Test fun compilingRequestsSitBetweenTheDecisionsAndTheWatches() {
        val sections = watchListSections(
            watches = listOf(watch("w-done"), watch("w-held", status = "paused")),
            pendingApprovals = listOf(approval("ap-1", "sub-1")),
            requests = listOf(
                request("req-1", watchId = "w-new"),
                request("req-2", watchId = "w-other"),
                // Settled already: listed as the watch it became.
                request("req-3", watchId = "w-done"),
                request("run-4", watchId = null, status = "refused"),
            ),
        )

        assertEquals(listOf("req-1", "req-2"), sections.compiling.map { it.id })
        assertEquals(listOf("w-done", "w-held"), sections.watches.map { it.id })
        assertEquals(1, sections.needsApproval.size)
        // Ended without a watch: listed last, apart from the watches.
        assertEquals(listOf("run-4"), sections.notCompiled.map { it.id })
    }

    @Test fun onlyRequestsThatEndedWithoutAWatchAreListedAsNotCompiled() {
        val sections = watchListSections(
            watches = emptyList(),
            pendingApprovals = emptyList(),
            requests = listOf(
                request("run-1", watchId = null, status = "refused"),
                request("run-2", watchId = null, status = "failed"),
                request("run-3", watchId = null, status = "a-future-status"),
            ),
        )

        assertEquals(listOf("run-1", "run-2"), sections.notCompiled.map { it.id })
        assertTrue(sections.compiling.isEmpty())
        assertTrue(!sections.isEmpty)
    }

    @Test fun aNotCompiledRequestSaysWhyFromItsReasonsElseItsRefusals() {
        val withReasons = request("r", null, "refused").copy(
            reasons = listOf("It names no source.", "It has no end."),
            refusals = listOf(WatchRequestRefusalDto("too_broad", "Too broad.")),
        )
        assertEquals("It names no source. It has no end.", withReasons.whyNotCompiled)
        assertEquals("Too broad.", withReasons.copy(reasons = listOf(" ")).whyNotCompiled)
        assertNull(request("r", null, "failed").whyNotCompiled)
    }

    /** A request waiting for a compile slot says its place instead of how long it has run. */
    @Test fun aQueuedRequestSaysItsPlaceInTheQueue() {
        val queued = request("req-1", "w-1").copy(queuedAhead = 2)
        assertEquals(CompilingElapsed(R.string.watch_compiling_queued_ahead, listOf(2)), compilingDetail(queued, 50_000))
        assertEquals(
            CompilingElapsed(R.string.watch_compiling_queued_next, emptyList()),
            compilingDetail(queued.copy(queuedAhead = 0), 50_000),
        )
        assertEquals(
            CompilingElapsed(R.string.watch_compiling_for_seconds, listOf(4)),
            compilingDetail(queued.copy(queuedAhead = null), 5_000),
        )
    }

    @Test fun theRequestForAWatchIsFoundByItsSubscription() {
        val pending = watch("w-1", subscriptionId = "sub-1", disclosureStatus = WATCH_PENDING_APPROVAL)
        assertEquals("ap-1", pendingApprovalIdFor(pending, listOf(approval("ap-2", "sub-2"), approval("ap-1", "sub-1"))))
        assertNull(pendingApprovalIdFor(pending, listOf(approval("ap-1", "sub-1", status = "approved"))))
        assertNull(pendingApprovalIdFor(watch("w-2"), listOf(approval("ap-1", "sub-1"))))
    }

    @Test fun aWatchIsTitledByItsRequestNotItsSlug() {
        assertEquals("Tell me when a note mentions QA", watchTitle(watch("w", name = "note-contains-qa4s2b", request = "Tell me when a note mentions QA")))
        assertEquals("note-contains-qa4s2b", watchTitle(watch("w", name = "note-contains-qa4s2b", request = "  ")))
        // A short name from the gateway wins over the request; a blank one is ignored.
        assertEquals("QA notes", watchTitle(watch("w", name = "slug", request = "Tell me when a note mentions QA", label = "QA notes")))
        assertEquals("Tell me", watchTitle(watch("w", name = "slug", request = "Tell me", label = " ")))
    }

    @Test fun aCompilingRowCountsSecondsThenMinutes() {
        assertNull(compilingElapsed(null, 10_000))
        assertEquals(CompilingElapsed(R.string.watch_compiling_for_seconds, listOf(12)), compilingElapsed(1_000, 13_500))
        assertEquals(CompilingElapsed(R.string.watch_compiling_for_minutes, listOf(2, 5)), compilingElapsed(1_000, 126_000))
        // A phone clock behind the gateway's never shows a negative time.
        assertEquals(CompilingElapsed(R.string.watch_compiling_for_seconds, listOf(0)), compilingElapsed(5_000, 1_000))
    }

    @Test fun aGrowingReplyReplacesItsEntryAndTheTranscriptStaysBounded() {
        val first = listOf(entry(1, "Watch invoices"), entry(2, "Match"))
        assertEquals(listOf("Watch invoices", "Matching"), upsertCompileEntry(first, entry(2, "Matching")).map { it.text })
        assertEquals(listOf(1, 2, 3), upsertCompileEntry(listOf(entry(1), entry(3)), entry(2)).map { it.seq })

        val full = (1..MAX_COMPILE_ENTRIES).map { entry(it) }
        val next = upsertCompileEntry(full, entry(MAX_COMPILE_ENTRIES + 1))
        assertEquals(MAX_COMPILE_ENTRIES, next.size)
        assertEquals(1, next.first().seq)
        assertEquals(3, next[1].seq)
        assertEquals(MAX_COMPILE_ENTRIES + 1, next.last().seq)
    }

    @Test fun aSettledCompileLeadsToItsApprovalOrItsWatch() {
        val pending = watch("w-new", subscriptionId = "sub-1", disclosureStatus = WATCH_PENDING_APPROVAL)
        assertEquals(
            CompileSettlement.Approval("ap-1"),
            compileSettlement("w-new", listOf(pending), listOf(approval("ap-1", "sub-1")), emptyList()),
        )
        assertEquals(
            CompileSettlement.Watch("w-new"),
            compileSettlement("w-new", listOf(watch("w-new")), emptyList(), emptyList()),
        )
        assertEquals(
            CompileSettlement.Compiling,
            compileSettlement("w-new", emptyList(), emptyList(), listOf(request("req-1", watchId = "w-new"))),
        )
        // An older gateway names the request by its own id only.
        assertEquals(
            CompileSettlement.Compiling,
            compileSettlement("req-1", emptyList(), emptyList(), listOf(request("req-1", watchId = null))),
        )
        assertEquals(CompileSettlement.Ended, compileSettlement("w-new", emptyList(), emptyList(), emptyList()))
    }

    @Test fun compileEntryKindsAreNamedAndAnUnknownOneIsNot() {
        assertEquals(R.string.watch_compile_kind_reply, compileEntryKindLabel("reply"))
        assertEquals(R.string.watch_compile_kind_tool_call, compileEntryKindLabel("tool_call"))
        assertNull(compileEntryKindLabel("a-future-kind"))
    }

    private fun watch(
        id: String,
        name: String = "watch-$id",
        status: String = "active",
        request: String? = null,
        label: String? = null,
        subscriptionId: String? = null,
        disclosureStatus: String = "active",
        change: WatchInstructionsChangeRef? = null,
    ) = WatchRecordDto(
        id = id,
        name = name,
        status = status,
        request = request,
        label = label,
        disclosure = subscriptionId?.let {
            WatchDisclosureDto(authoredBy = "integration", subscriptionId = it, status = disclosureStatus, integrationName = "Atlas")
        },
        instructionsChange = change,
    )

    private fun approval(id: String, subscriptionId: String, status: String = "pending") =
        PrivacySubscriptionApprovalSummary(
            id = id,
            subscriptionId = subscriptionId,
            integration = PrivacyExternalAgentIdentity(displayName = "Atlas"),
            status = status,
            interpretedCondition = PrivacyInterpretedCondition(summary = "An invented invoice arrives"),
            createdAt = 1_000,
        )

    private fun request(id: String, watchId: String?, status: String = "compiling") = WatchAgentRequestDto(
        id = id,
        watchId = watchId,
        status = status,
        condition = "A fictional parcel ships",
        startedAt = 1_000,
    )

    private fun entry(seq: Int, text: String = "step $seq") = WatchCompileEntryDto(seq = seq, kind = "reply", text = text)
}
