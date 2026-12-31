// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.PrivacyWatchInstructions
import dev.omnesis.android.transport.dto.WatchInstructionsChange
import dev.omnesis.android.transport.dto.WatchInstructionsDecision
import dev.omnesis.android.transport.dto.WatchInstructionsState
import dev.omnesis.android.transport.http.GatewayStepUpException
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Settling an owner's decision on an instruction change. Mirrors the iOS reconcile tests. */
class WatchInstructionChangeTest {
    private fun waiting(id: String) = WatchInstructionsState(
        current = PrivacyWatchInstructions("Remind me before it is due.", null),
        change = WatchInstructionsChange(id, PrivacyWatchInstructions("File it under Bills.", null), null),
    )

    @Test fun `a change that moved while it was read says what happened`() {
        val shown = WatchInstructionChangeUi(waiting("change-1"))
        assertNull(shown.reading(waiting("change-1")).message)
        val replaced = shown.reading(waiting("change-2"))
        assertEquals(WatchInstructionsNotice.Superseded, replaced.message)
        assertEquals("change-2", replaced.state.change?.id)
        assertEquals(WatchInstructionsNotice.AlreadyDecided, shown.reading(settled).message)
        val decided = WatchInstructionChangeUi(settled, decided = WatchInstructionsDecision.APPROVE)
        assertEquals(WatchInstructionsDecision.APPROVE, decided.reading(settled).decided)
        val asked = decided.reading(waiting("change-3"))
        assertNull(asked.decided)
        assertNull(asked.message)
    }

    @Test fun `instructions that could not be read stay visible until they are`() {
        val unread = WatchInstructionChangeUi(WatchInstructionsState(null, null), unread = true)
        assertTrue(unread.visible)
        assertFalse(unread.reading(settled).visible)
    }

    private val settled = WatchInstructionsState(PrivacyWatchInstructions("File it under Bills.", null), null)

    @Test fun `a decision the gateway took is decided without a reread`() = runTest {
        val outcome = decideWatchInstructionsAndReconcile(
            changeId = "change-1",
            decide = { settled },
            reload = { fail("no reload after success"); settled },
        )
        assertEquals(WatchInstructionsDecisionOutcome.Decided(settled), outcome)
    }

    @Test fun `a change that no longer waits is superseded with what waits now`() = runTest {
        val newer = waiting("change-2")
        val outcome = decideWatchInstructionsAndReconcile(
            changeId = "change-1",
            decide = { throw GatewayException.NotFound("That change no longer waits") },
            reload = { newer },
        )
        assertEquals(WatchInstructionsDecisionOutcome.Superseded(newer), outcome)
    }

    @Test fun `a lost response for a change now gone reads as decided`() = runTest {
        val outcome = decideWatchInstructionsAndReconcile(
            changeId = "change-1",
            decide = { throw GatewayException.Network(IOException("reset")) },
            reload = { settled },
        )
        assertEquals(WatchInstructionsDecisionOutcome.Decided(settled), outcome)
    }

    @Test fun `a failure with the change still waiting keeps the error`() = runTest {
        val still = waiting("change-1")
        val outcome = decideWatchInstructionsAndReconcile(
            changeId = "change-1",
            decide = { throw GatewayException.ServerError(500, "boom") },
            reload = { still },
        )
        assertTrue(outcome is WatchInstructionsDecisionOutcome.Failed)
        assertEquals(still, (outcome as WatchInstructionsDecisionOutcome.Failed).latest)
    }

    @Test fun `a failure nothing could reread keeps the error`() = runTest {
        val outcome = decideWatchInstructionsAndReconcile(
            changeId = "change-1",
            decide = { throw GatewayException.Network(IOException("offline")) },
            reload = { throw GatewayException.Network(IOException("offline")) },
        )
        assertNull((outcome as WatchInstructionsDecisionOutcome.Failed).latest)
    }

    @Test fun `a plain refusal turns the card read-only but a passkey refusal does not`() {
        assertTrue(watchInstructionsDecidedOnlyInPortal(GatewayException.Forbidden("portal session required")))
        assertFalse(watchInstructionsDecidedOnlyInPortal(GatewayException.Forbidden("locked", "STEP_UP_UNAVAILABLE")))
        assertFalse(watchInstructionsDecidedOnlyInPortal(GatewayException.ServerError(500, "boom")))
    }

    @Test fun `the portal link opens the watch's page and carries no credential`() {
        assertEquals(
            "https://gateway.example.test:17600/portal/watches/w%20invoice%2F1",
            watchPortalUrl("https://gateway.example.test:17600/", "w invoice/1"),
        )
        assertEquals(
            "https://gateway.example.test:17600/portal/watches/w-1",
            watchPortalUrl("https://gateway.example.test:17600/?token=omn_secret", "w-1"),
        )
    }

    @Test fun `a status not read yet offers the decision and only an older gateway withdraws it`() {
        assertTrue(watchInstructionsDecidable(null))
        assertTrue(watchInstructionsDecidable(true))
        assertFalse(watchInstructionsDecidable(false))
    }

    @Test fun `what a failed decision says`() {
        assertNull(watchInstructionsFailure(GatewayStepUpException(GatewayStepUpException.Reason.CANCELLED)))
        assertEquals(
            WatchInstructionsNotice.Guidance(
                "Security lock is on. This change can only be made on the computer running Omnesis right now.",
            ),
            watchInstructionsFailure(GatewayException.Forbidden("locked", "STEP_UP_UNAVAILABLE")),
        )
        assertEquals(
            WatchInstructionsNotice.NotSaved,
            watchInstructionsFailure(GatewayException.ServerError(500, "boom")),
        )
    }

    @Test fun `the card shows while a change waits or a decision has something to say`() {
        assertTrue(WatchInstructionChangeUi(waiting("c")).visible)
        assertFalse(WatchInstructionChangeUi(settled).visible)
        assertTrue(WatchInstructionChangeUi(settled, decided = WatchInstructionsDecision.KEEP).visible)
        assertEquals(R.string.watch_instruction_change_approve_passkey, watchInstructionsApproveLabel(stepUpRequired = true))
        assertEquals(R.string.watch_instruction_change_approve, watchInstructionsApproveLabel(stepUpRequired = false))
    }
}
