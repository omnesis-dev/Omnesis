// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Says a result was found by what its picture shows, not by its words.
@available(iOS 17.0, *)
struct ImageMatchBadge: View {
    var body: some View {
        Label("Matched by picture", systemImage: "photo")
            .scaledFont(size: 11, weight: .medium)
            .foregroundStyle(Theme.accent)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Theme.accent.opacity(0.12), in: Capsule())
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Search — results matched by image") {
    ScrollView {
        ForEach(PreviewMocks.searchResultsMatchedByImage) { item in
            SearchResultRow(item: item, store: AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding)).padding()
        }
    }
    .background(Theme.bgPrimary)
    .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
    .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding))
}
#endif
#endif
