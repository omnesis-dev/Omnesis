// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.capture

import android.os.Build
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.notes.CaptureOutcome
import dev.omnesis.android.notes.NotesRepository
import dev.omnesis.android.notes.VoiceNoteAudio
import dev.omnesis.android.ui.common.classifyGatewayError
import dev.omnesis.android.voice.SpeechReadiness
import dev.omnesis.android.voice.SpeechWarmUp
import dev.omnesis.android.voice.VoiceNoteSession
import dev.omnesis.android.voice.VoiceNoteSessions
import dev.omnesis.android.voice.audioLevel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * Drives the "Tell Omnesis" capture screen, saving via [NotesRepository] — straight
 * to the gateway when reachable, into the durable offline queue otherwise. The surface
 * slug rides in on the nav route so tile / shortcut / in-app launches are
 * distinguishable on the gateway.
 *
 * Two kinds of note:
 *
 * - **Dictated on the phone** (the gateway does not transcribe voice notes): dictation
 *   streams the recognizer's words into the editable text as they are heard.
 * - **Voice note** (it does — [VoiceNoteSessions] starts a recording): the screen shows
 *   the recording, never the words. The recognizer still listens to a copy of the audio,
 *   out of sight, and its transcript goes with the note only to stand in if the gateway
 *   cannot transcribe it. Saving sends the note at once; the gateway's transcript
 *   replaces the text later. Discarding the recording turns the screen into a typed note.
 */
@HiltViewModel
class CaptureViewModel @Inject constructor(
    private val transcriber: SpeechTranscriber,
    private val repository: NotesRepository,
    private val voiceNotes: VoiceNoteSessions,
    private val savedStateHandle: SavedStateHandle,
    private val routing: CaptureRouting? = null,
    private val speechReadiness: SpeechReadiness = SpeechReadiness {},
) : ViewModel() {

    private val surface: String = savedStateHandle.get<String>("surface") ?: CaptureSurface.APP

    private val _state = MutableStateFlow(CaptureUiState(unified = CaptureSurface.unified(surface)))
    val state: StateFlow<CaptureUiState> = _state.asStateFlow()

    /** Presentation survives Activity recreation, so browsing never restarts capture. */
    val historyOpen: StateFlow<Boolean> = savedStateHandle.getStateFlow("historyOpen", false)

    fun openHistory() {
        savedStateHandle["historyOpen"] = true
        stopListening()
    }

    fun closeHistory() {
        savedStateHandle["historyOpen"] = false
    }

    /**
     * Started with the model, so the wait overlaps the screen's own start-up. A capture
     * opened from the tile or a shortcut right after a cold start holds its first
     * dictation for it, and so becomes a gateway voice note with vocabulary hints rather
     * than race the first status read.
     */
    private val speechWarmUp = SpeechWarmUp(viewModelScope, speechReadiness, transcriber::prepare)

    /** A [startListening] held back until [speechWarmUp] ends. */
    private var deferredListening: Job? = null

    init {
        if (CaptureSurface.unified(surface)) {
            viewModelScope.launch {
                val active = try {
                    routing?.active?.invoke() == true
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    false
                }
                _state.update { it.copy(automaticRouting = active) }
            }
        }
    }

    /** True while the user wants the mic hot — recognition sessions auto-restart until this drops. */
    private var wantListening = false

    /**
     * Consecutive sessions that ended on a recognizer fault. Faults end a
     * session immediately, so retrying without a bound spins the mic at full
     * speed; past [MAX_CONSECUTIVE_FAULTS] the recognizer is treated as unusable
     * rather than retried forever. Ordinary silence never counts here.
     */
    private var consecutiveFaults = 0

    /** The recording of the voice note this capture is, if it is one. */
    private var voiceNote: VoiceNoteSession? = null

    /** Finished external capture stays owned here until Ask succeeds or Tell takes it. */
    private var pendingAudio: VoiceNoteAudio? = null

    /** A captured unknown owner is distinct from a fresh draft: it must never be adopted. */
    private data class DraftOwner(val key: String?)
    private var draftOwner: DraftOwner? = null

    /** Called before the permission prompt or asynchronous speech warm-up. */
    fun prepareMicrophoneCapture() {
        if (draftOwner == null) draftOwner = DraftOwner(repository.currentOwnerKey())
    }

    private fun ownerForCapture(audio: VoiceNoteAudio? = null): String? = when {
        draftOwner != null -> draftOwner?.key
        audio != null -> audio.ownerKey
        else -> repository.currentOwnerKey()
    }

    /** The recognizer's transcript of the voice note: sent with it, never shown. */
    private var hiddenTranscript = ""
    private var hiddenPartial = ""

    /** The recognizer produced words from the recording, so it does take the shared audio. */
    private var recognizerHeardRecording = false

    /** The recognizer cannot run on the recording; the voice note carries on without it. */
    private var recognizerGaveUp = false

    /** The recording was taken from this visit once; later dictation stays on the phone. */
    private var voiceNotesUnusable = false

    /**
     * Completing a task with a note rather than saving one ("Done + note" in Tasks), or accepting a suggestion with one: the words
     * stay on the phone — the note is the completion's, not a voice note for the gateway — and
     * Save hands them over as [CaptureUiState.completionNote] instead of sending them.
     */
    private var completingTask = false
    private var taskContext: TaskNoteContext? = null

    fun beginTaskNote(context: TaskNoteContext) {
        release()
        prepareMicrophoneCapture()
        taskContext = context
        voiceNotesUnusable = true
        _state.value = CaptureUiState(text = context.initialText, taskContext = context)
    }

    fun endTaskNote() {
        release()
        taskContext = null
        voiceNotesUnusable = false
        _state.value = CaptureUiState()
    }

    /** Start afresh as the note of a task's completion. */
    fun beginTaskCompletion() {
        release()
        prepareMicrophoneCapture()
        completingTask = true
        voiceNotesUnusable = true
        consecutiveFaults = 0
        _state.value = CaptureUiState()
    }

    /** The completion capture closed: the microphone goes and nothing carries over. */
    fun endTaskCompletion() {
        release()
        completingTask = false
        voiceNotesUnusable = false
        _state.value = CaptureUiState()
    }

    /** The completion went through (null) or was refused with [error]; the words stay on a refusal. */
    fun completionFinished(error: String?) {
        _state.update {
            it.copy(
                completionNote = null,
                save = if (error == null) SaveState.Done() else SaveState.Failed(error),
            )
        }
    }

    /** Called once the RECORD_AUDIO permission state is known (on open, or after the runtime prompt). */
    fun onMicPermission(granted: Boolean) {
        if (historyOpen.value) return
        if (!granted) {
            _state.update { it.copy(speech = SpeechState.DENIED) }
            return
        }
        startListening()
    }

    fun startListening() {
        prepareMicrophoneCapture()
        if (draftOwner?.key != repository.currentOwnerKey()) {
            _state.update { it.copy(speech = SpeechState.IDLE, save = SaveState.Failed(
                "Pairing changed. Save these words for the original pairing or discard them to start again.",
            )) }
            return
        }
        transcriber.setPurpose("dictation")
        if (_state.value.save !is SaveState.Idle) return
        if (pendingAudio != null) return
        if (speechWarmUp.isActive) {
            holdListening()
            return
        }
        val existing = voiceNote
        if (existing != null) {
            recordMore(existing)
            return
        }
        // A new voice note only on a blank screen: typed words are a typed note.
        val fresh = if (!voiceNotesUnusable && _state.value.textWithPartial().isBlank()) voiceNotes.begin() else null
        if (fresh != null) {
            startVoiceNote(fresh)
            return
        }
        if (!transcriber.isAvailable()) {
            _state.update { it.copy(speech = SpeechState.UNAVAILABLE) }
            return
        }
        wantListening = true
        consecutiveFaults = 0
        // Commit any uncommitted partial first: start() cancels a still-stopping
        // recognizer, so its final result never arrives, and the new session's
        // first partial would otherwise replace the words on screen.
        _state.update { it.copy(text = it.textWithPartial(), partialText = "", speech = SpeechState.LISTENING) }
        transcriber.start(visibleListener)
    }

    /**
     * Shows that dictation is about to start and starts it once the warm-up is over,
     * unless the person stopped it, typed, or left the screen meanwhile: anything that
     * takes the screen out of [SpeechState.PREPARING] calls the start off.
     */
    private fun holdListening() {
        _state.update { it.copy(speech = SpeechState.PREPARING) }
        if (deferredListening?.isActive == true) return
        deferredListening = viewModelScope.launch {
            speechWarmUp.join()
            deferredListening = null
            if (_state.value.speech != SpeechState.PREPARING) return@launch
            _state.update { it.copy(speech = SpeechState.IDLE) }
            startListening()
        }
    }

    fun stopListening() {
        wantListening = false
        val recording = voiceNote
        if (recording != null) {
            recording.pause()
            // The recognizer finishes the words it already has, out of sight.
            if (!recognizerGaveUp) transcriber.stop()
            _state.update {
                it.copy(speech = SpeechState.IDLE, voiceNote = it.voiceNote?.copy(recording = false, level = 0f))
            }
            return
        }
        // The partial stays uncommitted: the recognizer still delivers the
        // utterance's final result after stop(), and onFinal replaces it —
        // committing here would double the words.
        transcriber.stop()
        _state.update { it.copy(speech = it.speech.demotedToIdle()) }
    }

    /**
     * Throws the voice note away and leaves a blank typed note. The recording and its
     * hidden transcript are deleted with it.
     */
    fun discardVoiceNote() {
        val pending = pendingAudio
        if (pending != null) {
            pending.file.delete()
            pendingAudio = null
            draftOwner = null
            _state.update { it.copy(text = "", partialText = "", speech = SpeechState.IDLE, voiceNote = null) }
            return
        }
        val recording = voiceNote ?: return
        wantListening = false
        transcriber.cancel()
        recording.discard()
        draftOwner = null
        voiceNote = null
        resetHiddenTranscript()
        _state.update { it.copy(text = "", partialText = "", speech = SpeechState.IDLE, voiceNote = null) }
    }

    /** Keyboard edits take over: the mic stops so recognition can't fight the user's typing. */
    fun onTextEdited(text: String) {
        // A voice note has no editable text; the screen offers no field while one exists.
        if (voiceNote != null) return
        if (text.isBlank()) draftOwner = null else prepareMicrophoneCapture()
        if (wantListening) {
            wantListening = false
            transcriber.cancel()
        }
        _state.update { it.copy(text = text, partialText = "", speech = it.speech.demotedToIdle()) }
    }

    fun save() {
        val current = _state.value
        if (current.save is SaveState.Saving) return
        val pending = pendingAudio
        if (pending != null) {
            pendingAudio = null
            _state.update { it.copy(save = SaveState.Saving) }
            send(current.textWithPartial().trim(), pending)
            return
        }
        val recording = voiceNote
        if (recording != null) {
            saveVoiceNote(recording)
            return
        }
        val text = current.textWithPartial().trim()
        if (text.isEmpty() || taskContext?.hasInstruction(text) == false) return
        if (wantListening) {
            wantListening = false
            // The displayed text (committed + partial) is the note being saved;
            // cancel so a late final result can't mutate it mid-save.
            transcriber.cancel()
        }
        _state.update {
            it.copy(
                text = text,
                partialText = "",
                speech = it.speech.demotedToIdle(),
                save = SaveState.Saving,
                completionNote = CaptureQuestion(text, ownerForCapture()).takeIf { completingTask },
            )
        }
        if (!completingTask) send(text, null)
    }

    /** A manual Ask always hands off to a fresh ordinary chat, preserving the dictated words. */
    fun ask() {
        val current = _state.value
        if (current.save is SaveState.Saving || current.questionToAsk != null) return
        if (voiceNote == null && pendingAudio == null) {
            val text = current.textWithPartial().trim()
            if (text.isEmpty()) return
            if (draftOwner != null && draftOwner?.key != repository.currentOwnerKey()) {
                _state.update { it.copy(save = SaveState.Failed("Pairing changed. Choose Tell to keep these words for their original pairing.")) }
                return
            }
            wantListening = false
            transcriber.cancel()
            _state.update { it.copy(text = text, partialText = "", speech = SpeechState.IDLE, questionToAsk = CaptureQuestion(text, ownerForCapture())) }
        } else routeOrAsk(automatic = false)
    }

    /** Automatic routing is advisory: an unavailable classifier returns control to Ask/Tell. */
    fun sendRouted() {
        if (!_state.value.automaticRouting) return
        routeOrAsk(automatic = true)
    }

    private fun routeOrAsk(automatic: Boolean) {
        val current = _state.value
        if (current.save is SaveState.Saving) return
        if (voiceNote == null && pendingAudio == null && current.textWithPartial().isBlank()) return
        wantListening = false
        transcriber.cancel()
        voiceNote?.let { recording ->
            pendingAudio = recording.finish()
            voiceNote = null
            val fallback = joinUtterances(hiddenTranscript, hiddenPartial).trim()
            resetHiddenTranscript()
            _state.update {
                it.copy(
                    text = fallback,
                    partialText = "",
                    voiceNote = it.voiceNote?.copy(recording = false, canResume = false, level = 0f)
                        ?.takeIf { pendingAudio != null },
                )
            }
        }
        _state.update {
            it.copy(text = it.textWithPartial(), partialText = "", speech = SpeechState.IDLE, save = SaveState.Saving)
        }
        val captureOwner = ownerForCapture(pendingAudio)
        viewModelScope.launch {
            try {
                val audio = pendingAudio
                val transcript = if (audio != null) {
                    check(captureOwner != null && audio.ownerKey == captureOwner) { "Capture owner changed" }
                    try {
                        routing?.transcribe?.invoke(audio)?.trim()
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (error: Exception) {
                        // An explicit Ask may use the phone's stand-in words if gateway dictation is down.
                        if (automatic || _state.value.text.isBlank()) throw error
                        null
                    }
                } else null
                val text = (transcript?.takeIf { it.isNotBlank() } ?: _state.value.text).trim()
                check(text.isNotBlank()) { "No transcript available" }
                _state.update { it.copy(text = text) }
                when (if (automatic) routing?.routeForOwner?.invoke(text, captureOwner) else "ask") {
                    "ask" -> {
                        check(captureOwner != null && repository.currentOwnerKey() == captureOwner) { "Pairing changed" }
                        _state.update { it.copy(save = SaveState.Idle, questionToAsk = CaptureQuestion(text, captureOwner)) }
                    }
                    "note" -> {
                        // The gateway already transcribed this recording; save that text once.
                        pendingAudio?.file?.delete()
                        pendingAudio = null
                        _state.update { it.copy(save = SaveState.Idle, voiceNote = null) }
                        send(text, null, captureOwner)
                    }
                    else -> error("Unknown capture route")
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                _state.update {
                    it.copy(automaticRouting = false, save = SaveState.Failed(
                        "Couldn’t prepare your words automatically. Try Ask again or choose Tell to save the note.",
                    ))
                }
            }
        }
    }

    /** Check deferred completion at invocation; its adapter binds the actual operation too. */
    suspend fun saveCompletion(question: CaptureQuestion, completion: TaskCompletionCapture): String? {
        if (question.ownerKey == null || question.ownerKey != repository.currentOwnerKey())
            return "Pairing changed. Your words remain here; restore their original pairing to save them."
        return completion.saveForOwner(question.text, question.ownerKey)
    }

    /** Navigation admits the exact capture owner before any audio can be released. */
    fun completeAskHandoff(question: CaptureQuestion, accepted: Boolean) {
        if (_state.value.questionToAsk != question) return
        if (accepted) {
            pendingAudio?.file?.delete()
            pendingAudio = null
            _state.update { it.copy(questionToAsk = null, voiceNote = null) }
        } else {
            _state.update { it.copy(questionToAsk = null, save = SaveState.Failed(
                "Pairing changed. Choose Tell to keep these words and audio for their original pairing.",
            )) }
        }
    }

    /** Clears a failed save so the note can be edited and retried. */
    fun dismissError() {
        _state.update { it.copy(save = SaveState.Idle) }
    }

    override fun onCleared() = release()

    private fun release() {
        wantListening = false
        transcriber.cancel()
        voiceNote?.discard()
        voiceNote = null
        pendingAudio?.file?.delete()
        pendingAudio = null
        draftOwner = null
        resetHiddenTranscript()
    }

    private fun startVoiceNote(recording: VoiceNoteSession) {
        voiceNote = recording
        recording.listener = voiceNoteListener
        resetHiddenTranscript()
        _state.update {
            it.copy(speech = SpeechState.RECORDING, voiceNote = VoiceNoteUi(recording = true, elapsedMs = 0))
        }
        listenSilently()
    }

    private fun recordMore(recording: VoiceNoteSession) {
        if (!recording.resume()) {
            // The microphone could not be reopened: what was recorded can still be saved.
            _state.update { it.copy(speech = SpeechState.IDLE) }
            return
        }
        _state.update { it.copy(speech = SpeechState.RECORDING, voiceNote = it.voiceNote?.copy(recording = true)) }
        listenSilently()
    }

    /** Runs the recognizer on the recording, out of sight, for the stand-in transcript. */
    private fun listenSilently() {
        wantListening = true
        consecutiveFaults = 0
        if (recognizerGaveUp || !transcriber.isAvailable()) {
            recognizerGaveUp = true
            return
        }
        startHiddenSession()
    }

    private fun startHiddenSession() {
        val input = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) voiceNote?.recognizerInput() else null
        if (input == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            // Without the shared audio the recognizer would take the microphone from the recording.
            recognizerGaveUp = true
            return
        }
        transcriber.startWithAudio(hiddenListener, input)
    }

    private fun saveVoiceNote(recording: VoiceNoteSession) {
        wantListening = false
        transcriber.cancel()
        val fallback = joinUtterances(hiddenTranscript, hiddenPartial).trim()
        val audio = recording.finish()
        voiceNote = null
        resetHiddenTranscript()
        if (audio == null) {
            _state.update {
                it.copy(speech = SpeechState.IDLE, voiceNote = null, save = SaveState.Failed(NOTHING_RECORDED))
            }
            return
        }
        _state.update {
            it.copy(speech = SpeechState.IDLE, voiceNote = it.voiceNote?.copy(recording = false, level = 0f), save = SaveState.Saving)
        }
        send(fallback, audio)
    }

    private fun send(text: String, audio: VoiceNoteAudio?, ownerKey: String? = ownerForCapture(audio)) {
        val taskId = taskContext?.id
        viewModelScope.launch {
            try {
                // The repository queues unreachable-gateway and feature-off (404)
                // saves itself; only deterministic per-note rejections throw.
                val outcome = repository.capture(text, surface, audio, taskId, ownerKey = ownerKey)
                _state.update { it.copy(save = SaveState.Done(queued = (outcome as? CaptureOutcome.Queued)?.reason)) }
            } catch (e: Exception) {
                _state.update { it.copy(voiceNote = null, save = SaveState.Failed(classifyGatewayError(e))) }
            }
        }
    }

    private fun resetHiddenTranscript() {
        hiddenTranscript = ""
        hiddenPartial = ""
        recognizerHeardRecording = false
        recognizerGaveUp = false
    }

    private companion object {
        /** Transient recognizer faults do happen; a run this long is not transient. */
        const val MAX_CONSECUTIVE_FAULTS = 5
        const val NOTHING_RECORDED = "Nothing was recorded. Tap the mic and try again."
    }

    private val voiceNoteListener = object : VoiceNoteSession.Listener {
        override fun onPeak(peak: Int, elapsedMs: Long) {
            _state.update { s ->
                val note = s.voiceNote?.takeIf { it.recording } ?: return@update s
                s.copy(voiceNote = note.copy(elapsedMs = elapsedMs, level = audioLevel(peak)))
            }
        }

        override fun onLimitReached() = stopListening()

        override fun onLost() {
            // The microphone was taken from the recording (a recognizer that ignored the
            // shared audio). Nothing can reach the gateway, so the phone's transcript
            // becomes the note, editable like any other, and this visit stays on the phone.
            voiceNote = null
            voiceNotesUnusable = true
            wantListening = false
            transcriber.cancel()
            val words = joinUtterances(hiddenTranscript, hiddenPartial)
            resetHiddenTranscript()
            _state.update { it.copy(text = words, partialText = "", speech = SpeechState.IDLE, voiceNote = null) }
        }
    }

    /** The voice note's recognizer: its words stay off screen. */
    private val hiddenListener = object : SpeechTranscriber.Listener {
        override fun onPartial(text: String) {
            recognizerHeardRecording = true
            hiddenPartial = text
        }

        override fun onFinal(text: String) {
            recognizerHeardRecording = true
            hiddenTranscript = joinUtterances(hiddenTranscript, text)
            hiddenPartial = ""
        }

        override fun onEnded(reason: SpeechTranscriber.EndReason) {
            if (voiceNote == null) return
            hiddenTranscript = joinUtterances(hiddenTranscript, hiddenPartial)
            hiddenPartial = ""
            consecutiveFaults = if (reason == SpeechTranscriber.EndReason.FAULT) consecutiveFaults + 1 else 0
            // A recognizer that fails on the shared recording before hearing a word most
            // likely does not take the audio source; one without the language cannot run.
            // The recording does not need it, so it simply stops listening.
            val gaveUp = reason != SpeechTranscriber.EndReason.NORMAL &&
                (reason != SpeechTranscriber.EndReason.FAULT || !recognizerHeardRecording ||
                    consecutiveFaults >= MAX_CONSECUTIVE_FAULTS)
            if (gaveUp) {
                recognizerGaveUp = true
                return
            }
            if (wantListening) startHiddenSession()
        }
    }

    /** The on-device note's recognizer: words stream into the editable text. */
    private val visibleListener = object : SpeechTranscriber.Listener {
        override fun onPartial(text: String) {
            _state.update { it.copy(partialText = text) }
        }

        override fun onFinal(text: String) {
            _state.update { it.copy(text = joinUtterances(it.text, text), partialText = "") }
        }

        override fun onEnded(reason: SpeechTranscriber.EndReason) {
            // A fault streak means the recognizer is not going to recover on its
            // own; any session that ended for another reason proves it still
            // works, so the streak resets.
            consecutiveFaults = if (reason == SpeechTranscriber.EndReason.FAULT) consecutiveFaults + 1 else 0

            val terminal = if (consecutiveFaults >= MAX_CONSECUTIVE_FAULTS) {
                SpeechState.UNAVAILABLE
            } else {
                terminalState(reason)
            }
            if (terminal != null) {
                // None of these clear by retrying, so stop wanting the mic and
                // say what is wrong. Restarting instead would leave the mic
                // visibly hot while every session failed on arrival.
                wantListening = false
                _state.update { it.copy(text = it.textWithPartial(), partialText = "", speech = terminal) }
                return
            }
            // Keep the mic hot across the recognizer's per-utterance sessions
            // until the user stops it, edits, or saves.
            if (wantListening) {
                // A session that ended without a final result (e.g. a recognizer
                // error) leaves its last partial uncommitted; commit it before
                // restarting or the new session's first partial replaces it.
                _state.update { it.copy(text = it.textWithPartial(), partialText = "") }
                transcriber.start(this)
            } else {
                _state.update { it.copy(text = it.textWithPartial(), partialText = "", speech = SpeechState.IDLE) }
            }
        }
    }
}

/** The sticky state a terminal end reason lands on, or null when listening may resume. */
private fun terminalState(reason: SpeechTranscriber.EndReason): SpeechState? = when (reason) {
    // A one-off fault is retried; only a streak of them gives up (see MAX_CONSECUTIVE_FAULTS).
    SpeechTranscriber.EndReason.NORMAL, SpeechTranscriber.EndReason.FAULT -> null
    SpeechTranscriber.EndReason.DENIED -> SpeechState.DENIED
    SpeechTranscriber.EndReason.LANGUAGE_NOT_DOWNLOADED -> SpeechState.LANGUAGE_NOT_DOWNLOADED
    SpeechTranscriber.EndReason.LANGUAGE_NOT_SUPPORTED -> SpeechState.UNAVAILABLE
}

/** Committed text plus the in-flight partial, joined the way the field displays them. */
internal fun CaptureUiState.textWithPartial(): String = joinUtterances(text, partialText)

internal fun joinUtterances(base: String, addition: String): String = when {
    addition.isBlank() -> base
    base.isBlank() -> addition
    else -> "${base.trimEnd()} $addition"
}

/** LISTENING falls back to IDLE; the terminal states stick. */
private fun SpeechState.demotedToIdle(): SpeechState =
    if (this == SpeechState.LISTENING || this == SpeechState.PREPARING) SpeechState.IDLE else this
