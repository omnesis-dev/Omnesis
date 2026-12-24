// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Everyone Omnesis shows as one person because two or more were merged, by the owner or by Omnesis itself.
@available(iOS 17.0, *)
struct MergeRulesView: View {
    @Environment(AppStore.self) private var store

    @State private var identities: [MergeIdentity] = []
    @State private var query = ""
    @State private var filter: MergeTriggerFilter = .all
    @State private var loading = true
    @State private var loadError: Error?
    @State private var paging = CursorPagingState()

    var body: some View {
        content
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle(String(localized: "Merged people"))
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
                context: "load merged people",
                error: loadError,
                onRetry: { Task { await load() } }
            )
        } else {
            MergedPeopleList(
                identities: identities,
                query: $query,
                filter: $filter,
                paging: paging,
                onLoadMore: { Task { await loadMore() } },
                onUndo: undo
            )
        }
    }

    /// Split `chosen` back into the people they were merged from, then reload. Says why when it did not work.
    private func undo(_ chosen: [MergeIdentity]) async -> String? {
        guard let client = store.search else { return peopleActionError(URLError(.cannotConnectToHost)) }
        var failure: String?
        do {
            try await undoMerges(
                chosen.flatMap(\.sources).map { MergeUndoTarget(ruleId: $0.id, groupId: $0.groupId) },
                deleteGroup: { try await client.deleteMergeRuleGroup(id: $0) },
                deleteRule: { try await client.deleteMergeRule(id: $0) }
            )
        } catch {
            failure = peopleActionError(error)
        }
        // A failure part-way leaves some merges undone, so the list is stale either way.
        await load()
        return failure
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

// MARK: - Who merged them

@available(iOS 17.0, *)
enum MergeTriggerFilter: String, CaseIterable, Identifiable {
    case all, user, system
    var id: String {
        rawValue
    }

    var label: String {
        switch self {
        case .all: String(localized: "All")
        case .user: String(localized: "By you")
        case .system: String(localized: "By Omnesis")
        }
    }
}

// MARK: - One merged person

/// One person and everyone merged into them.
@available(iOS 17.0, *)
struct MergeIdentity: Identifiable, Hashable {
    let id: String
    let person: MergeRulePerson?
    let name: String
    let canonicalEmail: String?
    let latest: String?
    let kinds: Set<String>
    let sources: [Source]

    struct Source: Identifiable, Hashable {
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

// MARK: - Shared search field

/// Search field styled to the portal's `.search-input` (magnifier + rounded
/// input on `bg-tertiary`). Shared by the merged people, possible duplicates and merge pages.
@available(iOS 17.0, *)
struct MergeSearchField: View {
    @Binding var text: String
    var placeholder: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.footnote)
                .foregroundStyle(Theme.textMuted)
            TextField(placeholder, text: $text)
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
                .textFieldStyle(.plain)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
        }
        .padding(.horizontal, 10)
        .frame(minHeight: Theme.tapTarget)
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
#Preview("Merged people") {
    NavigationStack {
        MergedPeopleList(
            identities: MergeIdentity.build(
                from: PreviewMocks.mergeRules,
                filter: .all,
                query: ""
            ),
            query: .constant(""),
            filter: .constant(.all),
            paging: CursorPagingState(nextCursor: "next")
        )
        .navigationTitle(String(localized: "Merged people"))
        .navigationBarTitleDisplayMode(.inline)
    }
    .environment(AppStore.preview())
}
#endif
#endif
