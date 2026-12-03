// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.capture

import dev.omnesis.android.notes.QueueReason

/** Surface slugs stamped on each captured note so the gateway knows the entry point. */
object CaptureSurface {
    const val APP = "android-app"
    const val TILE = "android-tile"
    const val VOICE_SHORTCUT = "android-voice-shortcut"

    fun unified(surface: String): Boolean = surface == TILE || surface == VOICE_SHORTCUT

    /** A note or recording made on a paired Wear OS watch and relayed through this phone. */
    const val WATCH = "android-watch"

    /** Capture launched by a Gemini or Google Assistant App Action. */
    const val ASSISTANT = "android-assistant"

    /** Must stay in sync with the literal extra value in `src/main/shortcuts/shortcuts.xml` (static XML can't reference constants). */
    const val SHORTCUT = "android-shortcut"
}

/** Where speech input currently stands; anything but LISTENING leaves the keyboard as the input path. */
enum class SpeechState {
    /** Mic idle — tap to (re)start listening; typing always works. */
    IDLE,

    /**
     * Dictation was asked for and is about to start: the app has just started and is
     * still learning what its gateway offers. The microphone is not open yet.
     */
    PREPARING,

    /** Actively recognizing; partial results stream into the text field. */
    LISTENING,

    /**
     * Recording a voice note for the gateway to transcribe. The phone's own transcript
     * is kept out of sight: it only stands in if the gateway cannot transcribe.
     */
    RECORDING,

    /** No recognition service on this device, or none for its language — keyboard only. */
    UNAVAILABLE,

    /**
     * The recognizer supports the device's language but its offline model isn't
     * installed. Dictation runs on-device only, so nothing can transcribe until
     * the user installs the pack from system settings.
     */
    LANGUAGE_NOT_DOWNLOADED,

    /** RECORD_AUDIO denied — keyboard only, with a hint that the mic is off. */
    DENIED,
}

/** Lifecycle of the save action. */
sealed interface SaveState {
    data object Idle : SaveState

    data object Saving : SaveState

    /**
     * Saved. [queued] is null when the note landed on the gateway, otherwise
     * why it went to the offline queue instead (unreachable / unauthorized / feature off) —
     * the confirmation copy differs per reason.
     */
    data class Done(val queued: QueueReason? = null) : SaveState

    /** Save failed on a deterministic per-note rejection. */
    data class Failed(val message: String) : SaveState
}

/** A deferred Ask keeps the destination established by its capture. */
data class CaptureQuestion(val text: String, val ownerKey: String?)

/** Everything the capture screen renders. Pure data so screenshot tests can drive any state. */
data class CaptureUiState(
    val unified: Boolean = false,
    val automaticRouting: Boolean = false,
    /** Consumed by navigation, with the microphone stopped before handoff. */
    val questionToAsk: CaptureQuestion? = null,
    /** Committed (final + user-edited) text. */
    val text: String = "",
    /** In-flight partial recognition, displayed after [text] while listening. */
    val partialText: String = "",
    val speech: SpeechState = SpeechState.IDLE,
    /**
     * The voice note this capture is, when the gateway transcribes voice notes; null for
     * a typed or on-device dictated note. While it exists the note has no editable text:
     * its words come from the gateway.
     */
    val voiceNote: VoiceNoteUi? = null,
    val save: SaveState = SaveState.Idle,
    /**
     * In task-completion mode, the note handed over to complete the task with, while the
     * completion is in flight. Null otherwise.
     */
    val completionNote: CaptureQuestion? = null,
    val taskContext: TaskNoteContext? = null,
)

/** A voice note being recorded, or recorded and ready to save. */
data class VoiceNoteUi(
    /** The microphone is open. */
    val recording: Boolean,
    /** Finished audio retained after a routing failure cannot be extended. */
    val canResume: Boolean = true,
    /** How much audio the note holds. */
    val elapsedMs: Long,
    /** 0–1 microphone level while recording, for the meter. */
    val level: Float = 0f,
)

/** A task-linked ordinary note; its save does not immediately complete the task. */
data class TaskNoteContext(val id: String, val title: String) {
    val initialText: String get() = "About this task…\n\n"
    fun hasInstruction(text: String): Boolean = text.isNotBlank() && text.trim() != initialText.trim()
}
