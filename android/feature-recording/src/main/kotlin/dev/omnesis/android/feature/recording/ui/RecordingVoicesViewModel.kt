// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.feature.recording.RecordingLibraryAccess
import dev.omnesis.android.feature.recording.RecordingLibraryProvider
import dev.omnesis.android.feature.recording.RecordingSessionProvider
import dev.omnesis.android.feature.recording.VoiceClipRecorder
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.VoiceClip
import dev.omnesis.android.transport.dto.DEFAULT_VOICE_SPEECH_MS
import dev.omnesis.android.transport.dto.KnownVoice
import dev.omnesis.android.transport.dto.KnownVoicesStatus
import dev.omnesis.android.transport.dto.NewParticipant
import dev.omnesis.android.transport.dto.PersonSummary
import dev.omnesis.android.transport.dto.SelfVoiceProfile
import dev.omnesis.android.transport.dto.SelfVoiceStatus
import dev.omnesis.android.transport.dto.SpeakerMapping
import dev.omnesis.android.transport.dto.displayName
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Whose voice is being enrolled. */
sealed interface VoiceEnrolment {
    data object Mine : VoiceEnrolment

    /** Someone else, or [voiceId]'s owner reading again. */
    data class Other(val who: NewParticipant, val name: String?, val voiceId: String? = null) : VoiceEnrolment
}

/** A voice the owner is about to delete. */
sealed interface VoiceDeletion {
    /** The one enrolled on this phone. */
    data object Mine : VoiceDeletion

    /** The owner's, enrolled on another device or in the web portal. */
    data class Elsewhere(val profile: SelfVoiceProfile) : VoiceDeletion
    data class Known(val voice: KnownVoice) : VoiceDeletion
}

data class RecordingVoicesUiState(
    /** Null while unread, and where the gateway has none to offer. */
    val mine: SelfVoiceStatus? = null,
    val known: KnownVoicesStatus? = null,
    val thisDevice: String? = null,
    val loaded: Boolean = false,
    val busy: Boolean = false,
    val failure: RecordingText? = null,
    /** The passage page, for whose voice. */
    val enrolling: VoiceEnrolment? = null,
    /** When the clip being recorded started, on the wall clock. */
    val recordingSince: Long? = null,
    /** The microphone was refused; the phone's settings hold the switch. */
    val micDenied: Boolean = false,
    val picker: PersonPickerState? = null,
) {
    /** Whether there is anything to manage: the gateway names speakers by voice. */
    val offered: Boolean get() = mine != null || known != null

    /** Voices of the owner's this phone did not enrol. */
    val elsewhere: List<SelfVoiceProfile>
        get() = mine?.profiles.orEmpty().filter { it.deviceId == null || it.deviceId != thisDevice }

    val minSpeechSeconds: Int
        get() = ((if (enrolling is VoiceEnrolment.Other) known?.minSpeechMs else mine?.minSpeechMs) ?: DEFAULT_VOICE_SPEECH_MS)
            .let { ((it + 500) / 1000).toInt() }
}

/** The voices the gateway names on its own in new recordings: the owner's, and those of people they record often. */
@HiltViewModel
class RecordingVoicesViewModel @Inject constructor(
    private val libraries: RecordingLibraryProvider,
    private val sessions: RecordingSessionProvider,
    private val recorder: VoiceClipRecorder,
) : ViewModel() {
    private val _state = MutableStateFlow(RecordingVoicesUiState())
    val state: StateFlow<RecordingVoicesUiState> = _state.asStateFlow()
    private var search: Job? = null

    init {
        refresh()
    }

    override fun onCleared() = recorder.cancel()

    fun refresh() {
        viewModelScope.launch { load() }
    }

    /** Each half is read on its own: a gateway that offers neither shows no voices at all. */
    private suspend fun load() {
        val access = libraries.current()
        coroutineScope {
            val mine = async { quietly { access?.library?.selfVoice() } }
            val known = async { quietly { access?.library?.knownVoices() } }
            val (selfVoice, knownVoices) = mine.await() to known.await()
            _state.update {
                it.copy(
                    mine = selfVoice?.takeIf { status -> status.setting == MATCH },
                    known = knownVoices?.takeIf { status -> status.setting == MATCH },
                    thisDevice = access?.deviceId,
                    loaded = true,
                )
            }
        }
    }

    // Enrolling

    fun enrol(enrolment: VoiceEnrolment) {
        _state.update { it.copy(enrolling = enrolment, failure = null, micDenied = false, picker = null) }
    }

    fun closeEnrolment() {
        if (_state.value.busy) return
        recorder.cancel()
        _state.update { it.copy(enrolling = null, recordingSince = null, failure = null, micDenied = false) }
    }

    fun onMicPermission(granted: Boolean) {
        _state.update { it.copy(micDenied = !granted, failure = null) }
        if (!granted || _state.value.enrolling == null || _state.value.recordingSince != null) return
        if (recorder.start(::interrupted)) {
            _state.update { it.copy(recordingSince = System.currentTimeMillis()) }
        } else {
            _state.update { it.copy(failure = RecordingText.Words(R.string.recording_voice_mic_failed)) }
        }
    }

    /** A call, another app or leaving the page took the microphone: the reading is not whole. */
    fun interrupted() {
        if (_state.value.recordingSince == null) return
        recorder.cancel()
        _state.update {
            it.copy(recordingSince = null, failure = RecordingText.Words(R.string.recording_voice_interrupted))
        }
    }

    fun stopAndSend() {
        if (_state.value.recordingSince == null) return
        val clip = recorder.finish()
        _state.update { it.copy(recordingSince = null) }
        if (clip == null) report(R.string.recording_voice_mic_failed) else send(clip)
    }

    /** Enrol from a file the owner picked; null when it could not be read. */
    fun sendPicked(clip: VoiceClip?) = when {
        clip == null || clip.audio.isEmpty() -> report(R.string.recording_voice_file_unreadable)
        clip.audio.size > MAX_CLIP_BYTES -> report(R.string.recording_voice_file_too_large)
        else -> send(clip)
    }

    private fun report(message: Int) = _state.update { it.copy(failure = RecordingText.Words(message)) }

    private fun send(clip: VoiceClip) {
        val enrolment = _state.value.enrolling ?: return
        act(R.string.recording_voice_enrol_failed) { access ->
            when (enrolment) {
                VoiceEnrolment.Mine -> {
                    val status = access.library.enrolSelfVoice(clip)
                    _state.update { it.copy(mine = status, enrolling = null) }
                }
                is VoiceEnrolment.Other -> {
                    val voice = access.library.enrolKnownVoice(clip, enrolment.who, enrolment.voiceId)
                    _state.update { s ->
                        s.copy(
                            known = s.known?.let { it.copy(voices = it.voices.filterNot { v -> v.id == voice.id } + voice) },
                            enrolling = null,
                        )
                    }
                }
            }
        }
    }

    // Deleting

    fun delete(deletion: VoiceDeletion) = act(R.string.recording_voice_delete_failed) { access ->
        when (deletion) {
            VoiceDeletion.Mine -> access.library.deleteSelfVoice()
            is VoiceDeletion.Elsewhere -> access.library.deleteSelfVoice(deletion.profile.deviceId ?: NO_DEVICE)
            is VoiceDeletion.Known -> try {
                access.library.deleteKnownVoice(deletion.voice.id)
            } catch (_: GatewayException.NotFound) {
                // Deleted somewhere else already.
            }
        }
        load()
    }

    // Choosing whose voice it is

    fun openPicker() {
        _state.update { it.copy(picker = PersonPickerState(speaker = RecordingSpeakersViewModel.NEW_VOICE), failure = null) }
        searchPeople("", debounce = false)
    }

    fun closePicker() {
        search?.cancel()
        _state.update { it.copy(picker = null) }
    }

    fun onPickerQuery(query: String) {
        _state.update { s -> s.copy(picker = s.picker?.copy(query = query, searching = true, failed = false)) }
        searchPeople(query, debounce = true)
    }

    fun choosePerson(person: PersonSummary) =
        enrol(VoiceEnrolment.Other(NewParticipant.Person(person.id), person.displayName))

    /** Someone who is not among the people Omnesis knows. */
    fun chooseName(raw: String) {
        val name = raw.trim().take(SpeakerMapping.MAX_NAME_LENGTH)
        if (name.isNotEmpty()) enrol(VoiceEnrolment.Other(NewParticipant.Name(name), name))
    }

    private fun searchPeople(query: String, debounce: Boolean) {
        search?.cancel()
        search = viewModelScope.launch {
            if (debounce) delay(RecordingSpeakersViewModel.SEARCH_DEBOUNCE_MS)
            val results = quietly {
                sessions.gateway()?.searchPeople(query.trim(), RecordingSpeakersViewModel.SEARCH_LIMIT)?.filterNot { it.isSelf }
            }
            _state.update { s ->
                s.copy(
                    picker = s.picker?.let {
                        it.copy(results = results ?: it.results, searching = false, failed = results == null)
                    },
                )
            }
        }
    }

    private fun act(fallback: Int, work: suspend (RecordingLibraryAccess) -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, failure = null) }
        viewModelScope.launch {
            val failure = try {
                work(libraries.current() ?: throw GatewayException.Unauthorized())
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

    companion object {
        /** The gateway's own limit on a clip. */
        const val MAX_CLIP_BYTES = 10 * 1024 * 1024
        private const val MATCH = "match"

        /** Names the voice enrolled with no device, in the web portal. */
        private const val NO_DEVICE = "none"
    }
}
