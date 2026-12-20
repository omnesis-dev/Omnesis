// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// One document a person is on, with what the person page shows about it.
struct DesktopPersonDocument: Identifiable, Equatable {
    let id: String
    let title: String
    let sourceId: String?
    let roles: [String]
    var documentType: String?
    var createdAt: String?
    /// Everyone else on the document, as small avatars beside it, and how many people it has in all.
    var others: [DesktopDocumentPeopleSummary.Person] = []
    var peopleTotal = 0
}

/// `POST /documents/people-bulk`: who is on each document, a few names each with the full count.
struct DesktopDocumentPeopleSummary: Decodable, Equatable {
    struct Person: Decodable, Equatable, Hashable {
        let personId: String
        let canonicalName: String
        let isSelf: Bool
    }

    let people: [Person]
    let total: Int
}

/// `GET /people/:id`: the person, with the lifetime scores the shared `PersonDetail` leaves out.
struct DesktopPersonRecord: Decodable {
    let person: PersonDetail
    let inboundScore: Double?
    let outboundScore: Double?

    private enum CodingKeys: String, CodingKey { case inboundScore, outboundScore }

    init(from decoder: Decoder) throws {
        person = try PersonDetail(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        inboundScore = try container.decodeIfPresent(Double.self, forKey: .inboundScore)
        outboundScore = try container.decodeIfPresent(Double.self, forKey: .outboundScore)
    }
}

/// How often the owner and a person write to each other, as the portal shows it.
struct DesktopInteraction: Equatable {
    let recent: (inbound: Double?, outbound: Double?, score: Double?)
    let lifetime: (inbound: Double?, outbound: Double?, score: Double?)
    let inboundCount: Int
    let outboundCount: Int

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.inboundCount == rhs.inboundCount && lhs.outboundCount == rhs.outboundCount
            && lhs.recent.score == rhs.recent.score && lhs.lifetime.score == rhs.lifetime.score
    }

    /// Nil when nothing was computed for this person yet.
    init?(person: PersonDetail, inboundScore: Double?, outboundScore: Double?) {
        guard Self.format(person.interactionScoreRecent) != nil else { return nil }
        recent = (person.inboundScoreRecent, person.outboundScoreRecent, person.interactionScoreRecent)
        lifetime = (inboundScore, outboundScore, person.interactionScore)
        inboundCount = person.inboundCount ?? 0
        outboundCount = person.outboundCount ?? 0
    }

    /// Scores are fractions, usually small: three decimals above 0.01, scientific below, nil for none.
    static func format(_ score: Double?) -> String? {
        guard let score, score > 0 else { return nil }
        if score >= 0.01 { return String(format: "%.3f", score) }
        return String(format: "%.1e", score)
    }

    static func line(_ values: (inbound: Double?, outbound: Double?, score: Double?)) -> String? {
        guard let score = format(values.score) else { return nil }
        return "In \(format(values.inbound) ?? "0") · Out \(format(values.outbound) ?? "0") · Score \(score)"
    }
}

/// A merge rule in words: which two identities it joins, and whether the owner or Omnesis made it.
enum DesktopMergeRuleText {
    static func sides(_ rule: MergeRule) -> String {
        "\(rule.sideA.alias) ↔ \(rule.sideB.alias)"
    }

    /// Omnesis's own merges are vetoed; the owner's are removed.
    static func action(_ rule: MergeRule) -> String {
        rule.kind == "system" ? "Veto" : "Remove"
    }

    static func origin(_ rule: MergeRule) -> String {
        rule.kind == "system" ? "Found by Omnesis" : "Merged by you"
    }
}

@MainActor @Observable
final class DesktopPersonModel {
    var person: PersonDetail?
    var interaction: DesktopInteraction?
    var documents: [DesktopPersonDocument] = []
    var documentsLoaded = false
    var annotations: [Annotation] = []
    var annotationsPage: PageInfo?
    var rules: [MergeRule] = []
    var rulesPage: PageInfo?
    var developer = false
    var failure: String?
    var loaded = false
    /// What is being applied right now, such as "Applying the merge…".
    var applying: String?
    /// Said once a change was saved but has not shown yet.
    var notice: String?
    private var nextCursor: String?
    private(set) var loadingMore = false

    init(person: PersonDetail? = nil, documents: [DesktopPersonDocument] = [], rules: [MergeRule] = [],
         annotations: [Annotation] = [], interaction: DesktopInteraction? = nil) {
        self.person = person
        self.documents = documents
        self.rules = rules
        self.annotations = annotations
        self.interaction = interaction ?? person.flatMap { DesktopInteraction(person: $0, inboundScore: nil, outboundScore: nil) }
        documentsLoaded = person != nil
        loaded = person != nil
    }

    var hasMoreDocuments: Bool { nextCursor != nil }

    func load(id: String, context: DesktopAPIContext) async {
        do {
            let (record, annotations, rules, developer) = try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                let path = try "people/" + pathPart(id)
                async let record: DesktopPersonRecord = api.request("GET", path)
                async let annotations = Self.optional { try await client.getPersonAnnotations(id: id) }
                async let rules = Self.optional { () -> RulePage in try await api.request("GET", path + "/merge-rules?limit=25") }
                async let developer = Self.optional { () -> Bool in
                    struct Status: Decodable { let developer: Bool? }
                    let status: Status = try await api.request("GET", "status")
                    return status.developer == true
                }
                return try await (record, annotations, rules, developer)
            }
            guard !Task.isCancelled else { return }
            person = record.person
            interaction = DesktopInteraction(person: record.person, inboundScore: record.inboundScore, outboundScore: record.outboundScore)
            self.annotations = annotations?.annotations ?? []
            annotationsPage = annotations?.pageInfo
            self.rules = rules?.rules ?? []
            rulesPage = rules?.pageInfo
            self.developer = developer ?? false
            failure = nil
            loaded = true
            documents = []
            documentsLoaded = false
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

    func loadMoreAnnotations(id: String, context: DesktopAPIContext) async throws {
        guard let cursor = annotationsPage?.nextCursor else { return }
        let page = try await context.perform { api in
            try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                .getPersonAnnotations(id: id, cursor: cursor)
        }
        let known = Set(annotations.map(\.id))
        annotations += page.annotations.filter { !known.contains($0.id) }
        annotationsPage = page.pageInfo
    }

    func loadMoreRules(id: String, context: DesktopAPIContext) async throws {
        guard let cursor = rulesPage?.nextCursor else { return }
        let page: RulePage = try await context.perform { api in
            try await api.request("GET", "people/\(try pathPart(id))/merge-rules?limit=25&cursor=\(try pathPart(cursor))")
        }
        let known = Set(rules.map(\.id))
        rules += page.rules.filter { !known.contains($0.id) }
        rulesPage = page.pageInfo
    }

    /// Removes (or vetoes) one merge rule, then waits for the people it joined to split apart.
    func removeRule(_ rule: MergeRule, id: String, context: DesktopAPIContext) async throws {
        try await context.perform { api in try await api.mutate("DELETE", "people/merge-rules/\(try pathPart(rule.id))") }
        applying = "Updating who is who…"
        defer { applying = nil }
        if let person, person.mergedInto != nil || !(person.mergedFrom ?? []).isEmpty {
            let before = Self.signature(person)
            _ = await poll(id: id, context: context, attempts: 8) { Self.signature($0) != before }
        } else {
            try? await Task.sleep(for: .seconds(1))
        }
        await load(id: id, context: context)
    }

    /// After this person was merged with `otherId`: waits for the merge to show, then reloads.
    func mergeSaved(with otherId: String, id: String, context: DesktopAPIContext) async {
        applying = "Applying the merge…"
        let landed = await poll(id: id, context: context, attempts: 15) { [otherId] person in
            person.mergedInto != nil || (person.mergedFrom ?? []).contains { $0.id == otherId }
        }
        applying = nil
        await load(id: id, context: context)
        notice = landed ? nil : "The merge is saved but hasn’t shown yet. It should within a minute."
    }

    private func poll(id: String, context: DesktopAPIContext, attempts: Int, done: (PersonDetail) -> Bool) async -> Bool {
        for _ in 0 ..< attempts {
            do { try await Task.sleep(for: .seconds(1)) } catch { return false }
            if let person = try? await context.perform({ api in
                try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session).getPerson(id: id)
            }), done(person) {
                return true
            }
        }
        return false
    }

    static func signature(_ person: PersonDetail) -> String {
        "\(person.mergedInto ?? "")|" + (person.mergedFrom ?? []).map(\.id).sorted().joined(separator: ",")
    }

    struct RulePage: Decodable {
        let rules: [MergeRule]
        let pageInfo: PageInfo?
    }

    /// One `POST /documents/bulk` row: the fields a person's document list shows.
    private struct DocumentRow: Decodable {
        let title: String?
        let sourceId: String?
        let createdAt: String?
        let documentType: String?

        private enum CodingKeys: String, CodingKey {
            case title, metadata
            case sourceId = "source_id"
            case createdAt = "source_created_at"
        }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            title = try container.decodeIfPresent(String.self, forKey: .title)
            sourceId = try container.decodeIfPresent(String.self, forKey: .sourceId)
            createdAt = try container.decodeIfPresent(String.self, forKey: .createdAt)
            var metadata: JSONValue?
            if let text = try? container.decodeIfPresent(String.self, forKey: .metadata), let data = text.data(using: .utf8) {
                metadata = try? JSONDecoder().decode(JSONValue.self, from: data)
            } else {
                metadata = try? container.decodeIfPresent(JSONValue.self, forKey: .metadata)
            }
            if case .object(let object)? = metadata, case .string(let type)? = object["documentType"] {
                documentType = type
            } else {
                documentType = nil
            }
        }
    }

    private func loadDocuments(id: String, cursor: String?, context: DesktopAPIContext) async {
        struct Rows: Decodable { let docs: [String: DocumentRow] }
        struct People: Decodable { let docs: [String: DesktopDocumentPeopleSummary] }
        do {
            let (page, rows, people) = try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                let page = try await client.getPersonDocumentsPage(id: id, limit: 30, cursor: cursor)
                let ids = page.items.map(\.id)
                guard !ids.isEmpty else { return (page, Rows?.none, People?.none) }
                async let rows = Self.optional { () -> Rows in try await api.request("POST", "documents/bulk", body: ["ids": ids]) }
                async let people = Self.optional { () -> People in try await api.request("POST", "documents/people-bulk", body: ["ids": ids]) }
                return await (page, rows, people)
            }
            guard !Task.isCancelled else { return }
            let known = Set(documents.map(\.id))
            documents += page.items.filter { !known.contains($0.id) }.map { entry in
                let row = rows?.docs[entry.id]
                let summary = people?.docs[entry.id]
                let others = (summary?.people ?? []).filter { $0.personId != id }
                return DesktopPersonDocument(
                    id: entry.id, title: row?.title.flatMap { $0.isEmpty ? nil : $0 } ?? "Untitled", sourceId: row?.sourceId,
                    roles: entry.roles, documentType: row?.documentType, createdAt: row?.createdAt,
                    others: Array(Set(others)).sorted { $0.canonicalName < $1.canonicalName },
                    peopleTotal: max(0, (summary?.total ?? 0) - ((summary?.people ?? []).contains { $0.personId == id } ? 1 : 0))
                )
            }
            nextCursor = page.pageInfo.nextCursor
            documentsLoaded = true
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            documentsLoaded = true
            desktopLibraryLog.error("Person documents could not be loaded: \(String(describing: error), privacy: .private)")
        }
    }

    nonisolated private static func optional<T>(_ operation: () async throws -> T) async -> T? {
        do {
            return try await operation()
        } catch {
            if !DesktopPlainFailure.isCancellation(error) {
                desktopLibraryLog.info("A person section could not be loaded: \(String(describing: error), privacy: .private)")
            }
            return nil
        }
    }
}
