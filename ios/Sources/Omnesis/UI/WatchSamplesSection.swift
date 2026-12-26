// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The documents a requested watch would have fired on, so the owner can judge
/// it before approving.
@available(iOS 17.0, *)
struct WatchSamplesSection: View {
    @Environment(AppStore.self) private var store: AppStore?
    let samples: [PrivacyWatchFiringEstimate.Sample]

    private var named: [PrivacyWatchFiringEstimate.Sample] {
        samples.filter { $0.title != nil }
    }

    var body: some View {
        if !named.isEmpty {
            FlatSection("Examples from replay") {
                VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                    ForEach(Array(named.enumerated()), id: \.offset) { _, sample in
                        HStack(spacing: Theme.Spacing.sm) {
                            if let store {
                                DocumentIcon(
                                    documentId: sample.docId,
                                    sourceId: sample.sourceId ?? "",
                                    store: store,
                                    size: 18,
                                    pictureSize: 24
                                )
                            }
                            Text(sample.title ?? "")
                                .scaledFont(size: 14)
                                .foregroundStyle(Theme.textPrimary)
                                .frame(maxWidth: .infinity, alignment: .leading)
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
