// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A draft keeps one original pairing through recording, editing and retries.
@available(iOS 17.0, *)
extension CaptureView {
    func contextForDraft() -> NoteCaptureContext {
        if let noteCaptureContext { return noteCaptureContext }
        let capture = store.notes.beginCapture()
        noteCaptureContext = capture
        return capture
    }

    /// Save the voice note at once: the recording and, as its text until the
    /// gateway transcribes it, the phone's hidden transcript. Nothing waits
    /// for the gateway. A recording that could not be kept whole leaves the
    /// transcript as a plain note.
    func saveVoiceNote() async {
        let captureContext = contextForDraft()
        let captureTime = NoteCaptureTime.now()
        if speech.isListening { speech.stopListening() }
        voiceNote.stopRun(at: Date())
        let noteText = voiceNote.hiddenTranscript
        let audio = (preparedAudio ?? recording?.finish()).map { NoteAudio(file: $0, locale: Locale.current.identifier) }
        recording = nil
        speech.audioSink = nil
        withAnimation(.easeInOut(duration: 0.15)) { phase = .saving }
        let outcome = await store.notes.save(
            text: noteText,
            surface: surface,
            captureTime: captureTime,
            audio: audio,
            taskId: taskContext?.id,
            captureContext: captureContext
        )
        if case .failed = outcome {
            // The queue could not accept custody. Keep the original for retry
            // with this draft's immutable pairing context.
            preparedAudio = audio?.file
        } else {
            preparedAudio = nil
            if case .rejected = outcome { voiceNote.discard() }
        }
        await settle(outcome)
    }
}
#endif
