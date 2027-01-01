// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

struct DesktopPersonSelection: Identifiable, Hashable {
    let id: String
    let name: String
}

/// Only show rows matching the active query, even during debounce. Back navigation can
/// keep the same results visible during revalidation, scoped to the originating library.
struct DesktopPeopleRequest: Equatable {
    let contextID: UInt64?
    let query: String
    var filter: String = ""
}

// MARK: - People list

@MainActor @Observable
final class DesktopPeopleModel {
    var people: [PersonSummary] = []
    var stats: PeopleStats?
    var loaded = false
    var failure: String?
    private var nextCursor: String?
    private(set) var loadingMore = false
    /// Why the rest of the list is missing, once asking for it failed.
    private(set) var moreFailure: String?
    private var displayed: DesktopPeopleRequest?
    private var generation = UUID()

    init(people: [PersonSummary] = [], stats: PeopleStats? = nil, loaded: Bool = false) {
        self.people = people
        self.stats = stats
        self.loaded = loaded
        if loaded { displayed = DesktopPeopleRequest(contextID: nil, query: "") }
    }

    func matches(query: String, context: DesktopAPIContext?) -> Bool {
        loaded && displayed == DesktopPeopleRequest(contextID: context?.id, query: query)
    }

    func load(query: String, context: DesktopAPIContext) async {
        let current = UUID()
        generation = current
        let request = DesktopPeopleRequest(contextID: context.id, query: query)
        do {
            let (page, stats) = try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
                async let page = client.listPeoplePage(query: query, limit: 60)
                async let stats = try? client.peopleStats()
                let loadedPage = try await page
                let loadedStats = await stats
                return (loadedPage, loadedStats)
            }
            guard generation == current, !Task.isCancelled else { return }
            people = page.items
            nextCursor = page.pageInfo.nextCursor
            moreFailure = nil
            if let stats { self.stats = stats }
            failure = nil
        } catch {
            guard generation == current, !Task.isCancelled, context.isCurrent, !DesktopPlainFailure.isCancellation(error) else { return }
            if displayed != request {
                people = []
                nextCursor = nil
                moreFailure = nil
            }
            failure = DesktopPlainFailure.message(error, fallback: "People could not be loaded.")
        }
        displayed = request
        loaded = true
    }

    func loadMore(query: String, context: DesktopAPIContext) async {
        guard matches(query: query, context: context), let cursor = nextCursor, !loadingMore else { return }
        let current = generation
        loadingMore = true
        moreFailure = nil
        defer { loadingMore = false }
        do {
            let page = try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
                return try await client.listPeoplePage(query: query, limit: 60, cursor: cursor)
            }
            guard generation == current, !Task.isCancelled, context.isCurrent else { return }
            let known = Set(people.map(\.id))
            people += page.items.filter { !known.contains($0.id) }
            nextCursor = page.pageInfo.nextCursor
        } catch {
            guard generation == current, context.isCurrent, !DesktopPlainFailure.isCancellation(error) else { return }
            moreFailure = DesktopPlainFailure.message(error, fallback: "The rest could not be loaded.")
        }
    }
}

/// People: everyone your sources mention, with how often they appear, a search field, possible
/// duplicates to review, and a page per person.
struct DesktopPeopleView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.desktopLibraryNavigator) private var navigator
    @State private var model: DesktopPeopleModel
    @State private var owner: DesktopOwnerQuestion
    @State private var query = ""
    @State private var reviewing = false
    @State private var choosingOwner = false
    @State private var showingRules = false
    @FocusState private var searchFocused: Bool

    @MainActor init(model: DesktopPeopleModel? = nil, owner: DesktopOwnerQuestion? = nil) {
        _model = State(initialValue: model ?? DesktopPeopleModel())
        _owner = State(initialValue: owner ?? DesktopOwnerQuestion())
    }

    private var context: DesktopAPIContext? {
        store.apiContext
    }

    var body: some View {
        DesktopPage(title: "People", subtitle: subtitle) {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                DesktopSearchField(prompt: "Search people", text: $query, focused: $searchFocused, identifier: "people-search") {}
                    .frame(maxWidth: 420)
                if asksOwner, owner.needsOwner, !owner.showsCard {
                    Button("Who Are You?") { choosingOwner = true }
                        .accessibilityIdentifier("people-choose-owner")
                }
                Spacer()
                Menu("Merges") {
                    Button("Review Possible Duplicates…") { reviewing = true }
                    Button("Merge Decisions…") { showingRules = true }
                }
                // Drawn as a button of the page, a menu has no arrow and does not open from the accessibility tools.
                .menuStyle(.borderlessButton).fixedSize()
                .accessibilityIdentifier("people-merges")
            }
            if query.isEmpty, asksOwner {
                DesktopOwnerQuestionCard(question: owner, choose: { choosingOwner = true }) { id, name in
                    navigator?.open(.person(DesktopPersonSelection(id: id, name: name)))
                }
            }
            if let pending = model.stats?.pendingMergeCandidates, pending > 0, query.isEmpty {
                DesktopStatusCard(
                    kind: .attention,
                    title: pending == 1 ? "1 possible duplicate" : "\(pending) possible duplicates",
                    message: "Some people may appear twice under different names or addresses."
                ) {
                    Button("Review") { reviewing = true }.buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("people-review-duplicates")
                }
            }
            if !model.matches(query: query, context: context) {
                DesktopLoadingRows(count: 6, style: .people)
            } else if let failure = model.failure, model.people.isEmpty {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") {
                    context?.run { scope in await model.load(query: query, context: scope) }
                }
            } else if model.people.isEmpty {
                if query.isEmpty {
                    DesktopEmptyState(
                        symbol: "person.2",
                        title: "No people yet",
                        message: "People appear here as your sources are read: whoever writes to you, meets you or is mentioned."
                    ) {
                        DesktopSourceSetupAction()
                    }
                } else {
                    DesktopEmptyState(symbol: "person.crop.circle.badge.questionmark", title: "No one matches “\(query)”",
                                      message: "Try part of a name, an email address or a phone number.")
                }
            } else {
                DesktopPeopleRows(model: model, people: listed, query: query, context: context) { person in
                    navigator?.open(.person(DesktopPersonSelection(id: person.id, name: person.canonicalName)))
                }
            }
        }
        .desktopPage(isPresented: $reviewing) {
            DesktopMergeCandidatesView(context: context).environment(store)
        }
        .desktopPage(isPresented: $showingRules) {
            DesktopMergeRulesView(context: context).environment(store)
        }
        .desktopPage(isPresented: $choosingOwner) {
            DesktopOwnerChooserView(question: owner, context: context) { _, _ in choosingOwner = false }.environment(store)
        }
        .task(id: store.apiContextEpoch) {
            if let context { await owner.load(context: context) }
        }
        .onChange(of: owner.state) {
            if case .saved = owner.state, let context { context.run { scope in await model.load(query: query, context: scope) } }
        }
        .task(id: "\(store.apiContextEpoch):\(query)") {
            guard let context else { return }
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await model.load(query: query, context: context)
        }
        .onChange(of: reviewing) { if !reviewing, let context { context.run { scope in await model.load(query: query, context: scope) } } }
        .onChange(of: showingRules) { if !showingRules, let context { context.run { scope in await model.load(query: query, context: scope) } } }
        .onChange(of: scenePhase) { if scenePhase == .active, let context { context.run { scope in await model.load(query: query, context: scope) } } }
    }

    /// The owner first, as the portal shows them, unless the person is searching for someone.
    private var listed: [PersonSummary] {
        guard query.isEmpty else { return model.people }
        return model.people.filter(\.isSelf) + model.people.filter { !$0.isSelf }
    }

    private var asksOwner: Bool {
        owner.asks(people: max(model.stats?.totalPeople ?? 0, model.people.count))
    }

    private var subtitle: String? {
        guard let total = model.stats?.totalPeople, total > 0 else { return nil }
        return total == 1 ? "1 person across your sources" : "\(total.formatted()) people across your sources"
    }
}

/// People as rows, with the next page read once the last of them shows.
struct DesktopPeopleRows: View {
    @Environment(DesktopStore.self) private var store
    let model: DesktopPeopleModel
    let people: [PersonSummary]
    let query: String
    let context: DesktopAPIContext?
    let choose: (PersonSummary) -> Void

    var body: some View {
        DesktopRowGroup {
            LazyVStack(spacing: 0) {
                ForEach(people) { person in
                    DesktopPersonRow(person: person, sources: sourceArt(person.sourceIds ?? [])) { choose(person) }
                        .onAppear { if person.id == people.last?.id { loadMore() } }
                    if person.id != people.last?.id { DesktopRowSeparator() }
                }
                if model.loadingMore { DesktopLoadingRows(count: 2, style: .compact).padding() }
            }
        }
        if let failure = model.moreFailure {
            DesktopInlineFailure(message: failure, retryTitle: "Try Again", retry: loadMore)
        }
    }

    private func loadMore() {
        context?.run { scope in await model.loadMore(query: query, context: scope) }
    }

    private func sourceArt(_ sourceIds: [String]) -> [DesktopSourceIdentity] {
        var seen = Set<String>()
        return sourceIds.map { store.sourceIdentity($0) }.filter { seen.insert($0.type).inserted }
    }
}

struct DesktopPersonRow: View {
    let person: PersonSummary
    let sources: [DesktopSourceIdentity]
    let open: () -> Void
    @State private var hovered = false

    private var detail: String {
        let documents = person.documentCount == 1 ? "1 document" : "\(person.documentCount.formatted()) documents"
        let seen = DesktopFriendlyDate.relative(DesktopFriendlyDate.parse(person.lastSeen)).map { "last seen \($0)" }
        return [documents, seen].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        Button(action: open) {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                DesktopAvatar(name: person.canonicalName, size: 32, highlighted: person.isSelf)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(person.canonicalName).font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                        if person.isSelf { DesktopYouTag() }
                    }
                    Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(1)
                }
                Spacer(minLength: DesktopDesignTokens.Space.medium)
                HStack(spacing: 4) {
                    ForEach(sources.prefix(5), id: \.type) { source in
                        DesktopIdentityIcon(art: source.art, size: 18).help(source.name)
                    }
                }
                Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(DesktopTheme.decorative)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
            .background(hovered ? DesktopTheme.hover : .clear, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).foregroundStyle(DesktopTheme.ink)
        .onHover { hovered = $0 }
        .accessibilityLabel("\(person.canonicalName)\(person.isSelf ? ", you" : ""), \(detail)")
        .accessibilityIdentifier("person-" + person.id)
    }
}

// MARK: - Person page parts

/// The "You" tag the owner's own person carries in lists and on their page, as the portal does.
struct DesktopYouTag: View {
    var body: some View {
        Text("You").font(DesktopDesignTokens.Typography.caption.weight(.semibold)).foregroundStyle(DesktopTheme.accent)
            .padding(.horizontal, 6).padding(.vertical, 1).background(DesktopTheme.accent.opacity(0.12), in: Capsule())
            .accessibilityIdentifier("person-you")
    }
}

/// How a person appears: every address, number and name they are known by, grouped by kind, and
/// every source they were seen in. An alias records only the source it was first seen in, so the
/// sources are those of the aliases together with those of the person's documents, as the portal
/// shows them.
struct DesktopPersonIdentities {
    struct Kind: Identifiable, Equatable {
        let id: String
        let title: String
        let symbol: String
        let values: [String]
    }

    /// One address, number, name or handle, with the source it was first seen in.
    struct Alias: Identifiable, Equatable {
        let id: String
        let value: String
        let detail: String
        let symbol: String
    }

    let kinds: [Kind]
    let aliases: [Alias]
    let sources: [DesktopSourceIdentity]

    private static let order: [(type: String, title: String, symbol: String)] = [
        ("email", "Email addresses", "envelope"),
        ("phone", "Phone numbers", "phone"),
        ("name", "Names", "person"),
    ]

    init(person: PersonDetail, documents: [DesktopPersonDocument], source: (String) -> DesktopSourceIdentity) {
        var values: [String: [String]] = [:]
        for alias in person.aliases where !alias.alias.isEmpty {
            let type = Self.order.contains { $0.type == alias.aliasType } ? alias.aliasType : "other"
            if values[type]?.contains(alias.alias) != true { values[type, default: []].append(alias.alias) }
        }
        kinds = (Self.order + [("other", "Other identifiers", "number")]).compactMap { entry in
            values[entry.type].map { Kind(id: entry.type, title: entry.title, symbol: entry.symbol, values: $0) }
        }
        let rank = Dictionary(uniqueKeysWithValues: Self.order.enumerated().map { ($1.type, $0) })
        var listed = Set<String>()
        aliases = person.aliases.filter { !$0.alias.isEmpty && listed.insert("\($0.aliasType):\($0.alias):\($0.sourceId ?? "")").inserted }
            .sorted { (rank[$0.aliasType] ?? Self.order.count, $0.alias) < (rank[$1.aliasType] ?? Self.order.count, $1.alias) }
            .map { alias in
                let kind = Self.kindLabel(alias.aliasType)
                let detail = alias.sourceId.map { "\(kind) · seen in \(source($0).name)" } ?? kind
                let symbol = Self.order.first { $0.type == alias.aliasType }?.symbol ?? "number"
                return Alias(id: alias.id, value: alias.alias, detail: detail, symbol: symbol)
            }
        var seen = Set<String>()
        let ids = person.aliases.compactMap(\.sourceId) + documents.compactMap(\.sourceId)
        sources = ids.map(source).filter { seen.insert($0.type).inserted }
    }

    /// "Email address", "Phone number", "Name", or the identifier's own kind in words ("Slack user").
    static func kindLabel(_ type: String) -> String {
        switch type {
        case "email": return "Email address"
        case "phone": return "Phone number"
        case "name": return "Name"
        default:
            let words = type.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
            return words.prefix(1).uppercased() + words.dropFirst()
        }
    }
}

// MARK: - Merge

/// Pick who else this person is; the two become one after a confirmation.
struct DesktopMergePickerView: View {
    @Environment(DesktopStore.self) private var store
    let person: DesktopPersonSelection
    var context: DesktopAPIContext?
    /// Called with the other person's id once the merge is saved.
    var merged: (String) -> Void
    @State private var model = DesktopPeopleModel()
    @State private var query = ""
    @State private var choice: PersonSummary?
    @StateObject private var actions = DesktopActionRunner()
    @FocusState private var focused: Bool

    var body: some View {
        DesktopPage(title: "Merge \(person.name) with…", subtitle: "Choose the same person under another name or address.") {
            DesktopSearchField(prompt: "Search people", text: $query, focused: $focused, identifier: "merge-search") {}
                .frame(maxWidth: 420)
            if actions.isWorking("merge") {
                DesktopStatusCard(kind: .working, title: "Merging…").accessibilityIdentifier("merge-working")
            }
            if case let .failed(message) = actions.phase("merge") { DesktopInlineFailure(message: message) }
            let candidates = model.people.filter { $0.id != person.id }
            if !model.matches(query: query, context: context) {
                DesktopLoadingRows(count: 5, style: .people)
            } else if let failure = model.failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") {
                    context?.run { scope in await model.load(query: query, context: scope) }
                }
            } else if candidates.isEmpty {
                DesktopEmptyState(symbol: "person.2.slash", title: "No one to merge with", message: "Try another name or address.")
            } else {
                DesktopPeopleRows(model: model, people: candidates, query: query, context: context) { choice = $0 }
            }
        }
        .onAppear { focused = true }
        .disabled(actions.isWorking("merge"))
        .task(id: query) {
            guard let context else { return }
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await model.load(query: query, context: context)
        }
        .confirmationDialog(
            "Merge \(person.name) and \(choice?.canonicalName ?? "")?",
            isPresented: Binding(get: { choice != nil }, set: { if !$0 { choice = nil } }),
            titleVisibility: .visible,
            presenting: choice
        ) { other in
            Button("Merge") { merge(other) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("They become one person with every name, address and document of both.")
        }
    }

    private func merge(_ other: PersonSummary) {
        guard let context else { return }
        let id = person.id
        actions.run("merge") {
            do {
                try await context.perform { api in
                    try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
                        .mergeCluster(personIds: [id, other.id])
                }
            } catch {
                if DesktopPlainFailure.isCancellation(error) { throw error }
                throw DesktopAPIError.message(DesktopPlainFailure.message(error, fallback: "These two could not be merged. Try again."))
            }
            merged(other.id)
        }
    }
}
