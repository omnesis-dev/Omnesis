// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The merge judge's newest verdict on a suggestion or a merge it made, from the decision ledger.
struct DesktopMergeJudgement: Decodable, Equatable {
    let lane: String?
    let verdict: String
    let score: Double?
    let threshold: Double?
    let enforced: Bool
    /// Milliseconds since 1970, when the judge decided.
    let createdAt: Double?

    /// The verdict in words: "Judge: same person (0.92, needs 0.80)".
    var summary: String {
        let word: String
        switch (lane, verdict) {
        case (_, "unavailable"): word = "not judged yet"
        case ("merge", _): word = enforced ? "same person" : "would merge"
        case ("distinct", _): word = enforced ? "different people" : "would dismiss"
        case ("merge-held", _): word = "same person, held back by a safeguard"
        case ("distinct-held", _): word = "different, not applied"
        default: word = "unsure"
        }
        var scores: [String] = []
        if let score { scores.append(String(format: "%.2f", score)) }
        if let threshold { scores.append(String(format: "needs %.2f", threshold)) }
        return "Judge: \(word)" + (scores.isEmpty ? "" : " (\(scores.joined(separator: ", ")))")
    }
}

/// One possible duplicate from `GET /people/merge-candidates`, with what the assistant and the
/// merge judge said about it, which the shared `MergeCandidate` leaves out.
struct DesktopMergeSuggestion: Decodable, Equatable {
    let candidate: MergeCandidate
    let adjudicationVerdict: String?
    let adjudicationReason: String?
    let adjudicatedAt: String?
    let needsOperator: Bool
    let judgement: DesktopMergeJudgement?

    private enum CodingKeys: String, CodingKey {
        case adjudicationVerdict, adjudicationReason, adjudicatedAt, needsOperator, judgement
    }

    init(from decoder: Decoder) throws {
        candidate = try MergeCandidate(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        adjudicationVerdict = try container.decodeIfPresent(String.self, forKey: .adjudicationVerdict)
        adjudicationReason = try container.decodeIfPresent(String.self, forKey: .adjudicationReason)
        adjudicatedAt = try container.decodeIfPresent(String.self, forKey: .adjudicatedAt)
        needsOperator = try container.decodeIfPresent(Bool.self, forKey: .needsOperator) ?? false
        judgement = try container.decodeIfPresent(DesktopMergeJudgement.self, forKey: .judgement)
    }

    init(candidate: MergeCandidate, verdict: String? = nil, reason: String? = nil, needsOperator: Bool = false,
         judgement: DesktopMergeJudgement? = nil, adjudicatedAt: String? = nil) {
        self.candidate = candidate
        adjudicationVerdict = verdict
        adjudicationReason = reason
        self.adjudicatedAt = adjudicatedAt
        self.needsOperator = needsOperator
        self.judgement = judgement
    }

    /// The assistant's take in words, or nil when it has none or the judge's own verdict says it.
    var assistantNote: (label: String, reason: String, yourCall: Bool)? {
        guard let verdict = adjudicationVerdict, let reason = adjudicationReason, !reason.isEmpty else { return nil }
        if stampedByJudge { return nil }
        // A pending suggestion with a "merge" verdict is one a safeguard held back.
        let label = verdict == "merge" ? "same person, but held back for you" : verdict
        return (label, reason, needsOperator)
    }

    /// Whether the verdict on the suggestion is the judge's own, which `judgeNote` already says: the
    /// judge enforced it and nothing adjudicated the suggestion after the judge decided.
    var stampedByJudge: Bool {
        guard let judgement, judgement.enforced, let decided = judgement.createdAt,
              let adjudicated = DesktopFriendlyDate.parse(adjudicatedAt) else { return false }
        return adjudicated.timeIntervalSince1970 * 1000 <= decided
    }

    var judgeNote: String? { judgement.map(\.summary) }
}

/// One group of people Omnesis thinks are the same, built from the suggestions that share a cluster.
struct DesktopMergeCluster: Identifiable, Equatable {
    let id: String
    let candidateIds: [String]
    let people: [MergeRulePerson]
    var notes: [DesktopMergeSuggestion] = []

    /// A name-like member's name for the card's title, as the portal picks it.
    var title: String {
        let named = people.filter { $0.canonicalName.contains(" ") && !$0.canonicalName.contains("@") }
        return (named.first ?? people.first)?.canonicalName ?? "Unknown"
    }
}

enum DesktopMergeStatus: String, CaseIterable, Identifiable {
    case pending, denied
    var id: String { rawValue }
    var title: String { self == .pending ? "To Review" : "Not the Same" }
}

@MainActor @Observable
final class DesktopMergeCandidatesModel {
    var clusters: [DesktopMergeCluster] = []
    var counts: MergeCandidateCounts?
    var loaded = false
    var failure: String?
    /// Per cluster, the people left out of its merge. Everyone is included until unticked.
    var excluded: [String: Set<String>] = [:]
    var notice: String?
    private var nextCursor: String?
    private var generation = UUID()
    private var displayed: DesktopPeopleRequest?

    func matches(_ request: DesktopPeopleRequest) -> Bool {
        loaded && displayed == request
    }

    init(clusters: [DesktopMergeCluster] = [], loaded: Bool = false) {
        self.clusters = clusters
        self.loaded = loaded
        if loaded { displayed = DesktopPeopleRequest(contextID: nil, query: "", filter: DesktopMergeStatus.pending.rawValue) }
    }

    var hasMore: Bool { nextCursor != nil }

    static func clusters(_ suggestions: [DesktopMergeSuggestion]) -> [DesktopMergeCluster] {
        var order: [String] = []
        var grouped: [String: (ids: [String], people: [MergeRulePerson], notes: [DesktopMergeSuggestion])] = [:]
        for suggestion in suggestions {
            let candidate = suggestion.candidate
            let key = candidate.clusterId ?? candidate.id
            if grouped[key] == nil {
                order.append(key)
                grouped[key] = ([], [], [])
            }
            grouped[key]?.ids.append(candidate.id)
            grouped[key]?.notes.append(suggestion)
            for person in candidate.resolvedSideA + candidate.resolvedSideB where grouped[key]?.people.contains(where: { $0.id == person.id }) == false {
                grouped[key]?.people.append(person)
            }
        }
        return order.compactMap { key in
            grouped[key].map { DesktopMergeCluster(id: key, candidateIds: $0.ids, people: $0.people, notes: $0.notes) }
        }
        .filter { $0.people.count >= 2 }
    }

    func included(_ cluster: DesktopMergeCluster) -> [String] {
        let left = excluded[cluster.id] ?? []
        return cluster.people.map(\.id).filter { !left.contains($0) }
    }

    func toggle(_ personId: String, in cluster: DesktopMergeCluster) {
        var left = excluded[cluster.id] ?? []
        if left.contains(personId) { left.remove(personId) } else { left.insert(personId) }
        excluded[cluster.id] = left
    }

    func toggleAll(_ cluster: DesktopMergeCluster) {
        excluded[cluster.id] = included(cluster).count == cluster.people.count ? Set(cluster.people.map(\.id)) : []
    }

    private struct Page: Decodable {
        let items: [DesktopMergeSuggestion]
        let counts: MergeCandidateCounts?
        let pageInfo: PageInfo?
    }

    func load(status: DesktopMergeStatus, query: String, context: DesktopAPIContext) async {
        let current = UUID()
        generation = current
        let request = DesktopPeopleRequest(contextID: context.id, query: query, filter: status.rawValue)
        do {
            let page = try await fetch(status: status, query: query, cursor: nil, context: context)
            guard generation == current, !Task.isCancelled, context.isCurrent else { return }
            clusters = Self.clusters(page.items)
            counts = page.counts ?? counts
            nextCursor = page.pageInfo?.nextCursor
            excluded = [:]
            failure = nil
        } catch {
            guard generation == current, !Task.isCancelled, context.isCurrent, !DesktopPlainFailure.isCancellation(error) else { return }
            if displayed != request {
                clusters = []
                nextCursor = nil
                excluded = [:]
            }
            failure = DesktopPlainFailure.message(error, fallback: "Possible duplicates could not be loaded.")
        }
        displayed = request
        loaded = true
    }

    func loadMore(status: DesktopMergeStatus, query: String, context: DesktopAPIContext) async throws {
        let request = DesktopPeopleRequest(contextID: context.id, query: query, filter: status.rawValue)
        guard matches(request), let cursor = nextCursor else { return }
        let current = generation
        let page = try await fetch(status: status, query: query, cursor: cursor, context: context)
        guard current == generation, nextCursor == cursor, !Task.isCancelled, context.isCurrent else { return }
        let known = Set(clusters.map(\.id))
        clusters += Self.clusters(page.items).filter { !known.contains($0.id) }
        nextCursor = page.pageInfo?.nextCursor
    }

    private func fetch(status: DesktopMergeStatus, query: String, cursor: String?, context: DesktopAPIContext) async throws -> Page {
        var path = "people/merge-candidates?status=\(status.rawValue)&clusterLimit=25"
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        if !trimmed.isEmpty { path += "&q=" + (try pathPart(trimmed)) }
        if let cursor { path += "&cursor=" + (try pathPart(cursor)) }
        return try await context.request("GET", path)
    }

    /// Merges the people still ticked in `cluster`, or dismisses the whole group as not the same.
    func decide(_ cluster: DesktopMergeCluster, same: Bool, context: DesktopAPIContext) async throws {
        let current = generation
        let ids = included(cluster)
        if same, ids.count < 2 { throw DesktopAPIError.message("Tick at least two people to merge.") }
        do {
            try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                if same {
                    try await client.mergeCluster(personIds: ids)
                } else {
                    for id in cluster.candidateIds { try await client.denyMergeCandidate(id: id) }
                }
            }
        } catch {
            if DesktopPlainFailure.isCancellation(error) { throw error }
            throw DesktopAPIError.message(DesktopPlainFailure.message(error, fallback: "That choice could not be saved. Try again."))
        }
        guard current == generation, context.isCurrent else { return }
        clusters.removeAll { $0.id == cluster.id }
        notice = same ? "Merged \(ids.count) people. It shows everywhere within a few seconds."
            : "Dismissed. These \(cluster.people.count) won’t be suggested as one person again."
    }
}
