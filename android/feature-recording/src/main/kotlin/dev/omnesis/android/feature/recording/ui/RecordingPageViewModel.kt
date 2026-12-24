// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.feature.recording.RecordingAudioOutput
import dev.omnesis.android.feature.recording.RecordingController
import dev.omnesis.android.feature.recording.RecordingFiles
import dev.omnesis.android.feature.recording.RecordingLibraryProvider
import dev.omnesis.android.feature.recording.RecordingOutbox
import dev.omnesis.android.feature.recording.RecordingPlayer
import dev.omnesis.android.feature.recording.RecordingState
import dev.omnesis.android.feature.recording.RecordingTimeline
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.RecordingLibrary
import dev.omnesis.android.transport.dto.RecordingConversation
import dev.omnesis.android.transport.dto.RecordingDetail
import dev.omnesis.android.transport.dto.RecordingOverview
import dev.omnesis.android.transport.dto.RecordingSuggestion
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class RecordingPageUiState(
    /** Null until read, and when the gateway could not say. */
    val detail: RecordingDetail? = null,
    /** What the calendar suggests, by conversation number; 0 for a recording that was not split. */
    val suggestions: Map<Int, List<RecordingSuggestion>> = emptyMap(),
    /** A title, a suggestion or the deletion is on its way to the gateway; the others wait. */
    val busy: Boolean = false,
    val failure: RecordingText? = null,
    /** This phone is recording it now, so there is nothing to delete yet. */
    val live: Boolean = false,
    val deleted: Boolean = false,
) {
    val recording: RecordingOverview? get() = detail?.recording

    /** The people suggested for a conversation, or for the whole of a recording that was not split. */
    fun people(conversation: Int?): List<RecordingSuggestion> =
        suggestions[conversation ?: 0].orEmpty().filter { it.kind == "person" && it.personId != null && it.name != null }

    /** The calendar's title, for something the owner has not titled. */
    fun title(conversation: RecordingConversation?): RecordingSuggestion? {
        if (conversation?.titled == true) return null
        return suggestions[conversation?.number ?: 0].orEmpty().firstOrNull { it.kind == "title" && it.title != null }
    }

    /** Everyone suggested anywhere in the recording, once. */
    val everyoneSuggested: List<RecordingSuggestion>
        get() = suggestions.keys.sorted().flatMap(::people).distinctBy { it.personId }
}

/**
 * One recording the gateway keeps: its audio while it is kept, its conversations and transcripts,
 * what the calendar suggests about it, and deleting it. Who spoke is [RecordingSpeakersViewModel]'s.
 * A gateway that cannot say these things leaves the page with the speakers alone.
 */
@HiltViewModel
class RecordingPageViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val libraries: RecordingLibraryProvider,
    private val outbox: RecordingOutbox,
    private val files: RecordingFiles,
    private val controller: RecordingController,
    output: RecordingAudioOutput,
) : ViewModel() {
    private val recordingId: String =
        checkNotNull(savedStateHandle[RecordingSpeakersViewModel.ARG_RECORDING_ID]) { "recording id" }

    private val _state = MutableStateFlow(RecordingPageUiState())
    val state: StateFlow<RecordingPageUiState> = _state.asStateFlow()

    val player = RecordingPlayer(viewModelScope, output) { seq ->
        library().chunkAudio(recordingId, seq)
    }

    init {
        viewModelScope.launch {
            controller.state.collect { now ->
                _state.update { it.copy(live = (now as? RecordingState.Active)?.sessionId == recordingId) }
            }
        }
    }

    override fun onCleared() = player.release()

    /** Re-reads the recording; one already showing stays when it cannot be read. */
    fun refresh() {
        viewModelScope.launch { read() }
    }

    private suspend fun read() {
        val detail = quietly { library().detail(recordingId) } ?: return
        _state.update { it.copy(detail = detail) }
        player.update(RecordingTimeline.of(detail))
        readSuggestions()
    }

    /** Suggestions are an extra: none when they cannot be read, or on a gateway that has none to give. */
    private suspend fun readSuggestions() {
        val recording = _state.value.recording ?: return
        val parts = recording.conversations.map<RecordingConversation, Int?> { it.number }.ifEmpty { listOf(null) }
        val found = parts.associate { (it ?: 0) to (quietly { library().suggestions(recordingId, it) }.orEmpty()) }
        _state.update { it.copy(suggestions = found) }
    }

    fun useTitle(suggestion: RecordingSuggestion, conversation: Int?) {
        val title = suggestion.title ?: return
        act(R.string.recording_title_failed) { library ->
            val recording = library.setTitle(recordingId, title, conversation)
            _state.update { s -> s.copy(detail = s.detail?.copy(recording = recording)) }
            readSuggestions()
        }
    }

    fun dismiss(suggestion: RecordingSuggestion) = act(R.string.recording_dismiss_failed) { library ->
        library.dismissSuggestion(recordingId, suggestion.key)
        readSuggestions()
    }

    /** Delete the recording on the gateway, and the copy this phone may still hold. */
    fun delete() {
        if (_state.value.live) return
        player.pause()
        act(R.string.recording_delete_failed) { library ->
            try {
                library.delete(recordingId)
            } catch (_: GatewayException.NotFound) {
                // Deleted somewhere else already.
            }
            outbox.remove(recordingId)
            withContext(Dispatchers.IO) { files.sessionDir(recordingId).deleteRecursively() }
            _state.update { it.copy(deleted = true) }
        }
    }

    private fun library(): RecordingLibrary = libraries.current()?.library ?: throw GatewayException.Unauthorized()

    private fun act(fallback: Int, work: suspend (RecordingLibrary) -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, failure = null) }
        viewModelScope.launch {
            val failure = try {
                work(library())
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                recordingFailure(e, fallback)
            }
            _state.update { it.copy(busy = false, failure = failure) }
        }
    }

    private suspend fun <T> quietly(read: suspend () -> T): T? = try {
        read()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
}
