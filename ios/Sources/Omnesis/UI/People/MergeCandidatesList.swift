// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The suggestions over one loaded page. How a suggestion went, or why it did not go through, shows where the
/// suggestion stood, so the owner never has to look for it.
@available(iOS 17.0, *)
struct MergeCandidatesList: View {
    let page: MergeCandidatesPage
    @Binding var status: MergeCandidateStatus
    @Binding var query: String
    var paging = CursorPagingState()
    var onLoadMore: () -> Void = {}
    var onMerge: ([String]) async throws -> Void = { _ in }
    var onDismiss: ([String]) async throws -> Void = { _ in }
    /// Suggestions the owner settled on this visit, kept in their place once the gateway stops listing them.
    @State var settled: [SettledSuggestion] = []
    /// Why the last answer to a suggestion did not go through, by suggestion.
    @State var failures: [String: String] = [:]

    /// Everyone starts ticked, so only the people the owner unticked are kept.
    @State private var unticked: [String: Set<String>] = [:]
    @State private var busy: Set<String> = []
    @State private var folded: Set<String> = []
    @State private var dismissing: MergeCandidateCluster?
    @State private var opened: MergeRulePerson?

    private var isPending: Bool {
        status == .pending
    }

    private var clusters: [MergeCandidateCluster] {
        let done = isPending ? Set(settled.map(\.id)) : []
        let all = MergeCandidateCluster.build(from: page.items, dropSingletons: isPending).filter { !done.contains($0.id) }
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !needle.isEmpty else { return all }
        return all.filter { cluster in
            let words = [cluster.title] + cluster.members.map(\.canonicalName)
                + cluster.members.flatMap { ($0.aliases ?? []).map(\.alias) }
            return words.joined(separator: " ").lowercased().contains(needle)
        }
    }

    private enum Entry: Identifiable {
        case open(MergeCandidateCluster), settled(SettledSuggestion)

        var id: String {
            switch self {
            case .open(let cluster): cluster.id
            case .settled(let suggestion): suggestion.id
            }
        }
    }

    private var entries: [Entry] {
        var entries = clusters.map(Entry.open)
        guard isPending else { return entries }
        for suggestion in settled {
            entries.insert(.settled(suggestion), at: min(suggestion.position, entries.count))
        }
        return entries
    }

    var body: some View {
        Form {
            controls.groupedPageControls()
            if entries.isEmpty, !paging.hasPagingBoundary {
                emptyState
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            }
            ForEach(entries) { entry in
                Section {
                    switch entry {
                    case .open(let cluster): suggestion(cluster)
                    case .settled(let suggestion): GroupedOutcome(text: suggestion.text)
                    }
                }
                .groupedRows()
            }
            if paging.hasPagingBoundary {
                ListPagingFooter(state: paging, label: "Load more", retry: onLoadMore)
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            }
        }
        .groupedPage()
        .listSectionSpacing(Theme.Spacing.lg)
        .navigationDestination(item: $opened) { person in
            PersonDetailView(personId: person.id, presetName: person.canonicalName)
        }
        .alert(
            String(localized: "Not the same person?"),
            isPresented: Binding(get: { dismissing != nil }, set: { if !$0 { dismissing = nil } }),
            presenting: dismissing
        ) { cluster in
            Button(String(localized: "Dismiss suggestion"), role: .destructive) { dismiss(cluster) }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: { _ in
            Text(String(localized: "Omnesis won’t suggest merging them again."))
        }
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            if isPending {
                Text(String(localized: "Untick anyone who isn’t the same person, then merge the rest."))
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            MergeSearchField(text: $query, placeholder: String(localized: "Search people"))
            Picker(String(localized: "Show"), selection: $status) {
                ForEach(MergeCandidateStatus.allCases) { choice in
                    Text(verbatim: "\(choice.label) (\(count(choice).formatted()))").tag(choice)
                }
            }
            .pickerStyle(.segmented)
        }
    }

    private func count(_ status: MergeCandidateStatus) -> Int {
        status == .pending ? page.counts.pending : page.counts.denied
    }

    // MARK: One suggestion

    @ViewBuilder
    private func suggestion(_ cluster: MergeCandidateCluster) -> some View {
        let ticked = tickedIds(cluster)
        let isBusy = busy.contains(cluster.id)
        heading(cluster, ticked: ticked.count)
        if !folded.contains(cluster.id) {
            ForEach(cluster.members) { member in
                MergeCandidateMemberRow(
                    member: member,
                    ticked: isPending ? ticked.contains(member.id) : nil,
                    onToggle: { toggle(cluster.id, member.id) },
                    onOpen: { opened = member }
                )
                .disabled(isBusy)
            }
            ForEach(cluster.opinions) { opinion in
                MergeOpinionRow(opinion: opinion, showPair: cluster.candidateIds.count > 1)
            }
            if let failure = failures[cluster.id] { GroupedOutcome(text: failure, failed: true) }
            if isPending {
                GroupedAction(
                    title: ticked.count < 2
                        ? String(localized: "Merge")
                        : String(localized: "Merge \(ticked.count) people"),
                    running: isBusy
                ) { merge(cluster) }
                    .disabled(isBusy || ticked.count < 2)
                    .opacity(ticked.count < 2 ? 0.45 : 1)
                    .accessibilityIdentifier("merge.candidate.merge")
                GroupedAction(title: String(localized: "Not the same person…"), destructive: true) { dismissing = cluster }
                    .disabled(isBusy)
                    .accessibilityIdentifier("merge.candidate.dismiss")
            }
        }
    }

    private func heading(_ cluster: MergeCandidateCluster, ticked: Int) -> some View {
        let isFolded = folded.contains(cluster.id)
        return HStack(spacing: Theme.Spacing.sm) {
            Button { fold(cluster) } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(cluster.title).font(.headline).foregroundStyle(Theme.textPrimary)
                    if isPending {
                        Text(String(localized: "\(ticked) of \(cluster.members.count) selected"))
                            .font(.footnote)
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: Theme.tapTarget, alignment: .leading)
                .contentShape(Rectangle())
            }
            .accessibilityValue(String(localized: isFolded ? "Collapsed" : "Expanded"))
            if isPending, cluster.members.count > 2, !isFolded {
                let all = ticked == cluster.members.count
                Button(all ? String(localized: "Untick all") : String(localized: "Tick all")) {
                    unticked[cluster.id] = all ? Set(cluster.members.map(\.id)) : []
                }
                .font(.subheadline)
                .foregroundStyle(Theme.accent)
                .frame(minHeight: Theme.tapTarget)
                .disabled(busy.contains(cluster.id))
            }
            Button { fold(cluster) } label: {
                GroupedChevron()
                    .rotationEffect(.degrees(isFolded ? 0 : 90))
                    .frame(width: 28, height: Theme.tapTarget, alignment: .trailing)
                    .contentShape(Rectangle())
            }
            .accessibilityHidden(true)
        }
        .buttonStyle(.plain)
    }

    private func fold(_ cluster: MergeCandidateCluster) {
        withAnimation { folded.formSymmetricDifference([cluster.id]) }
    }

    private func tickedIds(_ cluster: MergeCandidateCluster) -> [String] {
        cluster.members.map(\.id).filter { unticked[cluster.id]?.contains($0) != true }
    }

    private func toggle(_ clusterId: String, _ personId: String) {
        unticked[clusterId, default: []].formSymmetricDifference([personId])
    }

    // MARK: Answering

    private func merge(_ cluster: MergeCandidateCluster) {
        let ids = tickedIds(cluster)
        guard ids.count >= 2 else { return }
        answer(cluster, saying: String(localized: "Merged \(ids.count) people. You can undo this in Merged people.")) {
            try await onMerge(ids)
        }
    }

    private func dismiss(_ cluster: MergeCandidateCluster) {
        answer(cluster, saying: String(localized: "Dismissed. Omnesis won’t suggest this again.")) {
            try await onDismiss(cluster.candidateIds)
        }
    }

    private func answer(_ cluster: MergeCandidateCluster, saying text: String, _ send: @escaping () async throws -> Void) {
        let position = entries.firstIndex { $0.id == cluster.id } ?? 0
        busy.insert(cluster.id)
        failures[cluster.id] = nil
        Task {
            defer { busy.remove(cluster.id) }
            do {
                try await send()
                settled.append(SettledSuggestion(id: cluster.id, position: position, text: text))
            } catch GatewayClient.Error.notFound {
                failures[cluster.id] = String(localized: "This suggestion is no longer there. Pull down to refresh.")
            } catch {
                failures[cluster.id] = peopleActionError(error)
            }
        }
    }

    @ViewBuilder private var emptyState: some View {
        if !query.isEmpty {
            ContentUnavailableView.search(text: query)
        } else if isPending {
            ContentUnavailableView(
                String(localized: "No possible duplicates"),
                systemImage: "checkmark.circle",
                description: Text(String(localized: "When two people look like the same person, Omnesis asks you here."))
            )
        } else {
            ContentUnavailableView(
                String(localized: "Nothing dismissed"),
                systemImage: "xmark.circle",
                description: Text(String(localized: "Suggestions you dismiss are listed here."))
            )
        }
    }
}

/// A suggestion the owner answered, and where on the page it stood.
struct SettledSuggestion: Identifiable {
    let id: String
    let position: Int
    let text: String
}

/// One person of a suggestion. The row ticks them; the mark at its end opens them.
@available(iOS 17.0, *)
private struct MergeCandidateMemberRow: View {
    private static let shownIdentifiers = 3

    let member: MergeRulePerson
    /// Nil where the suggestion can no longer be answered, and the whole row opens the person.
    let ticked: Bool?
    let onToggle: () -> Void
    let onOpen: () -> Void

    private var name: String {
        member.canonicalName.nilIfBlank ?? String(localized: "No name")
    }

    var body: some View {
        HStack(spacing: Theme.Spacing.sm) {
            Button(action: ticked == nil ? onOpen : onToggle) {
                HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.md) {
                    if let ticked {
                        Image(systemName: ticked ? "checkmark.circle.fill" : "circle")
                            .font(.title3)
                            .foregroundStyle(ticked ? Theme.accent : Theme.textMuted)
                    }
                    words
                    Spacer(minLength: 0)
                }
                .frame(minHeight: Theme.tapTarget)
                .contentShape(Rectangle())
            }
            .accessibilityAddTraits(ticked == true ? .isSelected : [])
            Button(action: onOpen) {
                GroupedChevron()
                    .frame(width: Theme.tapTarget, height: Theme.tapTarget, alignment: .trailing)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(String(localized: "Open \(name)"))
        }
        .buttonStyle(.plain)
    }

    private var words: some View {
        let identifiers = mergeIdentifiers(member)
        return VStack(alignment: .leading, spacing: 2) {
            Text(name).foregroundStyle(ticked == false ? Theme.textSecondary : Theme.textPrimary)
            Group {
                ForEach(identifiers.prefix(Self.shownIdentifiers), id: \.self) { Text(verbatim: $0) }
                if identifiers.count > Self.shownIdentifiers {
                    Text(String(localized: "and \(identifiers.count - Self.shownIdentifiers) more"))
                }
            }
            .font(.footnote)
            .foregroundStyle(Theme.textSecondary)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
#endif
