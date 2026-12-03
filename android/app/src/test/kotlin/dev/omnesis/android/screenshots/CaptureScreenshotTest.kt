// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.notes.QueueReason
import dev.omnesis.android.ui.capture.CaptureContent
import dev.omnesis.android.ui.capture.CaptureUiState
import dev.omnesis.android.ui.capture.SaveState
import dev.omnesis.android.ui.capture.SpeechState
import dev.omnesis.android.ui.capture.TaskNoteContext
import dev.omnesis.android.ui.capture.TaskNoteKind
import dev.omnesis.android.ui.capture.VoiceNoteUi
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * "Tell Omnesis" capture screen states — empty, listening (partial streaming),
 * transcribed, mic-denied, save-failed, saved/queued-offline/queued-feature-off
 * confirmations — light + dark.
 *
 *   ./gradlew :app:recordRoborazziDebug   ->   app/src/test/roborazzi/
 *
 * All sample data is invented (privacy rule), never sourced from the corpus.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class CaptureScreenshotTest {

    private fun taskTell(dark: Boolean) = capture("capture_task_tell_${if (dark) "dark" else "light"}", dark) {
        CaptureContent(CaptureUiState(text = "About this task…\n\n", speech = SpeechState.IDLE,
            taskContext = TaskNoteContext("task_example", "Repair the telescope")),
            {}, {}, {}, {}, {}, onHistory = {})
    }
    @Test fun capture_task_tell_light() = taskTell(false)
    @Test fun capture_task_tell_dark() = taskTell(true)

    private fun capture(name: String, dark: Boolean, content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }
    }

    @Composable
    private fun Screen(state: CaptureUiState) {
        CaptureContent(
            state = state,
            onMicTap = {},
            onTextChange = {},
            onSave = {},
            onCancel = {},
            onDismissError = {},
        )
    }

    @Test
    fun capture_agent_missing_dark() = capture("capture_agent_missing_dark", dark = true) {
        CaptureContent(
            state = CaptureUiState(),
            noteProcessingNotice = "The Agent model is missing or unavailable. Notes are saved, but won't create or update tasks.",
            onMicTap = {}, onTextChange = {}, onSave = {}, onCancel = {}, onDismissError = {},
        )
    }

    @Test
    fun capture_processing_off_light() = capture("capture_processing_off_light", dark = false) {
        CaptureContent(
            state = CaptureUiState(),
            noteProcessingNotice = "Note processing is off. Notes are saved, but won't create or update tasks.",
            onMicTap = {}, onTextChange = {}, onSave = {}, onCancel = {}, onDismissError = {},
        )
    }

    @Test
    fun capture_notice_theme_counterparts() {
        capture("capture_agent_missing_light", dark = false) {
            CaptureContent(
                state = CaptureUiState(),
                noteProcessingNotice = "The Agent model is missing or unavailable. Notes are saved, but won't create or update tasks.",
                onMicTap = {}, onTextChange = {}, onSave = {}, onCancel = {}, onDismissError = {},
            )
        }
        capture("capture_processing_off_dark", dark = true) {
            CaptureContent(
                state = CaptureUiState(),
                noteProcessingNotice = "Note processing is off. Notes are saved, but won't create or update tasks.",
                onMicTap = {}, onTextChange = {}, onSave = {}, onCancel = {}, onDismissError = {},
            )
        }
    }

    @Test fun voice_entry_automatic_dark() = capture("voice_entry_automatic_dark", true) {
        Screen(CaptureUiState(unified = true, automaticRouting = true, speech = SpeechState.LISTENING,
            text = "Where is the example document?"))
    }

    @Test fun voice_entry_automatic_light() = capture("voice_entry_automatic_light", false) {
        Screen(CaptureUiState(unified = true, automaticRouting = true, speech = SpeechState.LISTENING,
            text = "Where is the example document?"))
    }

    @Test fun voice_entry_manual_dark() = capture("voice_entry_manual_dark", true) {
        Screen(CaptureUiState(unified = true, speech = SpeechState.LISTENING,
            text = "Remember to water the plants"))
    }

    @Test fun voice_entry_manual_light() = capture("voice_entry_manual_light", false) {
        Screen(CaptureUiState(unified = true, speech = SpeechState.LISTENING,
            text = "Remember to water the plants"))
    }

    @Test fun voice_entry_recording_dark() = capture("voice_entry_recording_dark", true) {
        Screen(CaptureUiState(unified = true, automaticRouting = true, speech = SpeechState.RECORDING,
            voiceNote = VoiceNoteUi(recording = true, elapsedMs = 3500)))
    }

    @Test fun voice_entry_recording_light() = capture("voice_entry_recording_light", false) {
        Screen(CaptureUiState(unified = true, automaticRouting = true, speech = SpeechState.RECORDING,
            voiceNote = VoiceNoteUi(recording = true, elapsedMs = 3500)))
    }

    @Test fun voice_entry_failed_dark() = capture("voice_entry_failed_dark", true) {
        Screen(CaptureUiState(unified = true, text = "Remember to water the plants",
            save = SaveState.Failed("Couldn’t prepare your words automatically. Try Ask again or choose Tell to save the note.")))
    }

    @Test fun voice_entry_failed_light() = capture("voice_entry_failed_light", false) {
        Screen(CaptureUiState(unified = true, text = "Remember to water the plants",
            save = SaveState.Failed("Couldn’t prepare your words automatically. Try Ask again or choose Tell to save the note.")))
    }

    @Test fun voice_entry_sending_dark() = capture("voice_entry_sending_dark", true) {
        Screen(CaptureUiState(unified = true, automaticRouting = true, save = SaveState.Saving,
            voiceNote = VoiceNoteUi(recording = false, canResume = false, elapsedMs = 3500)))
    }

    @Test fun voice_entry_sending_light() = capture("voice_entry_sending_light", false) {
        Screen(CaptureUiState(unified = true, automaticRouting = true, save = SaveState.Saving,
            voiceNote = VoiceNoteUi(recording = false, canResume = false, elapsedMs = 3500)))
    }

    @Test fun voice_entry_audio_failed_dark() = capture("voice_entry_audio_failed_dark", true) {
        Screen(CaptureUiState(unified = true,
            voiceNote = VoiceNoteUi(recording = false, canResume = false, elapsedMs = 3500),
            save = SaveState.Failed("Couldn’t prepare your words automatically. Try Ask again or choose Tell to save the note.")))
    }

    @Test fun voice_entry_audio_failed_light() = capture("voice_entry_audio_failed_light", false) {
        Screen(CaptureUiState(unified = true,
            voiceNote = VoiceNoteUi(recording = false, canResume = false, elapsedMs = 3500),
            save = SaveState.Failed("Couldn’t prepare your words automatically. Try Ask again or choose Tell to save the note.")))
    }

    // --- empty (just opened, mic idle) ---

    @Test
    fun capture_empty_dark() = capture("capture_empty_dark", dark = true) {
        Screen(CaptureUiState())
    }

    @Test
    fun capture_empty_light() = capture("capture_empty_light", dark = false) {
        Screen(CaptureUiState())
    }

    // --- about to listen: opened cold, the microphone is not open yet ---

    @Test
    fun capture_preparing_dark() = capture("capture_preparing_dark", dark = true) {
        Screen(CaptureUiState(speech = SpeechState.PREPARING))
    }

    @Test
    fun capture_preparing_light() = capture("capture_preparing_light", dark = false) {
        Screen(CaptureUiState(speech = SpeechState.PREPARING))
    }

    @Test
    fun voice_entry_preparing_dark() = capture("voice_entry_preparing_dark", true) {
        Screen(CaptureUiState(unified = true, speech = SpeechState.PREPARING))
    }

    // --- listening, partial result streaming in ---

    private val listening = CaptureUiState(
        text = "Remind me to collect the race bib",
        partialText = "before Saturday",
        speech = SpeechState.LISTENING,
    )

    @Test
    fun capture_listening_dark() = capture("capture_listening_dark", dark = true) {
        Screen(listening)
    }

    @Test
    fun capture_listening_light() = capture("capture_listening_light", dark = false) {
        Screen(listening)
    }

    // --- transcribed, ready to save ---

    private val transcribed = CaptureUiState(
        text = "Jamie Lopez recommended Stellar Sound for the rehearsal space — get a quote",
        speech = SpeechState.IDLE,
    )

    @Test
    fun capture_transcribed_dark() = capture("capture_transcribed_dark", dark = true) {
        Screen(transcribed)
    }

    @Test
    fun capture_transcribed_light() = capture("capture_transcribed_light", dark = false) {
        Screen(transcribed)
    }

    // --- mic permission denied (keyboard fallback) ---

    @Test
    fun capture_denied_dark() = capture("capture_denied_dark", dark = true) {
        Screen(CaptureUiState(speech = SpeechState.DENIED))
    }

    @Test
    fun capture_denied_light() = capture("capture_denied_light", dark = false) {
        Screen(CaptureUiState(speech = SpeechState.DENIED))
    }

    // --- offline speech model not downloaded (dictation is on-device only) ---

    @Test
    fun capture_language_not_downloaded_dark() = capture("capture_language_not_downloaded_dark", dark = true) {
        Screen(CaptureUiState(speech = SpeechState.LANGUAGE_NOT_DOWNLOADED))
    }

    @Test
    fun capture_language_not_downloaded_light() = capture("capture_language_not_downloaded_light", dark = false) {
        Screen(CaptureUiState(speech = SpeechState.LANGUAGE_NOT_DOWNLOADED))
    }

    // --- save failed (deterministic per-note rejection) ---

    @Test
    fun capture_error_dark() = capture("capture_error_dark", dark = true) {
        Screen(
            CaptureUiState(
                text = "Book the ferry for the long weekend",
                save = SaveState.Failed("The gateway returned an error (400)."),
            ),
        )
    }

    // --- confirmations ---

    @Test
    fun capture_saved_dark() = capture("capture_saved_dark", dark = true) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = null)))
    }

    @Test
    fun capture_queued_dark() = capture("capture_queued_dark", dark = true) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.UNREACHABLE)))
    }

    @Test
    fun capture_queued_light() = capture("capture_queued_light", dark = false) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.UNREACHABLE)))
    }

    @Test
    fun capture_queued_unpaired_dark() = capture("capture_queued_unpaired_dark", dark = true) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.UNPAIRED)))
    }

    @Test
    fun capture_queued_unpaired_light() = capture("capture_queued_unpaired_light", dark = false) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.UNPAIRED)))
    }

    @Test fun capture_held_original_pairing_light() = capture("capture_held_original_pairing_light", dark = false) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.PAIRING_CHANGED)))
    }

    @Test fun capture_held_original_pairing_dark() = capture("capture_held_original_pairing_dark", dark = true) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.PAIRING_CHANGED)))
    }

    @Test fun capture_recovery_only_light() = capture("capture_recovery_only_light", dark = false) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.RECOVERY_ONLY)))
    }

    @Test fun capture_recovery_only_dark() = capture("capture_recovery_only_dark", dark = true) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.RECOVERY_ONLY)))
    }

    // --- queued because an older gateway does not expose notes (404) ---

    @Test
    fun capture_queued_feature_off_dark() = capture("capture_queued_feature_off_dark", dark = true) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.FEATURE_OFF)))
    }

    @Test
    fun capture_queued_feature_off_light() = capture("capture_queued_feature_off_light", dark = false) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.FEATURE_OFF)))
    }

    // --- queued because the pairing credentials were rejected ---

    @Test
    fun capture_queued_unauthorized_dark() = capture("capture_queued_unauthorized_dark", dark = true) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.UNAUTHORIZED)))
    }

    @Test
    fun capture_queued_unauthorized_light() = capture("capture_queued_unauthorized_light", dark = false) {
        Screen(CaptureUiState(text = "done", save = SaveState.Done(queued = QueueReason.UNAUTHORIZED)))
    }

    // --- voice note for the gateway: recording, then recorded (words never shown) ---

    private val voiceNoteRecording = CaptureUiState(
        speech = SpeechState.RECORDING,
        voiceNote = VoiceNoteUi(recording = true, elapsedMs = 7_000, level = 0.7f),
    )

    @Test
    fun capture_voice_note_recording_dark() = capture("capture_voice_note_recording_dark", dark = true) {
        Screen(voiceNoteRecording)
    }

    @Test
    fun capture_voice_note_recording_light() = capture("capture_voice_note_recording_light", dark = false) {
        Screen(voiceNoteRecording)
    }

    private val voiceNoteRecorded = CaptureUiState(voiceNote = VoiceNoteUi(recording = false, elapsedMs = 12_000))

    @Test
    fun capture_voice_note_recorded_dark() = capture("capture_voice_note_recorded_dark", dark = true) {
        Screen(voiceNoteRecorded)
    }

    @Test
    fun capture_voice_note_recorded_light() = capture("capture_voice_note_recorded_light", dark = false) {
        Screen(voiceNoteRecorded)
    }

    // --- saving in flight ---

    @Test
    fun capture_saving_dark() = capture("capture_saving_dark", dark = true) {
        Screen(CaptureUiState(text = "Order more filament for the printer", save = SaveState.Saving))
    }

    // --- "Done + note" from a task's action fan: the same capture, completing the task ---

    @Test
    fun capture_task_note_listening_dark() = capture("capture_task_note_listening_dark", dark = true) {
        CaptureContent(
            state = CaptureUiState(text = "Paid by card", partialText = "at the front desk", speech = SpeechState.LISTENING),
            onMicTap = {},
            onTextChange = {},
            onSave = {},
            onCancel = {},
            onDismissError = {},
            completionSubject = "Pay the venue deposit",
        )
    }

    @Test
    fun capture_task_note_typing_light() = capture("capture_task_note_typing_light", dark = false) {
        CaptureContent(
            state = CaptureUiState(),
            onMicTap = {},
            onTextChange = {},
            onSave = {},
            onCancel = {},
            onDismissError = {},
            completionSubject = "Pay the venue deposit",
        )
    }

    /** A suggestion's "Accept with note": the same capture, accepting the suggestion with the note. */
    @Test
    fun capture_task_accept_note_light() = capture("capture_task_accept_note_light", dark = false) {
        CaptureContent(
            state = CaptureUiState(text = "The renewal form is in the glovebox"),
            onMicTap = {},
            onTextChange = {},
            onSave = {},
            onCancel = {},
            onDismissError = {},
            completionSubject = "Renew the residents' parking permit",
            completionKind = TaskNoteKind.ACCEPT,
        )
    }

    // --- A Morning brief item's thumbs-down: the same capture, headed by what the reader is saying ---

    /** "Factual error": the correction, under the item's own sentence. */
    @Test
    fun capture_brief_correction_light() = capture("capture_brief_correction_light", dark = false) {
        CaptureContent(
            state = CaptureUiState(text = "The tuner comes Friday, not Thursday"),
            onMicTap = {},
            onTextChange = {},
            onSave = {},
            onCancel = {},
            onDismissError = {},
            completionSubject = "The tuner confirmed Thursday at ten.",
            completionKind = TaskNoteKind.FACTUAL_ERROR,
        )
    }

    @Test
    fun capture_brief_correction_dark() = capture("capture_brief_correction_dark", dark = true) {
        CaptureContent(
            state = CaptureUiState(text = "The tuner comes Friday, not Thursday"),
            onMicTap = {},
            onTextChange = {},
            onSave = {},
            onCancel = {},
            onDismissError = {},
            completionSubject = "The tuner confirmed Thursday at ten.",
            completionKind = TaskNoteKind.FACTUAL_ERROR,
        )
    }

    /** "Not interested": the words are optional, so the capture opens listening with nothing said yet. */
    @Test
    fun capture_brief_not_interested_light() = capture("capture_brief_not_interested_light", dark = false) {
        CaptureContent(
            state = CaptureUiState(speech = SpeechState.LISTENING),
            onMicTap = {},
            onTextChange = {},
            onSave = {},
            onCancel = {},
            onDismissError = {},
            completionSubject = "The quarterly budget review moved to next week.",
            completionKind = TaskNoteKind.NOT_INTERESTED,
        )
    }
}
