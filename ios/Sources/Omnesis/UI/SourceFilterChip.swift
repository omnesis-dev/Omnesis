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
#endif
