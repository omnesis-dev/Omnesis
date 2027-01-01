// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.PrivacyExternalAgentIdentity
import dev.omnesis.android.transport.dto.PrivacyInterpretedCondition
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalDetail
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.PrivacySubscriptionCondition
import dev.omnesis.android.transport.dto.PrivacySubscriptionConnectionOwner
import dev.omnesis.android.transport.dto.PrivacySubscriptionReaction
import dev.omnesis.android.transport.dto.PrivacySubscriptionResolver
import dev.omnesis.android.transport.dto.PrivacySubscriptionWorkflow
import dev.omnesis.android.transport.dto.WatchAgentRequestDto
import dev.omnesis.android.transport.dto.PrivacyWatchTaskDestination
import dev.omnesis.android.transport.dto.WatchAskConnection
import dev.omnesis.android.transport.dto.WatchAgentActivity
import dev.omnesis.android.transport.dto.WatchActivityWatch
import dev.omnesis.android.ui.privacy.AuditWatch
import dev.omnesis.android.ui.privacy.PrivacyContent
import dev.omnesis.android.ui.privacy.PrivacyUiState
import dev.omnesis.android.ui.privacy.WatchTaskChoice
import dev.omnesis.android.transport.dto.WatchCompileDoneDto
import dev.omnesis.android.transport.dto.WatchCompileEntryDto
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchInstructionsChangeRef
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.ui.privacy.PrivacySubscriptionApprovalContent
import dev.omnesis.android.ui.privacy.PrivacySubscriptionApprovalUiState
import dev.omnesis.android.ui.watches.CompileTranscriptMode
import dev.omnesis.android.ui.watches.WatchCompilingContent
import dev.omnesis.android.ui.watches.WatchCompilingUiState
import dev.omnesis.android.ui.watches.WatchDetailContent
import dev.omnesis.android.ui.watches.WatchDetailUiState
import dev.omnesis.android.ui.watches.WatchesContent
import dev.omnesis.android.ui.watches.WatchesUiState
import java.time.LocalDate
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The watch surfaces while something waits for the owner: requests needing approval and
 * requests still compiling at the top of the list, a watch whose request waits, the compiler's
 * transcript, and a watch request read again or opened after it was decided.
 *
 * All sample data is invented, never sourced from the corpus.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class WatchQueueScreenshotTest {
    private fun capture(name: String, dark: Boolean, content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }
    }

    private val atlas = PrivacyExternalAgentIdentity(displayName = "Atlas", source = "oauth", narrativeName = "Atlas")

    private fun pendingDisclosure(subscriptionId: String) = WatchDisclosureDto(
        authoredBy = "integration",
        subscriptionId = subscriptionId,
        status = "pending_approval",
        integrationName = "Atlas",
    )

    private val queueState = WatchesUiState(
        loading = false,
        watches = listOf(
            WatchRecordDto(
                id = "w_parcel",
                name = "parcel-ships-from-riverside",
                status = "active",
                request = "A parcel from Riverside Estate ships",
                delivery = "agent-wake",
                disclosure = pendingDisclosure("sub_parcel"),
            ),
            WatchRecordDto(
                id = "w_invoice",
                name = "invoice-from-stellar-sound",
                status = "active",
                firings = 3,
                request = "An invoice from Stellar Sound arrives",
                delivery = "agent-wake",
                disclosure = WatchDisclosureDto(
                    authoredBy = "integration",
                    subscriptionId = "sub_invoice",
                    status = "active",
                    integrationName = "Atlas",
                ),
                instructionsChange = WatchInstructionsChangeRef(id = "change_1"),
            ),
            WatchRecordDto(
                id = "w_review",
                name = "quarterly-review-booked",
                status = "active",
                firings = 1,
                request = "The Q4 budget review is booked",
                label = "Q4 review booked",
                delivery = "omnesis-notify",
            ),
            WatchRecordDto(id = "w_held", name = "a-deadline-passed", status = "paused", firings = 0),
        ),
        pendingApprovals = listOf(
            PrivacySubscriptionApprovalSummary(
                id = "ap_parcel",
                subscriptionId = "sub_parcel",
                integration = atlas,
                interpretedCondition = PrivacyInterpretedCondition(summary = "A parcel from Riverside Estate ships"),
                createdAt = 1_782_000_000_000,
            ),
            PrivacySubscriptionApprovalSummary(
                id = "ap_marathon",
                subscriptionId = "sub_marathon",
                integration = atlas,
                interpretedCondition = PrivacyInterpretedCondition(summary = "The marathon entry form is confirmed"),
                createdAt = 1_782_000_100_000,
            ),
        ),
        requests = listOf(
            WatchAgentRequestDto(
                id = "req_heart",
                watchId = "w_heart",
                condition = "My resting heart rate trends up for a week",
                externalAgent = atlas,
                startedAt = NOW - 42_000,
            ),
            WatchAgentRequestDto(
                id = "req_lease",
                watchId = "w_lease",
                condition = "The lease renewal for 42 Example Street arrives",
                externalAgent = atlas,
                startedAt = NOW - 5_000,
                queuedAhead = 1,
            ),
            WatchAgentRequestDto(
                id = "run_noise",
                status = "refused",
                condition = "Every message from anyone",
                externalAgent = atlas,
                startedAt = NOW - 600_000,
                finishedAt = NOW - 590_000,
                reasons = listOf("It would fire on every message, so it would say nothing."),
            ),
        ),
    )

    @Test fun watchesQueueDark() = capture("watches-queue-dark", dark = true) {
        WatchesContent(state = queueState, onOpenWatch = {}, onRetry = {}, now = NOW)
    }

    @Test fun watchesQueueLight() = capture("watches-queue-light", dark = false) {
        WatchesContent(state = queueState, onOpenWatch = {}, onRetry = {}, now = NOW)
    }

    private fun pendingDetail(approvalId: String?) = WatchDetailUiState(
        loading = false,
        watch = queueState.watches.first(),
        disclosure = pendingDisclosure("sub_parcel"),
        pendingApprovalId = approvalId,
    )

    @Test fun watchDetailAwaitingApprovalDark() = capture("watch-detail-awaiting-approval-dark", dark = true) {
        WatchDetailContent(state = pendingDetail("ap_parcel"), onRetry = {})
    }

    @Test fun watchDetailAwaitingApprovalLight() = capture("watch-detail-awaiting-approval-light", dark = false) {
        WatchDetailContent(state = pendingDetail("ap_parcel"), onRetry = {})
    }

    private val transcript = listOf(
        WatchCompileEntryDto(seq = 1, at = NOW - 40_000, kind = "request", text = "My resting heart rate trends up for a week"),
        WatchCompileEntryDto(seq = 2, at = NOW - 31_000, kind = "thinking", text = "Health rows carry a daily resting rate; compare a 7-day mean with the month before."),
        WatchCompileEntryDto(seq = 3, at = NOW - 22_000, kind = "tool_call", text = "validate_watch"),
        WatchCompileEntryDto(seq = 4, at = NOW - 20_000, kind = "feedback", text = "The window must name its unit."),
        WatchCompileEntryDto(seq = 5, at = NOW - 9_000, kind = "reply", text = "Compares the last 7 days with the 28 before them."),
    )

    private val compilingRequest = queueState.requests.first()

    @Test fun watchCompilingLiveDark() = capture("watch-compiling-live-dark", dark = true) {
        WatchCompilingContent(
            WatchCompilingUiState(
                request = compilingRequest,
                entries = transcript,
                mode = CompileTranscriptMode.LIVE,
                model = "example/compiler-1",
            ),
        )
    }

    /** Waiting for a free compile slot: nothing written yet, and its place in the queue. */
    @Test fun watchCompilingQueuedDark() = capture("watch-compiling-queued-dark", dark = true) {
        WatchCompilingContent(
            WatchCompilingUiState(request = queueState.requests[1], mode = CompileTranscriptMode.LIVE, queuedAhead = 1),
        )
    }

    /** A request that ended without a watch: why, with no transcript. */
    @Test fun watchNotCompiledDark() = capture("watch-not-compiled-dark", dark = true) {
        WatchCompilingContent(
            WatchCompilingUiState(request = queueState.requests[2], mode = CompileTranscriptMode.UNAVAILABLE, ended = true),
        )
    }

    @Test fun watchNotCompiledLight() = capture("watch-not-compiled-light", dark = false) {
        WatchCompilingContent(
            WatchCompilingUiState(request = queueState.requests[2], mode = CompileTranscriptMode.UNAVAILABLE, ended = true),
        )
    }

    @Test fun watchCompilingLiveLight() = capture("watch-compiling-live-light", dark = false) {
        WatchCompilingContent(
            WatchCompilingUiState(request = compilingRequest, entries = transcript, mode = CompileTranscriptMode.LIVE),
        )
    }

    /** A gateway without the live transcript: the request alone, re-read until it settles. */
    @Test fun watchCompilingWithoutTranscriptDark() = capture("watch-compiling-unavailable-dark", dark = true) {
        WatchCompilingContent(WatchCompilingUiState(request = compilingRequest, mode = CompileTranscriptMode.UNAVAILABLE))
    }

    /** A compile seen ending as refused while its page was open: the transcript stays. */
    @Test fun watchCompilingRefusedLight() = capture("watch-compiling-refused-light", dark = false) {
        WatchCompilingContent(
            WatchCompilingUiState(
                request = compilingRequest,
                entries = transcript.take(4),
                mode = CompileTranscriptMode.POLLING,
                done = WatchCompileDoneDto(outcome = "refused"),
                ended = true,
            ),
        )
    }

    private val approvalDetail = PrivacySubscriptionApprovalDetail(
        id = "ap_parcel",
        subscriptionId = "sub_parcel",
        workflowHandle = "workflow-parcel",
        integration = atlas,
        status = "pending",
        interpretedCondition = PrivacyInterpretedCondition(summary = "A parcel from Riverside Estate ships"),
        interpretation = PrivacyInterpretedCondition(summary = "A parcel from Riverside Estate ships"),
        workflowId = "workflow-parcel",
        connection = PrivacySubscriptionConnectionOwner(grantId = "grant-atlas", name = "Atlas"),
        workflow = PrivacySubscriptionWorkflow(id = "workflow-parcel", name = "Parcel tracking", purpose = "Tell the owner when an invented parcel ships."),
        revisionId = "revision-parcel",
        revision = 1,
        createdAt = 1_782_000_000_000,
        expiresAt = 1_783_209_600_000,
        condition = PrivacySubscriptionCondition(description = "a parcel from Riverside Estate ships"),
        reaction = PrivacySubscriptionReaction(instruction = "Tell the owner in one sentence."),
        categories = listOf("documents"),
        policyRevision = "policy-revision-example",
    )

    /** Read again behind what is on screen: the request stays, with no spinner over it. */
    @Test fun watchRequestRefreshingDark() = capture("watch-request-refreshing-dark", dark = true) {
        PrivacySubscriptionApprovalContent(
            state = PrivacySubscriptionApprovalUiState(loading = true, detail = approvalDetail),
            onBack = {},
            onRetry = {},
            onApprove = {},
            onDeny = {},
        )
    }

    @Test fun watchRequestRefreshingLight() = capture("watch-request-refreshing-light", dark = false) {
        PrivacySubscriptionApprovalContent(
            state = PrivacySubscriptionApprovalUiState(loading = true, detail = approvalDetail),
            onBack = {},
            onRetry = {},
            onApprove = {},
            onDeny = {},
        )
    }

    private val decided = approvalDetail.copy(
        status = "approved",
        resolvedAt = 1_782_000_500_000,
        resolvedBy = PrivacySubscriptionResolver.OWNER,
    )

    @Test fun watchRequestAlreadyDecidedDark() = capture("watch-request-decided-dark", dark = true) {
        PrivacySubscriptionApprovalContent(
            state = PrivacySubscriptionApprovalUiState(loading = false, detail = decided),
            onBack = {},
            onRetry = {},
            onApprove = {},
            onDeny = {},
        )
    }

    @Test fun watchRequestAlreadyDecidedLight() = capture("watch-request-decided-light", dark = false) {
        PrivacySubscriptionApprovalContent(
            state = PrivacySubscriptionApprovalUiState(loading = false, detail = decided),
            onBack = {},
            onRetry = {},
            onApprove = {},
            onDeny = {},
        )
    }

    @Test fun watchRequestServiceApprovedLight() = capture("watch-request-service-approved-light", dark = false) {
        serviceDecision("approved")
    }

    @Test fun watchRequestServiceDeniedDark() = capture("watch-request-service-denied-dark", dark = true) {
        serviceDecision("denied")
    }

    @Composable
    private fun serviceDecision(status: String) {
        PrivacySubscriptionApprovalContent(
            state = PrivacySubscriptionApprovalUiState(
                loading = false, detail = decided.copy(status = status, resolvedBy = PrivacySubscriptionResolver.HOOK),
            ),
            onBack = {},
            onRetry = {},
            onApprove = {},
            onDeny = {},
        )
    }

    private val task = PrivacyWatchTaskDestination(
        "w_parcel", "trigger-example", true, "planner", "Planner", "hook-example",
    )
    private val choice = WatchTaskChoice(listOf(WatchAskConnection("reader", "Reader")))

    @Test fun watchTaskLight() = capture("watch-task-light", false) { taskDetail() }
    @Test fun watchTaskDark() = capture("watch-task-dark", true) { taskDetail() }

    @Composable
    private fun taskDetail() {
        val active = pendingDisclosure("sub_parcel").copy(status = "active")
        WatchDetailContent(
            state = WatchDetailUiState(
                loading = false, disclosure = active, task = task, taskChoice = choice,
                watch = queueState.watches.first().copy(disclosure = active, awaitingTaskConfirmation = true),
            ),
            onRetry = {},
        )
    }

    @Test fun watchAuditLight() = capture("watch-audit-scoped-light", false) { watchAudit() }
    @Test fun watchAuditDark() = capture("watch-audit-scoped-dark", true) { watchAudit() }

    @Composable
    private fun watchAudit() {
        val watch = WatchActivityWatch("w_parcel", "A parcel ships")
        PrivacyContent(
            state = PrivacyUiState(
                loading = false, watchesEnabled = true,
                auditWatch = AuditWatch("w_parcel", "sub_parcel", "Parcel shipping"),
                watchActivityLoaded = true, subscriptionApprovalsLoaded = true,
                instructionChanges = listOf(queueState.watches.first().copy(awaitingTaskConfirmation = true)),
                watchActivity = listOf(
                    WatchAgentActivity("sent", NOW, "delivery", watch = watch, status = "delivered"),
                ),
            ),
            onOpenMenu = {}, onOpenExchange = { _, _ -> }, onRetry = {},
            // A heading names its year only outside the current one, so the day is fixed.
            today = { LocalDate.of(2026, 6, 30) },
        )
    }

    @Test fun watchTaskRequestDark() = capture("watch-task-request-dark", true) { combinedDecision() }
    @Test fun watchTaskRequestLight() = capture("watch-task-request-light", false) { combinedDecision() }

    @Composable
    private fun combinedDecision() {
        PrivacySubscriptionApprovalContent(
            state = PrivacySubscriptionApprovalUiState(
                loading = false, detail = approvalDetail.copy(deliverTo = task), taskChoice = choice,
            ),
            onBack = {}, onRetry = {}, onApprove = {}, onDeny = {},
        )
    }

    private companion object {
        const val NOW = 1_782_000_200_000L
    }
}
