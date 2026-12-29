// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Asks before a source is removed everywhere, or before this phone stops sending it: what is deleted and what stays,
/// with the rarer consequences folded under it.
@available(iOS 17.0, *)
struct SourceDepartureConfirmation: View {
    @Environment(\.dismiss) private var dismiss
    var sourceName: String
    var wholeSource = false
    /// What this source adds to the explanation.
    var note: String?
    var onConfirm: () -> Void

    var body: some View {
        GroupedQuestionSheet(
            title: wholeSource ? SourceDepartureCopy.removeTitle : SourceDepartureCopy.leaveTitle,
            cancelTitle: SourceAdminCopy.cancel,
            confirm: GroupedQuestionConfirm(
                title: wholeSource ? SourceDepartureCopy.removeConfirm : SourceDepartureCopy.leaveConfirm,
                destructive: true
            ) {
                onConfirm()
                dismiss()
            }
        ) {
            PageHeader(
                title: sourceName,
                detail: [wholeSource ? SourceDepartureCopy.removeBody : SourceDepartureCopy.leaveBody, note]
                    .compactMap(\.self).joined(separator: "\n\n")
            )
            ConsequenceDetails(text: wholeSource ? SourceDepartureCopy.removeDetails : SourceDepartureCopy.leaveDetails)
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("This phone stops sending a source") {
    SourceDepartureConfirmation(sourceName: "Apple Health", onConfirm: {})
}

@available(iOS 17.0, *)
#Preview("Remove a whole source") {
    SourceDepartureConfirmation(sourceName: "Apple Health", wholeSource: true, onConfirm: {})
}
#endif
#endif
