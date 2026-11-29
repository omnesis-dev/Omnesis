// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A source filter chip: the source's icon and name, filled when the query
/// filters on it.
@available(iOS 17.0, *)
struct SourceFilterChip: View {
    let chip: SearchSourceChip
    let selected: Bool
    let store: AppStore
    let action: () -> Void
    @ScaledMetric(relativeTo: .footnote) private var iconSize: CGFloat = 16

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                SourceIconView(sourceId: chip.representativeSourceId, store: store, size: iconSize)
                Text(chip.label)
                    .font(.footnote.weight(.medium))
                    .lineLimit(1)
                if selected {
                    Image(systemName: "xmark")
                        .font(.caption2.weight(.bold))
                }
            }
            .foregroundStyle(selected ? Theme.accentHover : Theme.textPrimary)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(selected ? Theme.accent.opacity(0.15) : Theme.bgSecondary)
            .overlay(
                Capsule().strokeBorder(selected ? Theme.accent.opacity(0.6) : Theme.border, lineWidth: 1)
            )
            .clipShape(Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        // The label speaks the state, so no `.isSelected` trait to say it twice.
        .accessibilityLabel(selected ? "\(chip.label), filter, selected" : "\(chip.label), filter")
        .accessibilityHint(selected ? "Removes this source from the search" : "Searches only this source")
        .accessibilityIdentifier("search.sourceChip.\(chip.type)")
    }
}

#if DEBUG
/// The fixture sources' chips, the first selected and the rest not.
@available(iOS 17.0, *)
private struct SourceFilterChipPreview: View {
    let store: AppStore

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(store.searchSourceChips.prefix(3).enumerated()), id: \.element.id) { index, chip in
                SourceFilterChip(chip: chip, selected: index == 0, store: store) {}
            }
        }
        .padding(Theme.Spacing.lg)
        .background(Theme.bgPrimary)
        .environment(store)
    }
}

@available(iOS 17.0, *)
@MainActor
private func sourceFilterChipPreviewStore() -> AppStore {
    AppStore.preview(
        sources: PreviewMocks.searchChipSources,
        statusSnapshot: PreviewMocks.searchChipStatusSnapshot,
        sourceLabelByType: PreviewMocks.searchChipLabelByType
    )
}

@available(iOS 17.0, *)
#Preview("Source filter chip — selected and unselected") {
    SourceFilterChipPreview(store: sourceFilterChipPreviewStore())
}

@available(iOS 17.0, *)
#Preview("Source filter chip — dark") {
    SourceFilterChipPreview(store: sourceFilterChipPreviewStore())
        .preferredColorScheme(.dark)
}
#endif
#endif
