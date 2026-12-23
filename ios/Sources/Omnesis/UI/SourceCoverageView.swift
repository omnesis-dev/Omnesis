// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The coverage of one source, once it was asked for.
enum SourceCoverageState {
    /// Nil before a sync recorded any.
    case read(SourceWatermark?)
    case unavailable(String)
}

/// How far the source's data is known to reach.
@available(iOS 17.0, *)
struct SourceCoverageView: View {
    let state: SourceCoverageState

    var body: some View {
        FlatSection(SourceAdminCopy.coverageTitle) {
            switch state {
            case .unavailable(let reason):
                SourceSheetNote(text: SourceAdminCopy.coverageUnavailable(reason))
            case .read(nil):
                SourceSheetNote(text: SourceAdminCopy.coverageNone)
            case .read(let mark?):
                if let guarantee = mark.guaranteeText {
                    SourceSheetNote(text: guarantee)
                }
                row(SourceAdminCopy.coverageObserved, mark.observedAt)
                row(SourceAdminCopy.coverageThrough, mark.semanticTimeThrough)
                row(SourceAdminCopy.coverageUpdated, mark.committedAt)
                if let detail = mark.detail, !detail.isEmpty {
                    SourceSheetNote(text: detail)
                }
            }
        }
    }

    @ViewBuilder
    private func row(_ label: String, _ time: String?) -> some View {
        if let time {
            HStack {
                Text(label).foregroundStyle(Theme.textSecondary)
                Spacer(minLength: 12)
                Text(formatTimeAgo(time) ?? time).foregroundStyle(Theme.textPrimary)
            }
            .scaledFont(size: 12)
        }
    }
}
#endif
