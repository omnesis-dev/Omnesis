// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Per-result score components emitted when `verbose: true` is set on
/// the search request. Mirrors `ScoreBreakdown` in
/// `packages/gateway/src/search/types.ts:65`.
public struct SearchScoreBreakdown: Decodable, Hashable, Sendable {
    public let bm25Rank: Int?
    public let vectorRank: Int?
    public var imageRank: Int?
    /// How clearly the picture shows what was searched for.
    public var imageStrength: Double?
    public let rrfScore: Double?
    public let rankBonus: Double?
    public let typeBoost: Double?
    public let relevanceBoost: Double?
    public let sourcePrior: Double?
    public let finalScore: Double?
    /// The rank among the documents about the time the query named.
    public var temporalRank: Int?
}

/// Response wrapper from `POST /search`. Carries everything the portal's
/// verbose view shows: stage-by-stage timing, model identifiers, parsed
/// filters, and the debug block (model readiness + query length).
public struct SearchResponse: Decodable, Sendable {
    public let results: [SearchResultItem]
    public let model: String?
    public let models: SearchModels?
    public let query: SearchQueryReport?
    public let timing: SearchTiming?
    public let stages: SearchStages?
    public let debug: SearchDebugInfo?
    /// How many pictures match, listed or not. Nil when image search did not
    /// run, and from a gateway that does not count them.
    public var imageMatches: Int?
    /// What the gateway could not do with the query as it was written.
    var notices: [SearchNotice]?

    /// Nothing was found because the gateway does not know which person `me` is.
    var ownerUnknown: Bool {
        notices?.contains { notice in
            notice.filter == "person" && notice.level == "error" && notice.token?.lowercased().hasSuffix(":me") == true
        } == true
    }

    struct SearchNotice: Decodable {
        let filter: String?
        let level: String?
        let token: String?
    }

    public struct SearchModels: Decodable, Sendable {
        public let embedding: String?
    }

    public struct SearchQueryReport: Decodable, Sendable {
        public let original: String?
        public let effectiveText: String?
        public var parsedFilters: SearchParsedFilters?
        public var temporal: SearchTimeIntent?
    }

    public struct SearchTiming: Decodable, Sendable {
        public let totalMs: Double?
        public let bm25Ms: Double?
        public let vectorMs: Double?
        public let bm25Candidates: Int?
        public let vectorCandidates: Int?
    }

    /// Per-stage execution report. Mirrors `SearchStageReport` in
    /// `packages/gateway/src/search/types.ts:98`.
    public struct StageReport: Decodable, Sendable {
        public let status: String?
        public let reason: String?
        public let durationMs: Double?
        public let candidates: Int?
        public let method: String?
        public let rrfK: Int?
        public let bm25Weight: Double?
        public let vectorWeight: Double?
        public let resultCount: Int?
        public let quantization: String?
        public let rescore: Bool?
        public let effectiveK: Int?
        public let embedMs: Double?
        public let sqlMs: Double?
        public var temporalWeight: Double?
        public var imageWeight: Double?
        public var eventDocuments: Int?
        public var ranking: String?
    }

    public struct SearchStages: Decodable, Sendable {
        public let bm25: StageReport?
        public let vector: StageReport?
        public var image: StageReport?
        public let fusion: StageReport?
        public let boost: StageReport?
        public let refCount: StageReport?
        public var temporal: StageReport?
    }

    public struct SearchDebugInfo: Decodable, Sendable {
        public let modelState: ModelState?
        public let query: QueryLengths?

        public struct ModelState: Decodable, Sendable {
            public let vector: String?
        }

        public struct QueryLengths: Decodable, Sendable {
            public let inputLength: Int?
        }
    }
}

/// The filters read out of a query's text.
public struct SearchParsedFilters: Decodable, Sendable {
    public var documentTypes: [String]?
    public var sourceIds: [String]?
    public var personFilters: [SearchPersonFilter]?
    public var tags: [String]?
    public var dateFrom: String?
    public var dateTo: String?
}

/// Whom a query asks about, and in which roles; no roles means any.
public struct SearchPersonFilter: Decodable, Sendable {
    public let refs: [String]
    public var roles: [String]?
}

/// The time a query named.
public struct SearchTimeIntent: Decodable, Sendable {
    public let windows: [SearchTimeWindow]?
}

/// A phrase about time and the instants it covers, the end excluded.
public struct SearchTimeWindow: Decodable, Sendable {
    public let text: String
    public let start: String
    public let endExclusive: String
}
