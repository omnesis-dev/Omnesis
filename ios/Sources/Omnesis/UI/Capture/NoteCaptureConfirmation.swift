// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

@available(iOS 17.0, *)
extension CaptureView {
    func confirmationTitle(_ outcome: NoteCaptureService.Outcome) -> String {
        switch outcome {
        case .saved: "Saved"
        case .queued(.unreachable): "Queued"
        case .queued(.featureOff), .queued(.unauthorized), .queued(.recordingTooLarge): "Saved on device"
        case .rejected, .failed: "Not saved"
        }
    }

    private var unreachableConfirmationSubtitle: String {
        guard let noteCaptureContext, !store.notes.isCurrent(noteCaptureContext) else {
            return "Delivers when your gateway is reachable"
        }
        return noteCaptureContext.owner == nil
            ? "Kept on this phone — open Unsent notes to recover it"
            : "Reconnect the original pairing to sync"
    }

    /// Honest per-cause copy for the queued confirmations, so the user
    /// knows whether waiting will fix it or whether the gateway needs
    /// their attention.
    func confirmationSubtitle(_ outcome: NoteCaptureService.Outcome) -> String? {
        switch outcome {
        case .saved: nil
        case .queued(.unreachable): unreachableConfirmationSubtitle
        case .queued(.featureOff): "Enable gateway dictation or update your gateway"
        case .queued(.recordingTooLarge): "Open Unsent notes to export the recording"
        case .queued(.unauthorized): "Re-pair with your gateway to sync"
        case .rejected, .failed: nil
        }
    }
}
#endif
