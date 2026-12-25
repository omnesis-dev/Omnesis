// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Which of a person's loaded documents to leave out, by where they came from
/// and what the person was in them.
struct PersonDocumentFilter: Equatable {
    var hiddenSources: Set<String> = []
    var hiddenRoles: Set<String> = []

    var isActive: Bool {
        !hiddenSources.isEmpty || !hiddenRoles.isEmpty
    }

    /// A document goes when its source is hidden, or when every role the person
    /// has in it is.
    func shows(sourceId: String?, roles: [String]) -> Bool {
        if let sourceId, hiddenSources.contains(sourceId) { return false }
        return roles.isEmpty || !hiddenRoles.isSuperset(of: roles)
    }

    mutating func toggleSource(_ id: String) {
        hiddenSources.formSymmetricDifference([id])
    }

    mutating func toggleRole(_ role: String) {
        hiddenRoles.formSymmetricDifference([role])
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Chips that hide and show a person's documents by source and by role.
@available(iOS 17.0, *)
struct PersonDocumentFilterRows: View {
    @Environment(AppStore.self) private var store
    let sourceIds: [String]
    let roles: [String]
    @Binding var filter: PersonDocumentFilter

    /// With one source and one role there is nothing to tell apart.
    var body: some View {
        if sourceIds.count > 1 {
            line(String(localized: "Sources")) {
                ForEach(sourceIds, id: \.self) { id in
                    FilterToggleChip(
                        label: store.sourceLabel(forSourceId: id) ?? store.sourceDisplayName(forType: sourceTypeFromId(id)),
                        selected: !filter.hiddenSources.contains(id),
                        action: { filter.toggleSource(id) },
                        icon: { SourceIconView(sourceId: id, store: store, size: 14) }
                    )
                }
            }
        }
        if roles.count > 1 {
            line(String(localized: "Relationship")) {
                ForEach(roles, id: \.self) { role in
                    FilterToggleChip(
                        label: role.capitalized,
                        selected: !filter.hiddenRoles.contains(role),
                        action: { filter.toggleRole(role) },
                        icon: { EmptyView() }
                    )
                }
            }
        }
    }

    private func line(_ title: String, @ViewBuilder chips: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            Text(title)
                .scaledFont(size: 11)
                .foregroundStyle(Theme.textMuted)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Theme.Spacing.sm) { chips() }
            }
        }
    }
}

@available(iOS 17.0, *)
private struct FilterToggleChip<Icon: View>: View {
    let label: String
    let selected: Bool
    let action: () -> Void
    @ViewBuilder let icon: () -> Icon

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                icon()
                Text(label).scaledFont(size: 12)
            }
            .foregroundStyle(selected ? Theme.textPrimary : Theme.textMuted)
            .opacity(selected ? 1 : 0.6)
            .padding(.horizontal, 10)
            .frame(minHeight: 36)
            .background(selected ? Theme.bgTertiary : Theme.bgPrimary)
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
#endif
