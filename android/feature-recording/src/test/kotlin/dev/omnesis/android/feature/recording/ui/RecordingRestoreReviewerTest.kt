// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import dev.omnesis.android.feature.recording.FakeRecordingLibrary
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.feature.recording.RecordingLibraryProvider
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.RecordingRestoreReview
import dev.omnesis.android.transport.http.GatewayStepUpException
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RecordingRestoreReviewerTest {
    private val library = FakeRecordingLibrary()
    private var pairing = "home"
    private val reviewer = RecordingRestoreReviewer(RecordingLibraryProvider { library.access(pairing) })
    private val state get() = reviewer.state.value

    private fun review(paused: Boolean, version: String = "a", model: String? = "local/whisper", pending: Boolean = false) =
        RecordingRestoreReview(paused, pending, keepAudioDays = 7, model, speakers = "local", version)

    private fun answers(vararg reviews: RecordingRestoreReview) = reviews.forEach { library.reviews += { it } }

    @Test fun resumingSendsTheReadVersionAndBelievesOnlyAFreshRead() = runTest {
        answers(review(true), review(false))
        reviewer.refresh()
        assertTrue(state.paused)
        assertFalse("not before the owner agreed", state.canResume)
        reviewer.acknowledge(true)
        reviewer.resume()
        assertEquals(listOf("review", "resume a", "review"), library.calls)
        assertTrue(state.resumed)
        assertFalse(state.paused)
    }

    @Test fun anAcceptedResumeThatChangedNothingIsNotASuccess() = runTest {
        answers(review(true), review(true))
        reviewer.refresh()
        reviewer.acknowledge(true)
        reviewer.resume()
        assertFalse(state.resumed)
        assertFalse(state.acknowledged)
        assertEquals(RecordingText.Words(R.string.recording_restore_unconfirmed), state.failure)
    }

    @Test fun changedChoicesAskAgain() = runTest {
        answers(review(true), review(true, version = "b", model = null, pending = true))
        reviewer.refresh()
        reviewer.acknowledge(true)
        library.refusal = GatewayException.ServerError(409, "changed")
        reviewer.resume()
        assertEquals(RecordingText.Words(R.string.recording_restore_changed), state.failure)
        reviewer.acknowledge(true)
        assertFalse("audio waits and no model is assigned", state.canResume)
    }

    @Test fun leavingThePasskeyPageSaysNothing() = runTest {
        answers(review(true))
        reviewer.refresh()
        reviewer.acknowledge(true)
        library.refusal = GatewayStepUpException(GatewayStepUpException.Reason.CANCELLED)
        reviewer.resume()
        assertNull(state.failure)
        assertTrue(state.paused)
        assertFalse(state.resuming)
    }

    @Test fun aPhoneThatMayNotAskShowsNothing() = runTest {
        library.reviews += { throw GatewayException.Forbidden() }
        reviewer.refresh()
        assertFalse(state.paused)
        assertNull(state.failure)
        // A gateway without the check answers 404.
        reviewer.refresh()
        assertFalse(state.paused)
        assertNull(state.failure)
    }

    @Test fun aReadThatFailsKeepsThePauseButLetsNothingThrough() = runTest {
        answers(review(true))
        reviewer.refresh()
        reviewer.acknowledge(true)
        library.reviews += { throw GatewayException.Network(IOException("offline")) }
        reviewer.refresh()
        assertTrue(state.paused)
        assertFalse(state.canResume)
        assertEquals(RecordingText.Words(R.string.recording_restore_unread), state.failure)
    }

    @Test fun anotherPairingStartsOver() = runTest {
        answers(review(true), review(false))
        reviewer.refresh()
        reviewer.dismissNotice()
        pairing = "studio"
        reviewer.refresh()
        assertFalse(state.paused)
        assertFalse(state.noticeDismissed)
    }
}
