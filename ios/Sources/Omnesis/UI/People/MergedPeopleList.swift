// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Everyone who was merged. A row opens what was merged into that person; ticking rows offers to undo several at once.
@available(iOS 17.0, *)
struct MergedPeopleList: View {
    let identities: [MergeIdentity]
    @Binding var query: String
    @Binding var filter: MergeTriggerFilter
    var paging = CursorPagingState()
    var onLoadMore: () -> Void = {}
    /// Undoes these merges; answers with what went wrong, or nil.
    var onUndo: ([MergeIdentity]) async -> String? = { _ in nil }
    @State var selected: Set<String> = []
    @State var undoError: String?
    @State private var undoing = false
    @State private var confirming = false
    @State private var opened: MergeIdentity?

    /// The ticked people still in the list, which a search or filter may have shortened.
    private var chosen: [MergeIdentity] {
        identities.filter { selected.contains($0.id) }
    }

    private var hasNothing: Bool {
        identities.isEmpty && query.isEmpty && filter == .all && !paging.hasPagingBoundary
    }

    var body: some View {
        Form {
            if hasNothing {
                ContentUnavailableView(
                    String(localized: "Nobody is merged"),
                    systemImage: "person.2",
                    description: Text(String(localized: "When you or Omnesis merge two people, they are listed here."))
                )
                .listRowBackground(Color.clear)
            } else {
                controls.groupedPageControls()
                people
                if let undoError {
                    Section { GroupedOutcome(text: undoError, failed: true) }.groupedRows()
                }
                if !chosen.isEmpty || undoing {
                    Section {
                        GroupedActionRow(title: undoTitle(chosen.count), destructive: true, running: undoing) { confirming = true }
                            .disabled(undoing)
                            .accessibilityIdentifier("merge.rules.undoSelected")
                    }
                    .groupedRows()
                }
            }
        }
        .groupedPage()
        .listSectionSpacing(Theme.Spacing.lg)
        .navigationDestination(item: $opened) { MergedPersonView(identity: $0, onUndo: { await onUndo([$0]) }) }
        .undoMergeAlert(isPresented: $confirming, count: chosen.count) { undo(chosen) }
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            Text(String(localized: "People you or Omnesis merged into one. Undo a merge to split them again."))
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            MergeSearchField(text: $query, placeholder: String(localized: "Search people"))
            Picker(String(localized: "Show"), selection: $filter) {
                ForEach(MergeTriggerFilter.allCases) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented)
        }
    }

    @ViewBuilder private var people: some View {
        if identities.isEmpty, !paging.hasPagingBoundary {
            Text(String(localized: "Nobody matches."))
                .foregroundStyle(Theme.textSecondary)
                .frame(maxWidth: .infinity)
                .listRowBackground(Color.clear)
        } else {
            Section {
                ForEach(identities) { identity in
                    MergedPersonRow(
                        identity: identity,
                        ticked: selected.contains(identity.id),
                        onTick: { selected.formSymmetricDifference([identity.id]) },
                        onOpen: { opened = identity }
                    )
                    .disabled(undoing)
                }
            } header: {
                HStack {
                    heading
                    Spacer(minLength: Theme.Spacing.md)
                    if !identities.isEmpty { selectAll }
                }
            }
            .groupedRows()
            if paging.hasPagingBoundary {
                ListPagingFooter(state: paging, label: "Load more", retry: onLoadMore)
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            }
        }
    }

    private var heading: some View {
        let merges = identities.reduce(0) { $0 + $1.sources.count }
        let count = mergeCount(merges)
        // Further pages may hold more, so the count says what it covers.
        return Text(paging.countIsPartial ? String(localized: "\(count) loaded so far") : count)
            .font(.subheadline)
            .foregroundStyle(Theme.textSecondary)
            .textCase(nil)
    }

    private var selectAll: some View {
        let all = chosen.count == identities.count
        return Button(all ? String(localized: "Select none") : String(localized: "Select all")) {
            selected = all ? [] : Set(identities.map(\.id))
        }
        .font(.subheadline)
        .textCase(nil)
        .foregroundStyle(Theme.accent)
        .frame(minHeight: Theme.tapTarget)
        .disabled(undoing)
    }

    private func undo(_ targets: [MergeIdentity]) {
        undoing = true
        undoError = nil
        Task {
            undoError = await onUndo(targets)
            if undoError == nil { selected.subtract(targets.map(\.id)) }
            undoing = false
        }
    }
}

func mergeCount(_ count: Int) -> String {
    count == 1 ? String(localized: "1 merge") : String(localized: "\(count) merges")
}

private func undoTitle(_ count: Int) -> String {
    count == 1 ? String(localized: "Undo selected merge") : String(localized: "Undo \(count) selected merges")
}

@available(iOS 17.0, *)
extension View {
    fileprivate func undoMergeAlert(isPresented: Binding<Bool>, count: Int, onUndo: @escaping () -> Void) -> some View {
        alert(String(localized: "Undo merge?"), isPresented: isPresented) {
            Button(String(localized: "Undo"), role: .destructive, action: onUndo)
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(count == 1
                ? String(localized: "They will show as separate people again within a few seconds.")
                : String(localized: "Everyone in these \(count) merges will show as separate people again within a few seconds."))
        }
    }
}

@available(iOS 17.0, *)
private struct MergedPersonRow: View {
    let identity: MergeIdentity
    let ticked: Bool
    let onTick: () -> Void
    let onOpen: () -> Void

    var body: some View {
        HStack(spacing: Theme.Spacing.xs) {
            Button(action: onTick) {
                Image(systemName: ticked ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(ticked ? Theme.accent : Theme.textMuted)
                    .frame(width: Theme.tapTarget, height: Theme.tapTarget, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(String(localized: "Select \(identity.name)"))
            .accessibilityAddTraits(ticked ? .isSelected : [])
            Button(action: onOpen) {
                HStack(spacing: Theme.Spacing.md) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(identity.name).foregroundStyle(Theme.textPrimary)
                        if let email = identity.canonicalEmail, email != identity.name { caption(email) }
                        caption([mergeCount(identity.sources.count), identity.latest.flatMap { formatTimeAgo($0) }]
                            .compactMap(\.self).joined(separator: " · "))
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    GroupedChevron()
                }
                .frame(minHeight: Theme.tapTarget)
                .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] + Theme.tapTarget + Theme.Spacing.xs }
    }

    private func caption(_ text: String) -> some View {
        Text(verbatim: text).font(.footnote).foregroundStyle(Theme.textSecondary)
    }
}

/// One merged person: who was merged into them, why, and the way to split them again.
@available(iOS 17.0, *)
struct MergedPersonView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppStore.self) private var store
    let identity: MergeIdentity
    var onUndo: (MergeIdentity) async -> String? = { _ in nil }
    @State var failure: String?
    @State private var undoing = false
    @State private var confirming = false
    @State private var open: Set<String> = []

    var body: some View {
        Form {
            Section {
                PageHeader(title: identity.name, detail: identity.canonicalEmail.flatMap { $0 == identity.name ? nil : $0 })
            }
            if let person = identity.person {
                Section {
                    NavigationLink {
                        PersonDetailView(personId: person.id, presetName: identity.name)
                    } label: {
                        GroupedRow(title: String(localized: "View \(identity.name)"), symbol: "person")
                    }
                }
                .groupedRows()
            }
            Section {
                ForEach(identity.sources) { merged($0) }
            } header: {
                GroupHeading(String(localized: "Merged into this person"), count: identity.sources.count)
            }
            .groupedRows()
            Section {
                if let failure { GroupedOutcome(text: failure, failed: true) }
                GroupedActionRow(
                    title: identity.sources.count == 1
                        ? String(localized: "Undo this merge") : String(localized: "Undo these merges"),
                    destructive: true,
                    running: undoing
                ) { confirming = true }
                    .disabled(undoing)
                    .accessibilityIdentifier("merge.group.undo")
            }
            .groupedRows()
        }
        .groupedPage()
        .listSectionSpacing(Theme.Spacing.lg)
        .navigationTitle(String(localized: "Merged person"))
        .navigationBarTitleDisplayMode(.inline)
        .undoMergeAlert(isPresented: $confirming, count: 1, onUndo: undo)
        .omnesisColorScheme()
    }

    @ViewBuilder
    private func merged(_ source: MergeIdentity.Source) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            HStack(spacing: Theme.Spacing.md) {
                GroupedRow(title: source.name ?? source.alias, caption: source.name == nil ? nil : source.alias)
                Spacer(minLength: 0)
                if !source.sourceIds.isEmpty {
                    PersonSourceStrip(sourceIds: source.sourceIds, store: store, max: 4, size: 16)
                }
            }
            // An automatic merge's own reason is made of scores, which are under Technical details.
            if let reason = source.judgement == nil ? source.reason : JudgementOutcome.merged.sentence {
                Text(reason)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        if let judgement = source.judgement {
            GroupedDisclosure(
                title: String(localized: "Technical details"),
                identifier: "merge.judgement",
                isExpanded: Binding(
                    get: { open.contains(source.id) },
                    set: { if $0 { open.insert(source.id) } else { open.remove(source.id) } }
                )
            ) {
                MergeJudgementDetails(judgement: judgement)
            }
        }
    }

    private func undo() {
        undoing = true
        failure = nil
        Task {
            failure = await onUndo(identity)
            undoing = false
            if failure == nil { dismiss() }
        }
    }
}
#endif
