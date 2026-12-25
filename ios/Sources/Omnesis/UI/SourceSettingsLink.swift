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
        if store.offersSettings(of: source) {
            NavigationLink {
                SourceSettingsScreen(sourceId: source.id, canResync: SourceSettingsEditing.canResync(source))
            } label: {
                GroupedRow(title: SourceDetailCopy.settings, symbol: "slider.horizontal.3")
            }
        }
    }
}

@available(iOS 17.0, *)
extension AppStore {
    /// Whether the gateway serves the settings of `source`.
    func offersSettings(of source: SourceRecord) -> Bool {
        SourceSettingsEditing.isOffered(
            for: source, capabilities: statusSnapshot?.capabilities, isInternal: isInternalSource(source.id)
        )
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
