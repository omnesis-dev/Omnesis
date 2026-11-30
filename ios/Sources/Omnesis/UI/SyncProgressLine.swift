// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A running sync's progress, the same on every surface that shows a source:
/// a bar when the source said how long its list is, and one line with the
/// source's own phase and count ("Checking your library · 2,340 of 5,787").
///
/// Without a total there is no bar — a running count is not a share of
/// anything — and the line carries the count alone; the spinner beside the
/// row already says the sync is alive. Renders nothing until the sync has
/// reported anything.
struct SyncProgressLine: View {
    let progress: SourceSyncStatus.Progress
    var unitName: String?
    /// A fixed point size that still follows the reader's text size; the
    /// caption style when nil.
    var fontSize: CGFloat?
    var color: Color = .secondary

    var body: some View {
        let line = progress.line(unitName: unitName)
        if line != nil || progress.fraction != nil {
            VStack(alignment: .leading, spacing: 4) {
                if let fraction = progress.fraction {
                    ProgressView(value: fraction)
                        .tint(Theme.accent)
                        .accessibilityHidden(true)
                }
                if let line {
                    styled(Text(line))
                        .monospacedDigit()
                        .foregroundStyle(color)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }

    @ViewBuilder
    private func styled(_ text: Text) -> some View {
        if let fontSize {
            text.scaledFont(size: fontSize)
        } else {
            text.font(.caption)
        }
    }
}

#if DEBUG
#Preview("Determinate — checking a library") {
    SyncProgressLine(progress: PreviewMocks.syncProgressDeterminate)
        .padding()
}

#Preview("Indeterminate — a running count") {
    SyncProgressLine(progress: PreviewMocks.syncProgressIndeterminate)
        .padding()
}

#Preview("Phase only — nothing counted yet") {
    SyncProgressLine(progress: PreviewMocks.syncProgressStarting)
        .padding()
}

#Preview("Finished phase") {
    SyncProgressLine(progress: PreviewMocks.syncProgressFinishedPhase)
        .padding()
}
#endif
#endif
