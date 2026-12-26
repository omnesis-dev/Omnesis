// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The documents a requested watch would have fired on, so the owner can judge
/// it before approving.
@available(iOS 17.0, *)
struct WatchSamplesSection: View {
    let samples: [PrivacyWatchFiringEstimate.Sample]

    private var named: [PrivacyWatchFiringEstimate.Sample] {
        samples.filter { $0.title != nil }
    }

    var body: some View {
        if !named.isEmpty {
            FlatSection("Examples from replay") {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(named.enumerated()), id: \.offset) { _, sample in
                        HStack(spacing: Theme.Spacing.sm) {
                            Text(sample.title ?? "")
                                .scaledFont(size: 14)
                                .foregroundStyle(Theme.textPrimary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            TrailingDocumentPicture(documentId: sample.docId, side: 18)
                        }
                    }
                }
                .documentPictures(for: named.compactMap(\.docId))
                .padding(Theme.Spacing.md)
                .background(Theme.bgSecondary)
                .overlay {
                    RoundedRectangle(cornerRadius: Theme.Radius.medium)
                        .stroke(Theme.border, lineWidth: 1)
                }
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
            }
        }
    }
}
#endif
