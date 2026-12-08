// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

struct DesktopPersonSelection: Identifiable, Hashable {
    let id: String
    let name: String
}

// MARK: - People list

@MainActor @Observable
final class DesktopPeopleModel {
    var people: [PersonSummary] = []
    var stats: PeopleStats?
    var loaded = false
    var failure: String?
    private var nextCursor: String?
    private var loadingMore = false
    private var generation = UUID()

    init(people: [PersonSummary] = [], stats: PeopleStats? = nil, loaded: Bool = false) {
        self.people = people
        self.stats = stats
        self.loaded = loaded
    }

    func load(query: String, context: DesktopAPIContext) async {
        let current = UUID()
        generation = current
        do {
            let (page, stats) = try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                async let page = client.listPeoplePage(query: query, limit: 60)
                async let stats = try? client.peopleStats()
                let loadedPage = try await page
                let loadedStats = await stats
                return (loadedPage, loadedStats)
            }
            guard generation == current, !Task.isCancelled else { return }
            people = page.items
            nextCursor = page.pageInfo.nextCursor
            if let stats { self.stats = stats }
            failure = nil
            loaded = true
        } catch {
            guard generation == current, !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "People could not be loaded.")
            loaded = true
        }
    }

    func loadMore(query: String, context: DesktopAPIContext) async {
        guard let cursor = nextCursor, !loadingMore else { return }
        let current = generation
        loadingMore = true
        defer { loadingMore = false }
        do {
            let page = try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                return try await client.listPeoplePage(query: query, limit: 60, cursor: cursor)
            }
            guard generation == current else { return }
            let known = Set(people.map(\.id))
            people += page.items.filter { !known.contains($0.id) }
            nextCursor = page.pageInfo.nextCursor
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            desktopLibraryLog.error("More people could not be loaded: \(String(describing: error), privacy: .private)")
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
                if owner.needsOwner, !owner.showsCard {
                    Button("Who Are You?") { choosingOwner = true }
                        .accessibilityIdentifier("people-choose-owner")
                }
            }
            if query.isEmpty {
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
            if let failure = model.failure, model.people.isEmpty {
                DesktopInlineFailure(message: failure)
            } else if !model.loaded {
                DesktopLoadingRows(count: 6)
            } else if model.people.isEmpty {
                if query.isEmpty {
                    DesktopEmptyState(
                        symbol: "person.2",
                        title: "No people yet",
                        message: "People appear here as your sources are read: whoever writes to you, meets you or is mentioned."
                    ) {
                        Button("Add a source") { store.destination = .sources }.buttonStyle(DesktopButtonStyle(primary: true))
                    }
                } else {
                    DesktopEmptyState(symbol: "person.crop.circle.badge.questionmark", title: "No one matches “\(query)”",
                                      message: "Try part of a name, an email address or a phone number.")
                }
            } else {
                DesktopRowList(items: listed) { person in
                    DesktopPersonRow(person: person, sources: sourceArt(person.sourceIds ?? [])) {
                        navigator?.open(.person(DesktopPersonSelection(id: person.id, name: person.canonicalName)))
                    }
                    .onAppear {
                        if person.id == model.people.last?.id, let context {
                            context.run { scope in await model.loadMore(query: query, context: scope) }
                        }
                    }
                }
            }
        }
        .desktopPage(isPresented: $reviewing) {
            DesktopMergeCandidatesView(context: context).environment(store)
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
        .onChange(of: scenePhase) { if scenePhase == .active, let context { context.run { scope in await model.load(query: query, context: scope) } } }
    }

    /// The owner first, as the portal shows them, unless the person is searching for someone.
    private var listed: [PersonSummary] {
        guard query.isEmpty else { return model.people }
        return model.people.filter(\.isSelf) + model.people.filter { !$0.isSelf }
    }

    private var subtitle: String? {
        guard let total = model.stats?.totalPeople, total > 0 else { return nil }
        return total == 1 ? "1 person across your sources" : "\(total.formatted()) people across your sources"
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

// MARK: - Person page

struct DesktopPersonDocument: Identifiable, Equatable {
    let id: String
    let title: String
    let sourceId: String?
    let roles: [String]
}

@MainActor @Observable
final class DesktopPersonModel {
    var person: PersonDetail?
    var documents: [DesktopPersonDocument] = []
    var failure: String?
    var loaded = false
    private var nextCursor: String?
    private var loadingMore = false

    init(person: PersonDetail? = nil, documents: [DesktopPersonDocument] = []) {
        self.person = person
        self.documents = documents
        loaded = person != nil
    }

    private struct Summaries: Decodable {
        struct Row: Decodable {
            let title: String?
            let source_id: String?
        }

        let docs: [String: Row]
    }

    func load(id: String, context: DesktopAPIContext) async {
        do {
            let person = try await context.perform { api in
                try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session).getPerson(id: id)
            }
            guard !Task.isCancelled else { return }
            self.person = person
            failure = nil
            loaded = true
            documents = []
            nextCursor = nil
            await loadDocuments(id: id, cursor: nil, context: context)
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "This person could not be loaded.")
            loaded = true
        }
    }

    func loadMore(id: String, context: DesktopAPIContext) async {
        guard let cursor = nextCursor, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        await loadDocuments(id: id, cursor: cursor, context: context)
    }

    private func loadDocuments(id: String, cursor: String?, context: DesktopAPIContext) async {
        do {
            let (page, summaries) = try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                let page = try await client.getPersonDocumentsPage(id: id, limit: 30, cursor: cursor)
                let ids = page.items.map(\.id)
                let summaries: Summaries? = ids.isEmpty ? nil
                    : try? await api.request("POST", "documents/bulk", body: ["ids": ids, "summary": true])
                return (page, summaries)
            }
            guard !Task.isCancelled else { return }
            let known = Set(documents.map(\.id))
            documents += page.items.filter { !known.contains($0.id) }.map { entry in
                let row = summaries?.docs[entry.id]
                return DesktopPersonDocument(id: entry.id, title: row?.title ?? "Untitled", sourceId: row?.source_id, roles: entry.roles)
            }
            nextCursor = page.pageInfo.nextCursor
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            desktopLibraryLog.error("Person documents could not be loaded: \(String(describing: error), privacy: .private)")
        }
    }
}

/// One person: how they appear in each source, their documents, and Merge with another person.
struct DesktopPersonView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    let selection: DesktopPersonSelection
    var context: DesktopAPIContext?
    @State private var model: DesktopPersonModel
    @State private var owner = DesktopOwnerQuestion()
    @State private var changingOwner = false

    @MainActor init(selection: DesktopPersonSelection, context: DesktopAPIContext? = nil, model: DesktopPersonModel? = nil) {
        self.selection = selection
        self.context = context
        _model = State(initialValue: model ?? DesktopPersonModel())
    }

    var body: some View {
        DesktopPage(title: model.person?.canonicalName ?? selection.name) {
            header
            if let failure = model.failure { DesktopInlineFailure(message: failure) }
            if let person = model.person {
                if let merged = person.mergedIntoCanonicalName {
                    DesktopStatusCard(kind: .off, title: "Now part of \(merged)")
                }
                let identities = DesktopPersonIdentities(person: person, documents: model.documents) { store.sourceIdentity($0) }
                if !identities.kinds.isEmpty || !identities.sources.isEmpty {
                    DesktopSection(title: person.isSelf ? "How you appear" : "How they appear") {
                        DesktopRowList(items: identities.kinds) { kind in
                            DesktopListRow(title: kind.values.joined(separator: ", "), detail: kind.title, art: DesktopIdentityArt(symbol: kind.symbol))
                        }
                        if !identities.sources.isEmpty {
                            seenIn(identities.sources)
                        }
                    }
                }
                DesktopSection(title: "Documents") {
                    if model.documents.isEmpty {
                        Text(person.isSelf ? "No documents mention you yet." : "No documents mention \(person.canonicalName) yet.")
                            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    } else {
                        DesktopRowList(items: model.documents) { document in
                            let source = document.sourceId.map { store.sourceIdentity($0) }
                            DesktopListRow(
                                title: document.title,
                                detail: [source?.name, roleText(document.roles)].compactMap { $0 }.joined(separator: " · "),
                                art: source?.art ?? DesktopIdentityArt(symbol: "doc.text"),
                                action: {
                                    navigator?.open(.document(DesktopDocumentSelection(id: document.id, title: document.title, originalURL: nil)))
                                }
                            )
                            .accessibilityIdentifier("person-document-" + document.id)
                            .onAppear {
                                if document.id == model.documents.last?.id, let context {
                                    context.run { scope in await model.loadMore(id: selection.id, context: scope) }
                                }
                            }
                        }
                    }
                }
            } else if !model.loaded {
                DesktopLoadingRows(count: 4)
            }
        }
        .task(id: "\(selection.id):\(store.apiContextEpoch)") {
            if let context { await model.load(id: selection.id, context: context) }
        }
        .desktopPage(isPresented: $changingOwner) {
            DesktopOwnerChooserView(question: owner, current: selection.id, context: context) { personId, name in
                changingOwner = false
                if let context { context.run { scope in await model.load(id: selection.id, context: scope) } }
                if personId != selection.id {
                    navigator?.open(.person(DesktopPersonSelection(id: personId, name: name)))
                }
            }.environment(store)
        }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: DesktopDesignTokens.Space.regular) {
            DesktopAvatar(name: model.person?.canonicalName ?? selection.name, size: 56, highlighted: model.person?.isSelf == true)
            VStack(alignment: .leading, spacing: 4) {
                if model.person?.isSelf == true {
                    DesktopYouTag()
                }
                if let line = seenLine {
                    Text(line).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
            }
            Spacer()
            if model.person?.isSelf == true {
                Button("Change Who You Are…") { changingOwner = true }
                    .accessibilityIdentifier("person-change-owner")
            }
            if model.person != nil, model.person?.mergedInto == nil {
                Button("Merge with…") { navigator?.open(.merge(selection)) }.buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("person-merge")
            }
        }
    }

    private var seenLine: String? {
        guard let person = model.person else { return nil }
        let first = DesktopFriendlyDate.parse(person.firstSeen).map { "First seen \($0.formatted(.dateTime.month(.wide).year()))" }
        let last = DesktopFriendlyDate.relative(DesktopFriendlyDate.parse(person.lastSeen)).map { "last seen \($0)" }
        let parts = [first, last].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func roleText(_ roles: [String]) -> String? {
        let labels = roles.sorted(by: DesktopPersonRole.compare).map(DesktopPersonRole.label)
        return labels.isEmpty ? nil : labels.joined(separator: ", ")
    }

    /// Every source this person was seen in, as one row of marks with their names.
    private func seenIn(_ sources: [DesktopSourceIdentity]) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            Text("Seen in").font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            HStack(spacing: 6) {
                ForEach(sources, id: \.type) { source in
                    DesktopIdentityIcon(art: source.art, size: 20).help(source.name)
                }
            }
            Text(sources.map(\.name).joined(separator: ", "))
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary).lineLimit(2)
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("person-seen-in")
    }
}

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

    let kinds: [Kind]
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
        var seen = Set<String>()
        let ids = person.aliases.compactMap(\.sourceId) + documents.compactMap(\.sourceId)
        sources = ids.map(source).filter { seen.insert($0.type).inserted }
    }
}

// MARK: - Merge

/// Pick who else this person is; the two become one after a confirmation.
struct DesktopMergePickerView: View {
    @Environment(DesktopStore.self) private var store
    let person: DesktopPersonSelection
    var context: DesktopAPIContext?
    var merged: () -> Void
    @State private var model = DesktopPeopleModel()
    @State private var query = ""
    @State private var choice: PersonSummary?
    @State private var working = false
    @State private var failure: String?
    @FocusState private var focused: Bool

    var body: some View {
        DesktopPage(title: "Merge \(person.name) with…", subtitle: "Choose the same person under another name or address.") {
            DesktopSearchField(prompt: "Search people", text: $query, focused: $focused, identifier: "merge-search") {}
                .frame(maxWidth: 420)
            if let failure { DesktopInlineFailure(message: failure) }
            let candidates = model.people.filter { $0.id != person.id }
            if !model.loaded {
                DesktopLoadingRows(count: 5)
            } else if candidates.isEmpty {
                DesktopEmptyState(symbol: "person.2.slash", title: "No one to merge with", message: "Try another name or address.")
            } else {
                DesktopRowList(items: candidates) { candidate in
                    DesktopPersonRow(person: candidate, sources: []) { choice = candidate }
                }
            }
        }
        .onAppear { focused = true }
        .disabled(working)
        .task(id: query) {
            guard let context else { return }
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await model.load(query: query, context: context)
        }
        .confirmationDialog(
            "Merge \(choice?.canonicalName ?? "") into \(person.name)?",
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
        working = true
        failure = nil
        context.run { scope in
            defer { working = false }
            do {
                try await scope.perform { api in
                    try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                        .mergeCluster(personIds: [person.id, other.id])
                }
                merged()
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { return }
                failure = DesktopPlainFailure.message(error, fallback: "These two could not be merged. Try again.")
            }
        }
    }
}

struct DesktopMergeCluster: Identifiable, Equatable {
    let id: String
    let candidateIds: [String]
    let people: [MergeRulePerson]
}

@MainActor @Observable
final class DesktopMergeCandidatesModel {
    var clusters: [DesktopMergeCluster] = []
    var loaded = false
    var failure: String?
    var working: Set<String> = []

    init(clusters: [DesktopMergeCluster] = [], loaded: Bool = false) {
        self.clusters = clusters
        self.loaded = loaded
    }

    static func clusters(_ candidates: [MergeCandidate]) -> [DesktopMergeCluster] {
        var order: [String] = []
        var grouped: [String: (ids: [String], people: [MergeRulePerson])] = [:]
        for candidate in candidates {
            let key = candidate.clusterId ?? candidate.id
            if grouped[key] == nil { order.append(key)
                grouped[key] = ([], [])
            }
            grouped[key]?.ids.append(candidate.id)
            for person in candidate.resolvedSideA + candidate.resolvedSideB where grouped[key]?.people.contains(where: { $0.id == person.id }) == false {
                grouped[key]?.people.append(person)
            }
        }
        return order.compactMap { key in grouped[key].map { DesktopMergeCluster(id: key, candidateIds: $0.ids, people: $0.people) } }
            .filter { $0.people.count >= 2 }
    }

    func load(context: DesktopAPIContext) async {
        do {
            let page = try await context.perform { api in
                try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                    .listMergeCandidates(clusterLimit: 40)
            }
            clusters = Self.clusters(page.items)
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "Possible duplicates could not be loaded.")
        }
        loaded = true
    }

    func decide(_ cluster: DesktopMergeCluster, same: Bool, context: DesktopAPIContext) async {
        working.insert(cluster.id)
        defer { working.remove(cluster.id) }
        do {
            try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                if same {
                    try await client.mergeCluster(personIds: cluster.people.map(\.id))
                } else {
                    for id in cluster.candidateIds { try await client.denyMergeCandidate(id: id) }
                }
            }
            clusters.removeAll { $0.id == cluster.id }
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "That choice could not be saved. Try again.")
        }
    }
}

/// Possible duplicates: each group shows who may be the same person, with two clear answers.
struct DesktopMergeCandidatesView: View {
    @Environment(DesktopStore.self) private var store
    var context: DesktopAPIContext?
    @State private var model: DesktopMergeCandidatesModel

    @MainActor init(context: DesktopAPIContext? = nil, model: DesktopMergeCandidatesModel? = nil) {
        self.context = context
        _model = State(initialValue: model ?? DesktopMergeCandidatesModel())
    }

    var body: some View {
        DesktopPage(title: "Possible duplicates", subtitle: "Omnesis thinks these may be the same person. Your answer teaches it.") {
            if let failure = model.failure { DesktopInlineFailure(message: failure) }
            if !model.loaded {
                DesktopLoadingRows(count: 3)
            } else if model.clusters.isEmpty {
                DesktopEmptyState(symbol: "checkmark.circle", title: "Nothing to review", message: "Everyone appears once.")
            } else {
                ForEach(model.clusters) { cluster in clusterCard(cluster) }
            }
        }
        .task(id: store.apiContextEpoch) { if let context { await model.load(context: context) } }
    }

    private func clusterCard(_ cluster: DesktopMergeCluster) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            ForEach(cluster.people) { person in
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    DesktopAvatar(name: person.canonicalName, size: 28)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(person.canonicalName).font(DesktopDesignTokens.Typography.body.weight(.medium))
                        if let aliases = person.aliases, !aliases.isEmpty {
                            Text(aliases.prefix(3).map(\.alias).joined(separator: ", "))
                                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(1)
                        }
                    }
                    Spacer()
                    HStack(spacing: 4) {
                        ForEach(Array(Set((person.sourceIds ?? []).map { store.sourceIdentity($0).type })).sorted(), id: \.self) { type in
                            DesktopIdentityIcon(art: DesktopSourceIdentity.resolve(type: type, descriptors: store.descriptors).art, size: 16)
                        }
                    }
                }
            }
            HStack {
                Spacer()
                Button("Not the same") { decide(cluster, same: false) }.buttonStyle(DesktopButtonStyle())
                Button("Same person") { decide(cluster, same: true) }.buttonStyle(DesktopButtonStyle(primary: true))
            }.disabled(model.working.contains(cluster.id))
        }
        .padding(DesktopDesignTokens.Space.regular)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }

    private func decide(_ cluster: DesktopMergeCluster, same: Bool) {
        context?.run { scope in await model.decide(cluster, same: same, context: scope) }
    }
}
