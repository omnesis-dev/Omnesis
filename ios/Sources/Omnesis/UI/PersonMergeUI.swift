// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// MARK: - Merged into somebody else

/// On a person who was merged into another: says so, and opens the other.
@available(iOS 17.0, *)
struct MergedIntoBanner: View {
    let target: String
    let targetName: String?

    private var name: String {
        targetName ?? String(localized: "someone else")
    }

    var body: some View {
        NavigationLink {
            PersonDetailView(personId: target, presetName: targetName)
        } label: {
            HStack(alignment: .top, spacing: Theme.Spacing.sm) {
                Image(systemName: "arrowshape.turn.up.right.fill")
                    .font(.subheadline)
                    .foregroundStyle(Theme.accent)
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: 4) {
                    Text(String(localized: "Merged into \(name)"))
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.textPrimary)
                    Text(String(localized: "This page shows them as they were before the merge. Everything new is on the other page."))
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                }
                .fixedSize(horizontal: false, vertical: true)
                .multilineTextAlignment(.leading)
                Spacer(minLength: 4)
                GroupedChevron().padding(.top, 3)
            }
            .padding(Theme.Spacing.lg)
            .groupedSurface()
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Others merged into this person

/// On a person others were merged into: how many, and the way to see who.
@available(iOS 17.0, *)
struct MergedFromSummary: View {
    let count: Int
    let onShowDetails: () -> Void

    var body: some View {
        Button(action: onShowDetails) {
            HStack(spacing: Theme.Spacing.md) {
                Image(systemName: "person.2").foregroundStyle(Theme.accent).accessibilityHidden(true)
                Text(count == 1
                    ? String(localized: "1 person merged into this one")
                    : String(localized: "\(count) people merged into this one"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.textPrimary)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                GroupedChevron()
            }
            .frame(minHeight: 32)
            .padding(Theme.Spacing.lg)
            .groupedSurface()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Everyone who was merged into one person.
@available(iOS 17.0, *)
struct MergedFromSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppStore.self) private var store
    let merged: [MergedFromPerson]
    let canonicalName: String

    private var name: String {
        canonicalName.nilIfBlank ?? String(localized: "this person")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(merged) { person in
                        NavigationLink {
                            PersonDetailView(personId: person.id, presetName: person.canonicalName)
                        } label: {
                            MergedFromRow(person: person, store: store)
                        }
                    }
                } header: {
                    GroupHeading(
                        String(localized: "Merged into \(name)"),
                        count: merged.count
                    )
                }
                .groupedRows()
            }
            .groupedPage(startsWithHeading: true)
            .navigationTitle(String(localized: "Merged people"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "Done")) { dismiss() }.tint(Theme.accent)
                }
            }
        }
        .omnesisColorScheme()
    }
}

@available(iOS 17.0, *)
struct MergedFromRow: View {
    let person: MergedFromPerson
    let store: AppStore

    var body: some View {
        HStack(spacing: Theme.Spacing.md) {
            PersonAvatar(name: person.canonicalName, isSelf: false, size: 32)
            GroupedRow(
                title: person.canonicalName.nilIfBlank ?? String(localized: "No name"),
                caption: formatTimeAgo(person.appliedAt).map { String(localized: "Merged \($0)") }
            )
            Spacer(minLength: 0)
            if !person.sourceIds.isEmpty {
                PersonSourceStrip(sourceIds: person.sourceIds, store: store, max: 4, size: 14)
            }
        }
        .frame(minHeight: Theme.tapTarget)
        .alignmentGuide(.listRowSeparatorLeading) { _ in 32 + Theme.Spacing.md }
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Person — others merged in") {
    NavigationStack {
        PersonDetailMergePreview(person: PreviewMocks.personDetailWithMerges)
            .environment(AppStore.preview())
    }
}

@available(iOS 17.0, *)
#Preview("Person — merged into another") {
    NavigationStack {
        PersonDetailMergePreview(person: PreviewMocks.personDetailLoser)
            .environment(AppStore.preview())
    }
}

@available(iOS 17.0, *)
#Preview("MergedFromSheet — full list") {
    MergedFromSheet(
        merged: PreviewMocks.personDetailWithMerges.mergedFrom ?? [],
        canonicalName: PreviewMocks.personDetailWithMerges.canonicalName
    )
    .environment(AppStore.preview())
}

/// Renders the merge surfaces (banner + concise row) against fixture
/// PersonDetail values, without driving the on-appear network fetch.
/// Drives the preview / snapshot harness for both `mergedInto` (loser)
/// and `mergedFrom` (canonical) variants.
@available(iOS 17.0, *)
struct PersonDetailMergePreview: View {
    let person: PersonDetail

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                HStack(spacing: Theme.Spacing.md) {
                    PersonAvatar(name: person.canonicalName, isSelf: person.isSelf, size: 56)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(person.canonicalName)
                            .font(.title3.bold())
                            .foregroundStyle(Theme.textPrimary)
                            .lineLimit(2)
                        if let lastSeen = formatTimeAgo(person.lastSeen) {
                            Text("last seen \(lastSeen)")
                                .scaledFont(size: 11)
                                .foregroundStyle(Theme.textMuted)
                        }
                    }
                    Spacer()
                }
                if let target = person.mergedInto {
                    MergedIntoBanner(target: target, targetName: person.mergedIntoCanonicalName)
                }
                if let merged = person.mergedFrom, !merged.isEmpty {
                    MergedFromSummary(count: merged.count, onShowDetails: {})
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(person.canonicalName)
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.dark)
    }
}
#endif
#endif
