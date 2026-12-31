// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// One merged person from `GET /people/merge-rule-groups`, with the judge's verdict on each merge
/// into it, which the shared `MergeRuleGroup` leaves out.
struct DesktopMergeRuleCard: Decodable, Identifiable {
    let group: MergeRuleGroup
    /// The judge's verdict per rule id, for the merges the judge made.
    let judgements: [String: DesktopMergeJudgement]

    var id: String { group.key }

    private enum CodingKeys: String, CodingKey { case sources }
    private struct Source: Decodable {
        let ruleId: String
        let judgement: DesktopMergeJudgement?
    }

    init(from decoder: Decoder) throws {
        group = try MergeRuleGroup(from: decoder)
        let sources = try decoder.container(keyedBy: CodingKeys.self).decodeIfPresent([Source].self, forKey: .sources) ?? []
        judgements = Dictionary(sources.compactMap { source in source.judgement.map { (source.ruleId, $0) } }) { first, _ in first }
    }

    /// What undoing these cards deletes: a cluster merge's whole group at once, and other rules one by one.
    static func undoTargets(_ cards: [DesktopMergeRuleCard]) -> (groupIds: [String], ruleIds: [String]) {
        var groups: [String] = []
        var rules: [String] = []
        for source in cards.flatMap(\.group.sources) {
            if let group = source.groupId {
                if !groups.contains(group) { groups.append(group) }
            } else if !rules.contains(source.ruleId) {
                rules.append(source.ruleId)
            }
        }
        return (groups, rules)
    }
}

enum DesktopMergeRuleKind: String, CaseIterable, Identifiable {
    case all, user, system
    var id: String { rawValue }
    var title: String {
        switch self {
        case .all: "All"
        case .user: "By You"
        case .system: "By Omnesis"
        }
    }
}

@MainActor @Observable
final class DesktopMergeRulesModel {
    var cards: [DesktopMergeRuleCard] = []
    var loaded = false
    var failure: String?
    var selected: Set<String> = []
    private var nextCursor: String?
    private var generation = UUID()
    private var displayed: DesktopPeopleRequest?

    func matches(_ request: DesktopPeopleRequest) -> Bool {
        loaded && displayed == request
    }

    init(cards: [DesktopMergeRuleCard] = [], loaded: Bool = false) {
        self.cards = cards
        self.loaded = loaded
        if loaded { displayed = DesktopPeopleRequest(contextID: nil, query: "", filter: DesktopMergeRuleKind.all.rawValue) }
    }

    var hasMore: Bool { nextCursor != nil }

    private struct Page: Decodable {
        let items: [DesktopMergeRuleCard]
        let pageInfo: PageInfo?
    }

    func load(kind: DesktopMergeRuleKind, query: String, context: DesktopAPIContext) async {
        let current = UUID()
        generation = current
        let request = DesktopPeopleRequest(contextID: context.id, query: query, filter: kind.rawValue)
        do {
            let page = try await fetch(kind: kind, query: query, cursor: nil, context: context)
            guard generation == current, !Task.isCancelled, context.isCurrent else { return }
            cards = page.items
            nextCursor = page.pageInfo?.nextCursor
            selected = []
            failure = nil
        } catch {
            guard generation == current, !Task.isCancelled, context.isCurrent, !DesktopPlainFailure.isCancellation(error) else { return }
            if displayed != request {
                cards = []
                nextCursor = nil
                selected = []
            }
            failure = DesktopPlainFailure.message(error, fallback: "Merge decisions could not be loaded.")
        }
        displayed = request
        loaded = true
    }

    func loadMore(kind: DesktopMergeRuleKind, query: String, context: DesktopAPIContext) async throws {
        let request = DesktopPeopleRequest(contextID: context.id, query: query, filter: kind.rawValue)
        guard matches(request), let cursor = nextCursor else { return }
        let current = generation
        let page = try await fetch(kind: kind, query: query, cursor: cursor, context: context)
        guard current == generation, nextCursor == cursor, !Task.isCancelled, context.isCurrent else { return }
        let known = Set(cards.map(\.id))
        cards += page.items.filter { !known.contains($0.id) }
        nextCursor = page.pageInfo?.nextCursor
    }

    private func fetch(kind: DesktopMergeRuleKind, query: String, cursor: String?, context: DesktopAPIContext) async throws -> Page {
        var path = "people/merge-rule-groups?limit=25"
        if kind != .all { path += "&kind=\(kind.rawValue)" }
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        if !trimmed.isEmpty { path += "&q=" + (try pathPart(trimmed)) }
        if let cursor { path += "&cursor=" + (try pathPart(cursor)) }
        return try await context.request("GET", path)
    }

    /// Undoes the merges behind `keys`, then lists the decisions again.
    func undo(_ keys: Set<String>, kind: DesktopMergeRuleKind, query: String, context: DesktopAPIContext) async throws {
        let targets = DesktopMergeRuleCard.undoTargets(cards.filter { keys.contains($0.id) })
        do {
            for group in targets.groupIds {
                try await context.mutate("DELETE", "people/merge-rules/group/" + (try pathPart(group)))
            }
            for rule in targets.ruleIds {
                try await context.mutate("DELETE", "people/merge-rules/" + (try pathPart(rule)))
            }
        } catch {
            if DesktopPlainFailure.isCancellation(error) { throw error }
            // Some of several may be undone even when another failed.
            await load(kind: kind, query: query, context: context)
            throw DesktopAPIError.message(DesktopPlainFailure.message(error, fallback: "The merge could not be undone. Try again."))
        }
        await load(kind: kind, query: query, context: context)
    }
}

/// Merge decisions: every person made of several identities, who merged them (you or Omnesis), and
/// an undo for each, or for several at once.
struct DesktopMergeRulesView: View {
    @Environment(DesktopStore.self) private var store
    var context: DesktopAPIContext?
    @State private var model: DesktopMergeRulesModel
    @State private var kind = DesktopMergeRuleKind.all
    @State private var query = ""
    @State private var confirming: Set<String>?
    @StateObject private var actions = DesktopActionRunner()
    @FocusState private var searchFocused: Bool

    @MainActor init(context: DesktopAPIContext? = nil, model: DesktopMergeRulesModel? = nil) {
        self.context = context
        _model = State(initialValue: model ?? DesktopMergeRulesModel())
    }

    private var request: DesktopPeopleRequest {
        DesktopPeopleRequest(contextID: context?.id, query: query, filter: kind.rawValue)
    }

    var body: some View {
        DesktopPage(title: "Merge decisions", subtitle: "People made of several identities, and who decided each merge.") {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                DesktopSearchField(prompt: "Search names or addresses", text: $query, focused: $searchFocused,
                                   identifier: "merge-rules-search") {}
                    .frame(maxWidth: 360)
                Picker("Made", selection: $kind) {
                    ForEach(DesktopMergeRuleKind.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented).controlSize(.large).labelsHidden().fixedSize()
                .frame(height: DesktopDesignTokens.Control.height)
                .accessibilityIdentifier("merge-rules-kind")
                Spacer()
                if model.matches(request), !model.selected.isEmpty {
                    Button("Undo \(model.selected.count) Selected…") { confirming = model.selected }
                        .accessibilityIdentifier("merge-rules-undo-selected")
                }
            }
            if case let .failed(message) = actions.phase("undo") { DesktopInlineFailure(message: message) }
            if actions.isWorking("undo") { DesktopStatusCard(kind: .working, title: "Undoing…") }
            if !model.matches(request) {
                DesktopLoadingRows(count: 4, style: .cards)
                    .accessibilityIdentifier("merge-cards-loading")
            } else if let failure = model.failure, model.cards.isEmpty {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") {
                    context?.run { scope in await model.load(kind: kind, query: query, context: scope) }
                }
            } else if model.cards.isEmpty {
                DesktopEmptyState(symbol: "person.2", title: query.isEmpty ? "No merges yet" : "No merge matches “\(query)”",
                                  message: "Merges you or Omnesis make are listed here, each with an undo.")
            } else {
                if let failure = model.failure { DesktopInlineFailure(message: failure) }
                LazyVStack(spacing: DesktopDesignTokens.Space.section) {
                    ForEach(model.cards) { card in
                        DesktopMergeRuleCardView(card: card, model: model, undo: { confirming = [card.id] })
                    }
                }
                if model.hasMore {
                    DesktopActionButton(title: "Load More", workingTitle: "Loading…") {
                        guard let context else { return }
                        try await model.loadMore(kind: kind, query: query, context: context)
                    }
                }
            }
        }
        .disabled(actions.isWorking("undo"))
        .task(id: request) {
            guard let context else { return }
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await model.load(kind: kind, query: query, context: context)
        }
        .confirmationDialog(
            confirming?.count == 1 ? "Undo this merge?" : "Undo \(confirming?.count ?? 0) merges?",
            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
            titleVisibility: .visible,
            presenting: confirming
        ) { keys in
            Button("Undo", role: .destructive) {
                guard let context else { return }
                actions.run("undo") { try await model.undo(keys, kind: kind, query: query, context: context) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("The identities become separate people again within a few seconds.")
        }
    }
}

/// One merged person: its name and address, how many merges made it and when, and, when opened,
/// each identity merged into it with its sources and why.
private struct DesktopMergeRuleCardView: View {
    @Environment(DesktopStore.self) private var store
    let card: DesktopMergeRuleCard
    let model: DesktopMergeRulesModel
    let undo: () -> Void
    @State private var expanded = false

    var body: some View {
        let group = card.group
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Toggle(isOn: Binding(get: { model.selected.contains(card.id) },
                                     set: { if $0 { model.selected.insert(card.id) } else { model.selected.remove(card.id) } })) { EmptyView() }
                    .toggleStyle(.desktopCheckbox).labelsHidden().accessibilityLabel("Select \(group.name)")
                DesktopAvatar(name: group.name, size: 28)
                VStack(alignment: .leading, spacing: 1) {
                    Text(group.name).font(DesktopDesignTokens.Typography.body.weight(.semibold))
                    Text(Self.summary(group)).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                }
                Spacer()
                Button("Undo Merge", action: undo).buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("merge-rule-undo-" + card.id)
                Button { expanded.toggle() } label: {
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .frame(width: DesktopDesignTokens.Control.iconTarget, height: DesktopDesignTokens.Control.iconTarget)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(DesktopTheme.secondary)
                .accessibilityIdentifier("merge-rule-expand-" + card.id)
                .accessibilityLabel(expanded ? "Hide the merged identities" : "Show the merged identities")
            }
            if expanded {
                LazyVStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                    ForEach(group.sources) { source in sourceRow(source) }
                }
            }
        }
        .padding(DesktopDesignTokens.Space.regular)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("merge-rule-card-" + card.id)
    }

    /// "maya@example.com · 3 merges · 2 days ago".
    static func summary(_ group: MergeRuleGroup) -> String {
        let count = group.sources.count == 1 ? "1 merge" : "\(group.sources.count) merges"
        let when = DesktopFriendlyDate.relative(DesktopFriendlyDate.parse(group.latest))
        return [group.canonicalEmail, count, when].compactMap { $0 }.joined(separator: " · ")
    }

    private func sourceRow(_ source: MergeRuleGroupSource) -> some View {
        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
            Image(systemName: "arrow.turn.down.right").foregroundStyle(DesktopTheme.decorative).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(source.alias).font(DesktopDesignTokens.Typography.secondary.monospaced()).textSelection(.enabled)
                if let name = source.name, name != source.alias {
                    Text(name).font(DesktopDesignTokens.Typography.secondary)
                }
                if let judgement = card.judgements[source.ruleId] {
                    Text("Omnesis merged them. You can undo it.").font(DesktopDesignTokens.Typography.caption)
                        .foregroundStyle(DesktopTheme.secondary)
                    DesktopMergeTechnicalDetails(judgement: judgement)
                        .accessibilityIdentifier("merge-rule-technical-" + source.ruleId)
                } else if let reason = source.reason, !reason.isEmpty {
                    Text(reason).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer()
            HStack(spacing: 4) {
                ForEach(sources(source.sourceIds), id: \.type) { identity in
                    DesktopIdentityIcon(art: identity.art, size: 16).help(identity.name)
                }
            }
        }
        .padding(.leading, 36)
    }

    private func sources(_ ids: [String]) -> [DesktopSourceIdentity] {
        var seen = Set<String>()
        return ids.map { store.sourceIdentity($0) }.filter { seen.insert($0.type).inserted }
    }
}
