// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.feature.recording.RecordingLibraryAccess
import dev.omnesis.android.feature.recording.RecordingLibraryProvider
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.RecordingRestoreReview
import dev.omnesis.android.transport.http.GatewayStepUpException
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

data class RecordingRestoreUiState(
    val review: RecordingRestoreReview? = null,
    /** [review] is what the gateway answered last, not something read earlier. */
    val verified: Boolean = false,
    val checking: Boolean = false,
    val resuming: Boolean = false,
    /** The pause ended while the page watched. */
    val resumed: Boolean = false,
    /** The owner said they read these choices; another set of choices asks again. */
    val acknowledged: Boolean = false,
    val failure: RecordingText? = null,
    /** The notice was put away until the app starts again. */
    val noticeDismissed: Boolean = false,
) {
    val paused: Boolean get() = review?.reviewRequired == true
    val canResume: Boolean
        get() = verified && paused && acknowledged && review?.needsModel == false && !resuming && !checking
}

/**
 * Whether automatic work on recordings from a restored backup waits for the owner, and letting it
 * go on. One for the whole app: the notice and the page show the same answer.
 *
 * The pause protects saved audio, so nothing is claimed that was not read: after resuming, only a
 * fresh read that says the pause is gone counts.
 */
@Singleton
class RecordingRestoreReviewer @Inject constructor(private val libraries: RecordingLibraryProvider) {
    private val _state = MutableStateFlow(RecordingRestoreUiState())
    val state: StateFlow<RecordingRestoreUiState> = _state.asStateFlow()

    private var pairing: String? = null
    private var reads = 0

    /** Reads the pause. A phone that may not ask, and a gateway without the check, answer nothing to show. */
    suspend fun refresh() {
        if (_state.value.resuming) return
        val access = current() ?: return
        read(access)
    }

    fun acknowledge(value: Boolean) = _state.update { it.copy(acknowledged = value && it.verified) }

    fun dismissNotice() = _state.update { it.copy(noticeDismissed = true) }

    suspend fun resume() {
        val version = _state.value.takeIf { it.canResume }?.review?.version ?: return
        val access = current() ?: return
        _state.update { it.copy(resuming = true, failure = null, acknowledged = false) }
        try {
            val refusal = try {
                access.library.resumeRestored(version, access.confirm)
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                e
            }
            if ((refusal as? GatewayStepUpException)?.reason == GatewayStepUpException.Reason.CANCELLED) return
            if (read(access)?.reviewRequired == false) {
                _state.update { it.copy(resumed = true) }
                return
            }
            _state.update { it.copy(failure = explain(refusal)) }
        } finally {
            _state.update { it.copy(resuming = false) }
        }
    }

    private fun explain(refusal: Exception?): RecordingText? = when {
        refusal is GatewayException.ServerError && refusal.status == 409 ->
            RecordingText.Words(R.string.recording_restore_changed)
        refusal != null && (refusal is GatewayStepUpException || refusal is GatewayException.Forbidden) ->
            recordingFailure(refusal, R.string.recording_restore_unconfirmed)
        else -> RecordingText.Words(R.string.recording_restore_unconfirmed)
    }

    /** The live pairing; what was read through another one is dropped. */
    private fun current(): RecordingLibraryAccess? {
        val access = libraries.current()
        if (access?.pairing != pairing) {
            pairing = access?.pairing
            reads += 1
            _state.value = RecordingRestoreUiState()
        }
        return access
    }

    private suspend fun read(access: RecordingLibraryAccess): RecordingRestoreReview? {
        val mine = ++reads
        _state.update { it.copy(checking = true) }
        try {
            val next = access.library.restoreReview()
            if (reads != mine) return null
            _state.update {
                it.copy(
                    review = next,
                    verified = true,
                    failure = null,
                    acknowledged = it.acknowledged && next.version == it.review?.version,
                )
            }
            return next
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (reads != mine) return null
            val refused = e is GatewayException.Unauthorized || e is GatewayException.Forbidden || e is GatewayException.NotFound
            _state.update {
                it.copy(
                    review = if (refused) null else it.review,
                    verified = false,
                    acknowledged = false,
                    failure = if (!refused && (it.paused || it.resumed)) {
                        RecordingText.Words(R.string.recording_restore_unread)
                    } else {
                        it.failure
                    },
                )
            }
            return null
        } finally {
            if (reads == mine) _state.update { it.copy(checking = false) }
        }
    }
}
