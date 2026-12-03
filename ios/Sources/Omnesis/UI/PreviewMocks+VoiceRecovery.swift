// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import Foundation

@available(iOS 17.0, *)
extension PreviewMocks {
    /// A real, synthetic mono PCM WAV makes the export control part of the render.
    @MainActor
    static func installVoiceRecovery(in store: AppStore) {
        let notes = voiceRecoveryPendingNotes
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("preview-voice-\(UUID().uuidString).wav")
        let wav = Data(base64Encoded: "UklGRiwAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQgAAAAAAAAAAAAAAA==")
        guard let wav, FileManager.default.createFile(atPath: file.path, contents: wav), let note = notes.last else {
            preconditionFailure("Could not create synthetic recovery audio")
        }
        store.notes.installPreviewState(pending: notes, audio: [note.id: file])
    }

    static var voiceRecoveryPendingNotes: [PendingNote] {
        Array(pendingNotes.prefix(1)) + [
            PendingNote(
                owner: URL(string: "https://gateway.example.test").flatMap {
                    NotePairingOwner(baseURL: $0, deviceId: "preview-phone")
                },
                id: "20260309T171530000-aaaa0002",
                text: "",
                capturedAt: Date(timeIntervalSinceNow: -320),
                surface: "ios-app",
                deliveryDiagnostics: PendingNoteDeliveryDiagnostics(
                    attemptCount: 1,
                    lastAttemptAt: Date(timeIntervalSinceNow: -315),
                    lastFailure: PendingNoteDeliveryFailure(kind: .recordingTooLarge, code: 413),
                    redeliveryFailed: true
                ),
                voice: PendingNoteVoice(locale: "en_GB")
            ),
        ]
    }
}
#endif
