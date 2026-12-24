// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The merges in force — mirrors the portal's Merge rules tab
/// (`packages/gateway/portal/js/views/merge-rules.js`).
///
/// Each row is a *merged identity* (the surviving canonical person); expanding
/// it reveals the source aliases that were merged into it — the aliases that
/// triggered each merge. A `User` / `System` segmented filter sits at the top
/// (the per-row trigger badge is gone), and the same alias-nesting and search
/// the portal uses keep the list scannable. Ticking identities offers to undo
/// their merges, which splits them back apart.
@available(iOS 17.0, *)
struct MergeRulesView: View {
    @Environment(AppStore.self) private var store

    @State private var identities: [MergeIdentity] = []
    @State private var query = ""
    @State private var filter: MergeTriggerFilter = .all
    @State private var loading = true
    @State private var loadError: Error?
    @State private var paging = CursorPagingState()
    @State private var undoing = false
    @State private var undoError: String?

    var body: some View {
        content
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle("Merge rules")
            .navigationBarTitleDisplayMode(.inline)
            .refreshable { await load() }
            .task(id: "\(filter.rawValue):\(query)") {
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled else { return }
                await load()
            }
            .omnesisColorScheme()
    }

    @ViewBuilder
    private var content: some View {
        if loading, identities.isEmpty {
            LoadingSkeleton(style: .list).page
        } else if let loadError, identities.isEmpty {
            GatewayErrorView(
                context: "load merge rules",
                error: loadError,
                onRetry: { Task { await load() } }
            )
        } else {
            MergeRulesList(
                identities: identities,
                query: $query,
                filter: $filter,
                paging: paging,
                onLoadMore: { Task { await loadMore() } },
                undoing: undoing,
                undoError: undoError,
                onUndo: undo
            )
        }
    }

    /// Split `chosen` back into the people they were merged from, then reload.
    private func undo(_ chosen: [MergeIdentity]) async {
        guard let client = store.search, !undoing else { return }
        undoing = true
        undoError = nil
        do {
            try await undoMerges(
                chosen.flatMap(\.sources).map { MergeUndoTarget(ruleId: $0.id, groupId: $0.groupId) },
                deleteGroup: { try await client.deleteMergeRuleGroup(id: $0) },
                deleteRule: { try await client.deleteMergeRule(id: $0) }
            )
        } catch {
            undoError = String(localized: "Failed to undo merge: \(peopleActionError(error))")
        }
        undoing = false
        // A failure part-way leaves some merges undone, so the list is stale either way.
        await load()
    }

    private func load() async {
        let request = paging.beginRefresh()
        guard let client = store.search else {
            loadError = URLError(.cannotConnectToHost)
            loading = false
            paging.failRefresh(request)
            return
        }
        loading = true
        do {
            let page = try await client.listMergeRuleGroups(
                limit: 25,
                query: query,
                kind: filter == .all ? nil : filter.rawValue
            )
            guard paging.owns(request) else { return }
            identities = page.items.map(MergeIdentity.init)
            loadError = nil
            loading = false
            paging.finishRefresh(request, nextCursor: page.pageInfo.nextCursor)
        } catch GatewayClient.Error.notFound {
            // Older gateways only expose a flat unpaged endpoint. Keep that
            // compatibility path functional; new gateways use whole-group
            // pages so cards can never be split at a cursor boundary.
            do {
                let rules = try await client.listMergeRules()
                    .sorted { ($0.createdAt ?? "") > ($1.createdAt ?? "") }
                guard paging.owns(request) else { return }
                identities = MergeIdentity.build(from: rules, filter: filter, query: query)
                loadError = nil
                loading = false
                paging.finishRefresh(request, nextCursor: nil)
            } catch {
                guard paging.owns(request) else { return }
                loadError = error
                loading = false
                paging.failRefresh(request)
            }
        } catch {
            guard paging.owns(request) else { return }
            loadError = error
            loading = false
            paging.failRefresh(request)
        }
    }

    private func loadMore() async {
        guard let client = store.search else { return }
        guard let request = paging.beginLoadMore() else { return }
        do {
            let page = try await client.listMergeRuleGroups(
                limit: 25,
                cursor: request.cursor,
                query: query,
                kind: filter == .all ? nil : filter.rawValue
            )
            guard paging.owns(request) else { return }
            let fresh = appendUnique(
                page.items.map(MergeIdentity.init),
                to: &identities,
                id: \.id
            )
            paging.finishLoadMore(
                request,
                nextCursor: page.pageInfo.nextCursor,
                madeProgress: !fresh.isEmpty
            )
        } catch {
            paging.failLoadMore(request, error: error)
        }
    }
}

// MARK: - Trigger filter

@available(iOS 17.0, *)
enum MergeTriggerFilter: String, CaseIterable, Identifiable {
    case all, user, system
    var id: String {
        rawValue
    }

    var label: String {
        switch self {
        case .all: "All"
        case .user: "User"
        case .system: "System"
        }
    }
}

// MARK: - List (shared with the preview wrapper)

/// Pure layout over a fixed `rules` array so the snapshot test exercises the
/// same view tree the live screen renders. Owns the search + trigger-filter
/// state and the per-identity expand/collapse set locally.
@available(iOS 17.0, *)
struct MergeRulesList: View {
    let identities: [MergeIdentity]
    @Binding var query: String
    @Binding var filter: MergeTriggerFilter
    var paging = CursorPagingState()
    var onLoadMore: () -> Void = {}
    var undoing = false
    var undoError: String?
    var onUndo: ([MergeIdentity]) async -> Void = { _ in }
    @State var selected: Set<String> = []
    @State private var collapsed: Set<String> = []
    @State private var pendingUndo: [MergeIdentity]?

    /// The ticked identities still in the list, which a search or filter may have shortened.
    private var chosen: [MergeIdentity] {
        identities.filter { selected.contains($0.id) }
    }

    var body: some View {
        if identities.isEmpty, query.isEmpty, filter == .all,
           !paging.hasPagingBoundary {
            emptyState
        } else {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    statsBar
                    MergeSearchField(text: $query, placeholder: "Search people or emails")
                    Picker("Trigger", selection: $filter) {
                        ForEach(MergeTriggerFilter.allCases) { trigger in
                            Text(trigger.label).tag(trigger)
                        }
                    }
                    .pickerStyle(.segmented)
                    if let undoError {
                        Text(undoError)
                            .scaledFont(size: 12)
                            .foregroundStyle(Theme.danger)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if !identities.isEmpty { selectionBar }
                    if identities.isEmpty, !paging.hasPagingBoundary {
                        noMatchState
                    } else {
                        ForEach(identities) { identity in
                            MergeIdentityCard(
                                identity: identity,
                                expanded: !collapsed.contains(identity.id),
                                onToggle: { toggleCollapse(identity.id) },
                                selected: selected.contains(identity.id),
                                onSelect: { selected.formSymmetricDifference([identity.id]) },
                                onUndo: { pendingUndo = [identity] }
                            )
                            .disabled(undoing)
                        }
                    }
                    ListPagingFooter(
                        state: paging,
                        label: "Load more merge rules",
                        retry: onLoadMore
                    )
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(Theme.Spacing.lg)
            }
            .alert(
                String(localized: "Undo merge?"),
                isPresented: Binding(get: { pendingUndo != nil }, set: { if !$0 { pendingUndo = nil } }),
                presenting: pendingUndo
            ) { targets in
                Button(String(localized: "Undo"), role: .destructive) {
                    selected.subtract(targets.map(\.id))
                    Task { await onUndo(targets) }
                }
                Button(String(localized: "Cancel"), role: .cancel) {}
            } message: { targets in
                Text(targets.count == 1
                    ? String(localized: "Undo this merge? Its source identities split back apart within a few seconds.")
                    : String(localized: "Undo \(targets.count) merges? Their source identities split back apart within a few seconds."))
            }
        }
    }

    private var selectionBar: some View {
        HStack(spacing: Theme.Spacing.md) {
            Button(chosen.count == identities.count ? String(localized: "Clear") : String(localized: "Select all")) {
                selected = chosen.count == identities.count ? [] : Set(identities.map(\.id))
            }
            .foregroundStyle(Theme.accent)
            Spacer(minLength: 0)
            if undoing {
                ProgressView().controlSize(.small)
            } else if !chosen.isEmpty {
                Text(String(localized: "\(chosen.count) selected"))
                    .foregroundStyle(Theme.textSecondary)
                Button(String(localized: "Undo")) { pendingUndo = chosen }
                    .foregroundStyle(Theme.danger)
                    .accessibilityIdentifier("merge.rules.undoSelected")
            }
        }
        .scaledFont(size: 13, weight: .semibold)
        .frame(minHeight: Theme.tapTarget)
        .disabled(undoing)
    }

    private func toggleCollapse(_ id: String) {
        if collapsed.contains(id) { collapsed.remove(id) } else { collapsed.insert(id) }
    }

    private var emptyState: some View {
        VStack(spacing: 10) {
            Image(systemName: "arrow.triangle.merge")
                .font(.system(size: 36))
                .foregroundStyle(Theme.textMuted)
            Text("No merge rules")
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
            Text("Your people graph has no applied merges yet. Auto-detected duplicates and operator-issued merges show up here.")
                .font(.footnote)
                .multilineTextAlignment(.center)
                .foregroundStyle(Theme.textSecondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding()
    }

    private var noMatchState: some View {
        Text("No merge rules match the current search or filter.")
            .font(.footnote)
            .foregroundStyle(Theme.textMuted)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.vertical, Theme.Spacing.xl)
    }

    private var statsBar: some View {
        let ruleCount = identities.reduce(0) { $0 + $1.sources.count }
        let userCount = identities.filter { $0.kinds.contains("user") }.count
        let systemCount = identities.filter { $0.kinds.contains("system") }.count
        return VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            if paging.countIsPartial {
                Text("LOADED RESULTS")
                    .scaledFont(size: 9, weight: .semibold)
                    .tracking(0.5)
                    .foregroundStyle(Theme.textMuted)
            }
            HStack(spacing: Theme.Spacing.md) {
                statChip(value: identities.count, label: identities.count == 1 ? "group" : "groups")
                statChip(value: ruleCount, label: ruleCount == 1 ? "rule" : "rules")
                statChip(value: userCount, label: "user")
                statChip(value: systemCount, label: "system")
                Spacer(minLength: 0)
            }
        }
    }

    private func statChip(value: Int, label: String) -> some View {
        HStack(spacing: 4) {
            Text("\(value)")
                .scaledFont(size: 13, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .monospacedDigit()
            Text(label)
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textMuted)
        }
    }
}

// MARK: - Merged-identity model

/// A surviving canonical identity and the source aliases merged into it. Built
/// from the flat rule list (filtered by trigger + search), grouping every rule
/// by its winner person — mirrors the portal's `buildIdentities`.
@available(iOS 17.0, *)
struct MergeIdentity: Identifiable {
    let id: String
    let person: MergeRulePerson?
    let name: String
    let canonicalEmail: String?
    let latest: String?
    let kinds: Set<String>
    let sources: [Source]

    struct Source: Identifiable {
        let id: String
        let alias: String
        let aliasType: String
        let name: String?
        let sourceIds: [String]
        /// Why the rule exists — user-entered, or the system tier's
        /// (auto-approval / background-agent adjudication) rationale.
        let reason: String?
        /// Shared by every rule one cluster merge recorded.
        var groupId: String?
        var judgement: MergeJudgement?
    }

    init(_ group: MergeRuleGroup) {
        id = group.key
        person = group.person
        name = group.name
        canonicalEmail = group.canonicalEmail
        latest = group.latest
        kinds = Set(group.kinds)
        sources = group.sources.map {
            Source(
                id: $0.ruleId,
                alias: $0.alias,
                aliasType: $0.aliasType,
                name: $0.name,
                sourceIds: $0.sourceIds,
                reason: $0.reason,
                groupId: $0.groupId,
                judgement: $0.judgement
            )
        }
    }

    init(
        id: String,
        person: MergeRulePerson?,
        name: String,
        canonicalEmail: String?,
        latest: String?,
        kinds: Set<String>,
        sources: [Source]
    ) {
        self.id = id
        self.person = person
        self.name = name
        self.canonicalEmail = canonicalEmail
        self.latest = latest
        self.kinds = kinds
        self.sources = sources
    }

    static func bestEmail(_ person: MergeRulePerson?) -> String? {
        (person?.aliases ?? []).first { $0.aliasType == "email" }?.alias
    }

    static func build(from rules: [MergeRule], filter: MergeTriggerFilter, query: String) -> [MergeIdentity] {
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()

        struct Acc {
            var person: MergeRulePerson?
            var name: String
            var canonicalEmail: String?
            var latest: String?
            var kinds: Set<String>
            var sources: [Source]
        }
        var order: [String] = []
        var byKey: [String: Acc] = [:]

        for rule in rules {
            if filter != .all, rule.kind != filter.rawValue { continue }

            let winnerIsA = rule.winnerSide == "a"
            let winner = (winnerIsA ? rule.resolvedSideA : rule.resolvedSideB)?.first
            let loser = (winnerIsA ? rule.resolvedSideB : rule.resolvedSideA)?.first
            let winnerSide = winnerIsA ? rule.sideA : rule.sideB
            let loserSide = winnerIsA ? rule.sideB : rule.sideA

            // A rule that already collapsed onto a single identity is dropped —
            // the eval pass auto-deletes these and a self-merge row would mislead.
            if let winnerId = winner?.id, winnerId == loser?.id { continue }

            if !needle.isEmpty {
                let hay = [
                    winner?.canonicalName, loser?.canonicalName,
                    bestEmail(winner), loserSide.alias, winnerSide.alias,
                ].compactMap { $0 }.joined(separator: " ").lowercased()
                if !hay.contains(needle) { continue }
            }

            let key = winner?.id ?? "\(winnerSide.aliasType)=\(winnerSide.alias)"
            let displayName = winner?.canonicalName.nilIfBlank
                ?? "\(winnerSide.aliasType)=\(winnerSide.alias)"
            let source = Source(
                id: rule.id,
                alias: loserSide.alias,
                aliasType: loserSide.aliasType,
                name: loser?.canonicalName.nilIfBlank,
                sourceIds: loser?.sourceIds ?? [],
                reason: rule.reason?.nilIfBlank,
                groupId: rule.groupId
            )

            if byKey[key] == nil {
                order.append(key)
                byKey[key] = Acc(
                    person: winner,
                    name: displayName,
                    canonicalEmail: bestEmail(winner),
                    latest: rule.createdAt,
                    kinds: [rule.kind],
                    sources: [source]
                )
            } else {
                byKey[key]?.sources.append(source)
                byKey[key]?.kinds.insert(rule.kind)
                if let created = rule.createdAt, (byKey[key]?.latest ?? "") < created {
                    byKey[key]?.latest = created
                }
            }
            if byKey[key]?.canonicalEmail == nil, loserSide.aliasType == "email" {
                byKey[key]?.canonicalEmail = loserSide.alias
            }
        }

        return order.compactMap { key in
            guard let acc = byKey[key] else { return nil }
            return MergeIdentity(
                id: key,
                person: acc.person,
                name: acc.name,
                canonicalEmail: acc.canonicalEmail,
                latest: acc.latest,
                kinds: acc.kinds,
                sources: acc.sources
            )
        }
    }
}

// MARK: - Identity card

@available(iOS 17.0, *)
struct MergeIdentityCard: View {
    @Environment(AppStore.self) private var store
    let identity: MergeIdentity
    let expanded: Bool
    let onToggle: () -> Void
    let selected: Bool
    let onSelect: () -> Void
    let onUndo: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                checkbox
                summary
            }
            if expanded {
                VStack(spacing: 0) {
                    ForEach(identity.sources) { source in
                        Divider().overlay(Theme.borderLight)
                        sourceRow(source)
                    }
                    Divider().overlay(Theme.borderLight)
                    actions
                }
            }
        }
        .mergeCard()
    }

    private var checkbox: some View {
        Button(action: onSelect) {
            Image(systemName: selected ? "checkmark.square.fill" : "square")
                .font(.system(size: 18))
                .foregroundStyle(selected ? Theme.accent : Theme.textMuted)
                .frame(width: Theme.tapTarget, height: Theme.tapTarget)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(String(localized: "Select merged identity"))
        .accessibilityValue(identity.name)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var actions: some View {
        HStack(spacing: Theme.Spacing.md) {
            if let person = identity.person {
                NavigationLink {
                    PersonDetailView(personId: person.id, presetName: identity.name)
                } label: {
                    Text(String(localized: "Open \(identity.name)"))
                        .foregroundStyle(Theme.accent)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            Button(String(localized: "Undo"), action: onUndo)
                .foregroundStyle(Theme.danger)
        }
        .buttonStyle(.plain)
        .scaledFont(size: 13, weight: .semibold)
        .frame(minHeight: Theme.tapTarget)
        .padding(.horizontal, Theme.Spacing.md)
    }

    private var summary: some View {
        Button(action: onToggle) {
            HStack(spacing: Theme.Spacing.sm) {
                Image(systemName: expanded ? "chevron.down" : "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Theme.textMuted)
                    .frame(width: 12)
                PersonAvatar(name: identity.name, isSelf: false, size: 28)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(identity.name)
                            .scaledFont(size: 14, weight: .semibold)
                            .foregroundStyle(identity.person == nil ? Theme.textSecondary : Theme.accent)
                            .lineLimit(1)
                        Text("\(identity.sources.count) \(identity.sources.count == 1 ? "rule" : "rules")")
                            .scaledFont(size: 10.5)
                            .foregroundStyle(Theme.textMuted)
                    }
                    if let email = identity.canonicalEmail {
                        Text(email)
                            .scaledFont(size: 11, design: .monospaced)
                            .foregroundStyle(Theme.textSecondary)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let when = identity.latest.flatMap({ formatTimeAgo($0) }) {
                    Text(when)
                        .scaledFont(size: 11)
                        .foregroundStyle(Theme.textMuted)
                }
            }
            .padding(.vertical, Theme.Spacing.md)
            .padding(.trailing, Theme.Spacing.md)
        }
        .buttonStyle(.plain)
    }

    private func sourceRow(_ source: MergeIdentity.Source) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            sourceLine(source)
            if let judgement = source.judgement {
                MergeJudgementCard(judgement: judgement)
                    .padding([.horizontal, .bottom], Theme.Spacing.md)
            }
        }
        .background(Theme.bgPrimary.opacity(0.4))
    }

    private func sourceLine(_ source: MergeIdentity.Source) -> some View {
        HStack(spacing: Theme.Spacing.sm) {
            Text("↳")
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textMuted)
            VStack(alignment: .leading, spacing: 1) {
                Text(source.alias)
                    .scaledFont(size: 11.5, design: .monospaced)
                    .foregroundStyle(Theme.textSecondary)
                    .lineLimit(1)
                if let name = source.name {
                    Text(name)
                        .scaledFont(size: 10.5)
                        .foregroundStyle(Theme.textMuted)
                        .lineLimit(1)
                }
                if let reason = source.reason {
                    Text(reason)
                        .scaledFont(size: 10.5)
                        .italic()
                        .foregroundStyle(Theme.textMuted)
                        .lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if !source.sourceIds.isEmpty {
                PersonSourceStrip(sourceIds: source.sourceIds, store: store, max: 4, size: 13)
            }
        }
        .padding(.horizontal, Theme.Spacing.md)
        .padding(.vertical, Theme.Spacing.sm)
        .padding(.leading, Theme.Spacing.lg)
    }
}

// MARK: - Shared search field

/// Search field styled to the portal's `.search-input` (magnifier + rounded
/// input on `bg-tertiary`). Shared by the Merge rules + Candidates lists.
@available(iOS 17.0, *)
struct MergeSearchField: View {
    @Binding var text: String
    var placeholder: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 13))
                .foregroundStyle(Theme.textMuted)
            TextField(placeholder, text: $text)
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
                .textFieldStyle(.plain)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .background(Theme.bgTertiary)
        .overlay(
            RoundedRectangle(cornerRadius: Theme.Radius.medium)
                .stroke(Theme.border, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Merge rules — list") {
    NavigationStack {
        MergeRulesList(
            identities: MergeIdentity.build(
                from: PreviewMocks.mergeRules,
                filter: .all,
                query: ""
            ),
            query: .constant(""),
            filter: .constant(.all),
            paging: CursorPagingState(nextCursor: "next")
        )
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle("Merge rules")
        .navigationBarTitleDisplayMode(.inline)
    }
    .environment(AppStore.preview())
}
#endif
#endif
