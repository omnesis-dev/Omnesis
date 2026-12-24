// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// MARK: - People merge rules

/// One operator-visible merge rule. Mirrors `MergeRuleWithResolved` in
/// `packages/gateway/src/domain/merge/types.ts`. A rule records that one
/// pre-merge identity (`sideA`) and another (`sideB`) name the same
/// person; `winnerSide` is the survivor and the other is the loser. With
/// `resolve`+`details`+`preMerge` the gateway fills `resolvedSideA` /
/// `resolvedSideB` with the pre-merge people each side carried.
public struct MergeRule: Decodable, Identifiable, Hashable, Sendable {
    public let id: String
    /// `system` (auto-detected) or `user` (operator-issued).
    public let kind: String
    public let sideA: MergeRuleSide
    public let sideB: MergeRuleSide
    /// `a` or `b` — which side survives the merge.
    public let winnerSide: String
    public let reason: String?
    public let createdAt: String?
    /// Correlation id shared by all rules from one cluster-merge action;
    /// null for single-pair and auto-detected rules.
    public let groupId: String?
    public let resolvedSideA: [MergeRulePerson]?
    public let resolvedSideB: [MergeRulePerson]?

    public init(
        id: String,
        kind: String,
        sideA: MergeRuleSide,
        sideB: MergeRuleSide,
        winnerSide: String,
        reason: String? = nil,
        createdAt: String? = nil,
        groupId: String? = nil,
        resolvedSideA: [MergeRulePerson]? = nil,
        resolvedSideB: [MergeRulePerson]? = nil
    ) {
        self.id = id
        self.kind = kind
        self.sideA = sideA
        self.sideB = sideB
        self.winnerSide = winnerSide
        self.reason = reason
        self.createdAt = createdAt
        self.groupId = groupId
        self.resolvedSideA = resolvedSideA
        self.resolvedSideB = resolvedSideB
    }
}

/// One alias side of a merge rule — the (aliasType, alias) tuple the
/// rule was keyed on. Mirrors `MergeRuleSide` in the gateway.
public struct MergeRuleSide: Codable, Hashable, Sendable {
    public let aliasType: String
    public let alias: String

    public init(aliasType: String, alias: String) {
        self.aliasType = aliasType
        self.alias = alias
    }
}

/// A person one side of a merge rule currently resolves to (pre-merge
/// view). Mirrors `ResolvedSidePerson` in the gateway. The optional
/// fields are filled only when the rule list is fetched with `details`.
public struct MergeRulePerson: Decodable, Identifiable, Hashable, Sendable {
    public let id: String
    public let canonicalName: String
    public let aliases: [MergeRuleSide]?
    public let sourceIds: [String]?
    /// When this row is the merged loser, the canonical's display name.
    public let mergedIntoCanonicalName: String?

    public init(
        id: String,
        canonicalName: String,
        aliases: [MergeRuleSide]? = nil,
        sourceIds: [String]? = nil,
        mergedIntoCanonicalName: String? = nil
    ) {
        self.id = id
        self.canonicalName = canonicalName
        self.aliases = aliases
        self.sourceIds = sourceIds
        self.mergedIntoCanonicalName = mergedIntoCanonicalName
    }
}

public struct MergeRuleGroupsPage: Decodable, Sendable {
    public let items: [MergeRuleGroup]
    public let pageInfo: PageInfo
}

public struct MergeRuleGroup: Decodable, Identifiable, Sendable {
    public var id: String {
        key
    }

    public let key: String
    public let person: MergeRulePerson?
    public let name: String
    public let canonicalEmail: String?
    public let sourceIds: [String]
    public let kinds: [String]
    public let ruleIds: [String]
    public let groupIds: [String]
    public let latest: String?
    public let sources: [MergeRuleGroupSource]
}

public struct MergeRuleGroupSource: Decodable, Identifiable, Sendable {
    public var id: String {
        ruleId
    }

    public let ruleId: String
    public let groupId: String?
    public let alias: String
    public let aliasType: String
    public let name: String?
    public let personId: String?
    public let sourceIds: [String]
    public let when: String?
    public let reason: String?
    /// The merge judge's decision, when that is what made the rule.
    @LenientJudgement public var judgement: MergeJudgement?
}

// MARK: - People merge candidates

/// `GET /people/merge-candidates` response — the canonical `Page<T>`
/// envelope plus an endpoint-specific `counts` block. Mirrors the portal's
/// payload (`{ items, pageInfo, counts }`).
public struct MergeCandidatesPage: Decodable, Sendable {
    public let items: [MergeCandidate]
    public let counts: MergeCandidateCounts
    public let pageInfo: PageInfo

    public init(
        items: [MergeCandidate],
        counts: MergeCandidateCounts,
        pageInfo: PageInfo? = nil
    ) {
        self.items = items
        self.counts = counts
        self.pageInfo = pageInfo ?? .exhausted(limit: items.count)
    }

    private enum CodingKeys: String, CodingKey {
        case items, counts, pageInfo
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        items = try container.decodeIfPresent([MergeCandidate].self, forKey: .items) ?? []
        counts = try container.decode(MergeCandidateCounts.self, forKey: .counts)
        pageInfo = try container.decodeIfPresent(PageInfo.self, forKey: .pageInfo)
            ?? .exhausted(limit: items.count)
    }
}

/// pending / accepted / denied totals for the review queue's stats bar.
public struct MergeCandidateCounts: Decodable, Hashable, Sendable {
    public let pending: Int
    public let accepted: Int
    public let denied: Int

    public init(pending: Int, accepted: Int, denied: Int) {
        self.pending = pending
        self.accepted = accepted
        self.denied = denied
    }
}

/// One enriched merge candidate — a probable-duplicate pair the detector
/// surfaced. Mirrors the gateway's enriched candidate row: `clusterId`
/// groups pairs into one connected-component decision, and `resolvedSideA` /
/// `resolvedSideB` carry the people each side resolves to (the cluster card
/// is built by unioning these across a cluster's candidates). The adjudication
/// is the assistant's opinion on the pair and `judgement` the merge judge's
/// scored decision; both are nil until something has looked at the pair.
public struct MergeCandidate: Decodable, Identifiable, Hashable, Sendable {
    public let id: String
    public let clusterId: String?
    public let resolvedSideA: [MergeRulePerson]
    public let resolvedSideB: [MergeRulePerson]
    public let adjudicationVerdict: String?
    public let adjudicationReason: String?
    /// ISO-8601.
    public let adjudicatedAt: String?
    /// The assistant left this pair for the owner to decide.
    public let needsOperator: Bool
    public let judgement: MergeJudgement?

    public init(
        id: String,
        clusterId: String? = nil,
        resolvedSideA: [MergeRulePerson] = [],
        resolvedSideB: [MergeRulePerson] = [],
        adjudicationVerdict: String? = nil,
        adjudicationReason: String? = nil,
        adjudicatedAt: String? = nil,
        needsOperator: Bool = false,
        judgement: MergeJudgement? = nil
    ) {
        self.id = id
        self.clusterId = clusterId
        self.resolvedSideA = resolvedSideA
        self.resolvedSideB = resolvedSideB
        self.adjudicationVerdict = adjudicationVerdict
        self.adjudicationReason = adjudicationReason
        self.adjudicatedAt = adjudicatedAt
        self.needsOperator = needsOperator
        self.judgement = judgement
    }

    enum CodingKeys: String, CodingKey {
        case id, clusterId, resolvedSideA, resolvedSideB
        case adjudicationVerdict, adjudicationReason, adjudicatedAt, needsOperator, judgement
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        clusterId = try container.decodeIfPresent(String.self, forKey: .clusterId)
        resolvedSideA = try container.decodeIfPresent([MergeRulePerson].self, forKey: .resolvedSideA) ?? []
        resolvedSideB = try container.decodeIfPresent([MergeRulePerson].self, forKey: .resolvedSideB) ?? []
        // An opinion is extra to the pair: one this build cannot read is left out.
        adjudicationVerdict = try? container.decodeIfPresent(String.self, forKey: .adjudicationVerdict)
        adjudicationReason = try? container.decodeIfPresent(String.self, forKey: .adjudicationReason)
        adjudicatedAt = try? container.decodeIfPresent(String.self, forKey: .adjudicatedAt)
        needsOperator = (try? container.decodeIfPresent(Bool.self, forKey: .needsOperator)) == true
        judgement = try? container.decodeIfPresent(MergeJudgement.self, forKey: .judgement)
    }
}

/// Result of `POST /people/merge-candidates/merge-cluster`. Mirrors
/// `MergeClusterResult` in `packages/gateway/src/merge-candidates.ts`.
public struct MergeClusterResult: Decodable, Sendable {
    /// Number of `kind='user'` rules created to unify the people.
    public let rulesCreated: Int
    /// The surviving canonical the others were bridged to (null when nothing merged).
    public let anchorId: String?
    /// Correlation id stamped on every rule the call created (null when none).
    public let groupId: String?

    public init(rulesCreated: Int, anchorId: String? = nil, groupId: String? = nil) {
        self.rulesCreated = rulesCreated
        self.anchorId = anchorId
        self.groupId = groupId
    }
}
