// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The owner's decisions about the people graph: who they are, and who is the
/// same person as whom. Every change here needs `admin` scope, which paired
/// apps hold.
extension SearchClient {
    // MARK: - Which person is the owner

    /// GET `/admin/self/candidate` — the address to offer as the owner's own,
    /// when nobody is yet.
    public func selfCandidate() async throws -> SelfCandidate? {
        struct Wrap: Decodable { let candidate: SelfCandidate? }
        let (data, _) = try await dispatch(method: "GET", path: "/admin/self/candidate", body: nil)
        return try decodeOrThrow(Wrap.self, from: data).candidate
    }

    /// PUT `/admin/self` — make the person known by `email` the owner. Gateways
    /// that cannot record it answer 404.
    public func setSelf(email: String) async throws {
        _ = try await dispatch(method: "PUT", path: "/admin/self", body: encoder.encode(["email": email]))
    }

    // MARK: - Who is on a document

    /// POST `/documents/people-bulk` — the people on each of these documents,
    /// by document id. Documents with nobody on them may be left out.
    func documentPeople(ids: [String]) async throws -> [String: DocumentPeople] {
        struct Wrap: Decodable { let docs: [String: DocumentPeople]? }
        var found: [String: DocumentPeople] = [:]
        // The gateway takes 200 documents a request.
        for start in stride(from: 0, to: ids.count, by: 200) {
            let (data, _) = try await dispatch(
                method: "POST",
                path: "/documents/people-bulk",
                body: encoder.encode(["ids": Array(ids[start ..< min(start + 200, ids.count)])])
            )
            try found.merge(decodeOrThrow(Wrap.self, from: data).docs ?? [:]) { _, latest in latest }
        }
        return found
    }

    // MARK: - Merge rules

    /// GET `/people/:id/merge-rules` — the active rules that touch this person.
    public func personMergeRules(id: String, limit: Int = 100, cursor: String? = nil) async throws -> PersonMergeRulesPage {
        let path = queryPath(
            "/people/\(percentEncode(id))/merge-rules",
            items: [
                URLQueryItem(name: "resolve", value: "1"),
                URLQueryItem(name: "limit", value: String(limit)),
                URLQueryItem(name: "cursor", value: cursor),
            ]
        )
        let (data, _) = try await dispatch(method: "GET", path: path, body: nil)
        return try decodeOrThrow(PersonMergeRulesPage.self, from: data)
    }

    /// POST `/people/merge-rules` — record that two aliases name one person. The
    /// identities join in a later pass, so the merge shows some seconds after
    /// this returns. Recording a rule that exists already changes nothing.
    public func createMergeRule(_ rule: NewMergeRule) async throws {
        _ = try await dispatch(method: "POST", path: "/people/merge-rules", body: encoder.encode(rule))
    }

    /// DELETE `/people/merge-rules/:id` — drop one rule, or veto one the gateway
    /// detected itself.
    public func deleteMergeRule(id: String) async throws {
        _ = try await dispatch(method: "DELETE", path: "/people/merge-rules/\(percentEncode(id))", body: nil)
    }

    /// DELETE `/people/merge-rules/group/:groupId` — undo everything one cluster
    /// merge recorded.
    public func deleteMergeRuleGroup(id: String) async throws {
        _ = try await dispatch(method: "DELETE", path: "/people/merge-rules/group/\(percentEncode(id))", body: nil)
    }

    /// GET `/people/merge-judge/decisions/:id`. Gateways that keep no such record 404.
    public func mergeDecision(id: String) async throws -> MergeDecisionInspection {
        let (data, _) = try await dispatch(
            method: "GET",
            path: "/people/merge-judge/decisions/\(percentEncode(id))",
            body: nil
        )
        return try decodeOrThrow(MergeDecisionInspection.self, from: data)
    }
}

/// An address the gateway thinks may be the owner's own, from an account they connected.
public struct SelfCandidate: Decodable, Equatable, Sendable {
    public let email: String

    public init(email: String) {
        self.email = email
    }
}

public struct PersonMergeRulesPage: Decodable, Sendable {
    public let rules: [MergeRule]
    public let pageInfo: PageInfo?
}

/// Body of `POST /people/merge-rules`: the two aliases name one person.
public struct NewMergeRule: Encodable, Equatable, Sendable {
    public let sideA: MergeRuleSide
    public let sideB: MergeRuleSide
    /// `a` or `b` — the side whose identity survives.
    public let winnerSide: String
    public let reason: String?
}
