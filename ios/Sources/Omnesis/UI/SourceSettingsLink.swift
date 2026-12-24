// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Settings row of a source's detail screen, opening its settings.
/// Shown only where there are settings to change (see
/// `SourceSettingsEditing.isOffered`).
@available(iOS 17.0, *)
struct SourceSettingsLink: View {
    @Environment(AppStore.self) private var store

    let source: SourceRecord

    var body: some View {
        if SourceSettingsEditing.isOffered(
            for: source,
            capabilities: store.statusSnapshot?.capabilities,
            isInternal: store.isInternalSource(source.id)
        ) {
            NavigationLink {
                SourceSettingsScreen(sourceId: source.id, canResync: SourceSettingsEditing.canResync(source))
            } label: {
                GroupedRow(title: String(localized: "Settings"), symbol: "slider.horizontal.3")
            }
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Source detail — Settings offered") {
    NavigationStack {
        SourceDetailView(sourceId: PreviewMocks.sourceAppleNotes.id)
            .environment(AppStore.preview(
                sources: PreviewMocks.sources,
                statusesBySource: PreviewMocks.syncStatuses,
                deviceNames: PreviewMocks.deviceNames,
                statusSnapshot: PreviewMocks.statusSnapshotSourceSettings,
                indexStats: PreviewMocks.indexStats
            ))
    }
}
#endif
#endif
