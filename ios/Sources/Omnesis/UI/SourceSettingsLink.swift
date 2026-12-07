// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Settings row of a source's detail screen, opening its settings.
/// Shown only where they can be changed: on a gateway that advertises
/// `capabilities.sourceSettings` (an older one lacks the routes), for a
/// source that is neither gateway-internal nor historical.
@available(iOS 17.0, *)
struct SourceSettingsLink: View {
    @Environment(AppStore.self) private var store

    let source: SourceRecord

    static func isOffered(for source: SourceRecord, capabilities: GatewayCapabilities?, isInternal: Bool) -> Bool {
        capabilities?.supportsSourceSettings == true && !isInternal && !source.archived
    }

    var body: some View {
        if Self.isOffered(
            for: source,
            capabilities: store.statusSnapshot?.capabilities,
            isInternal: store.isInternalSource(source.id)
        ) {
            NavigationLink {
                SourceSettingsScreen(sourceId: source.id)
            } label: {
                HStack(spacing: Theme.Spacing.sm) {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.textPrimary)
                        .frame(width: 20)
                    Text(String(localized: "Settings"))
                        .scaledFont(size: 14)
                        .foregroundStyle(Theme.textPrimary)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.textMuted)
                }
                .padding(.horizontal, Theme.Spacing.md)
                .padding(.vertical, 12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            Divider().background(Theme.borderLight)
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
