// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The automatic check's newest verdict on a suggestion or a merge it made, from the decision ledger.
struct DesktopMergeJudgement: Decodable, Equatable {
    let lane: String?
    let verdict: String
    let score: Double?
    let threshold: Double?
    let enforced: Bool
    /// Milliseconds since 1970, when the check decided.
    let createdAt: Double?

    var modelId: String?

    /// What the check answered and what came of it, its score and its model, one per line.
    var technicalLines: [String] {
        let answer = switch lane {
        case "merge": enforced ? "Same person, merged" : "Same person, not acted on"
        case "distinct": enforced ? "Different people, dismissed" : "Different people, not acted on"
        case "merge-held": "Same person, held back by a safeguard"
        case "distinct-held": "Different people, held back by a safeguard"
        case "unavailable": "The model did not answer"
        default: "Unsure"
        }
        var lines = ["Automatic check: \(answer)"]
        if let score { lines.append(String(format: "Score: %.2f", score)) }
        if let threshold { lines.append(String(format: "Threshold: %.2f", threshold)) }
        if let modelId { lines.append("Model: \(modelId)") }
        return lines
    }
}

/// One possible duplicate from `GET /people/merge-candidates`, with what the assistant and the
/// automatic check said about it.
struct DesktopMergeSuggestion: Decodable, Equatable {
    let candidate: MergeCandidate
    let adjudicationVerdict: String?
    let adjudicationReason: String?
    let adjudicatedAt: String?
    let judgement: DesktopMergeJudgement?

    private enum CodingKeys: String, CodingKey {
        case adjudicationVerdict, adjudicationReason, adjudicatedAt, judgement
    }

    init(from decoder: Decoder) throws {
        candidate = try MergeCandidate(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        adjudicationVerdict = try container.decodeIfPresent(String.self, forKey: .adjudicationVerdict)
        adjudicationReason = try container.decodeIfPresent(String.self, forKey: .adjudicationReason)
        adjudicatedAt = try container.decodeIfPresent(String.self, forKey: .adjudicatedAt)
        judgement = try container.decodeIfPresent(DesktopMergeJudgement.self, forKey: .judgement)
    }

    init(candidate: MergeCandidate, verdict: String? = nil, reason: String? = nil,
         judgement: DesktopMergeJudgement? = nil, adjudicatedAt: String? = nil) {
        self.candidate = candidate
        adjudicationVerdict = verdict
        adjudicationReason = reason
        self.adjudicatedAt = adjudicatedAt
        self.judgement = judgement
    }

    /// What Omnesis makes of the pair, or nil when nothing has looked at it.
    var stance: MergeStance? {
        MergeStance(verdict: adjudicationVerdict, status: candidate.status, judged: judgement != nil,
                    lane: judgement?.lane)
    }

    /// Why the assistant thinks so, unless its reason is the automatic check's own, made of scores.
    var reason: String? {
        guard let reason = adjudicationReason, !reason.isEmpty, !stampedByCheck else { return nil }
        return reason
    }

    /// An acting check writes its decision into the assistant's fields too.
    private var stampedByCheck: Bool {
        guard let judgement, judgement.enforced, let decided = judgement.createdAt,
              let adjudicated = DesktopFriendlyDate.parse(adjudicatedAt) else { return false }
        return adjudicated.timeIntervalSince1970 * 1000 <= decided
    }

    /// The two people, as "Maya Reeves and M. Reeves".
    var pair: String {
        [candidate.resolvedSideA, candidate.resolvedSideB].map { $0.first?.canonicalName ?? "Unknown" }.joined(separator: " and ")
    }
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
    private var ticks = MergeTicks()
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
        ticks.ticked(cluster.people.map(\.id), in: cluster.id, startsTicked: MergeStance.startsTicked(cluster.notes.map(\.stance)))
    }

    func toggle(_ personId: String, in cluster: DesktopMergeCluster) {
        ticks.set([personId], in: cluster.id, ticked: !included(cluster).contains(personId))
    }

    func toggleAll(_ cluster: DesktopMergeCluster) {
        ticks.set(cluster.people.map(\.id), in: cluster.id, ticked: included(cluster).count != cluster.people.count)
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
            failure = nil
        } catch {
            guard generation == current, !Task.isCancelled, context.isCurrent, !DesktopPlainFailure.isCancellation(error) else { return }
            if displayed != request {
                clusters = []
                nextCursor = nil
            }
            failure = DesktopPlainFailure.message(error, fallback: "Possible duplicates could not be loaded.")
        }
        displayed = request
        await refill(status: status, query: query, context: context)
        guard generation == current else { return }
        loaded = true
    }

    /// Reads further pages while nothing of what was read is left to show and the library holds more.
    private func refill(status: DesktopMergeStatus, query: String, context: DesktopAPIContext) async {
        while clusters.isEmpty, failure == nil, let cursor = nextCursor {
            do { try await loadMore(status: status, query: query, context: context) } catch {
                guard context.isCurrent, !DesktopPlainFailure.isCancellation(error) else { return }
                failure = DesktopPlainFailure.message(error, fallback: "Possible duplicates could not be loaded.")
            }
            guard nextCursor != cursor else { return }
        }
    }

    func loadMore(status: DesktopMergeStatus, query: String, context: DesktopAPIContext) async throws {
        let request = DesktopPeopleRequest(contextID: context.id, query: query, filter: status.rawValue)
        guard displayed == request, let cursor = nextCursor else { return }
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
    func decide(
        _ cluster: DesktopMergeCluster, same: Bool, status: DesktopMergeStatus, query: String, context: DesktopAPIContext
    ) async throws {
        let current = generation
        let ids = included(cluster)
        if same, ids.count < 2 { throw DesktopAPIError.message("Tick at least two people to merge.") }
        do {
            try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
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
        ticks.forget(cluster.id)
        if let counts {
            let decided = cluster.candidateIds.count
            self.counts = MergeCandidateCounts(
                pending: max(0, counts.pending - decided), accepted: counts.accepted + (same ? decided : 0),
                denied: counts.denied + (same ? 0 : decided)
            )
        }
        notice = same ? "Merged \(ids.count) people. It shows everywhere within a few seconds."
            : "Dismissed. These \(cluster.people.count) won’t be suggested as one person again."
        await refill(status: status, query: query, context: context)
    }
}
