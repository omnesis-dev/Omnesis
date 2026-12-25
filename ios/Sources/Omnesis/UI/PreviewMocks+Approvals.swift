// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import Foundation

@available(iOS 17.0, *)
extension PreviewMocks {
    static let pendingDecisions = PendingDecisions(heldAnswers: 12, watchRequests: 1, instructionChanges: 1, taskConfirmations: 1)
    static let waitingApprovals = WaitingApprovals(devices: 1, access: 2, decisions: pendingDecisions)
}
#endif
