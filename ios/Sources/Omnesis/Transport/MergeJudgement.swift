// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the gateway's merge judge decided about a pair of people, as it rides
/// on a merge candidate and on a merge-rule source. `lane` and `verdict` are
/// open strings: a gateway may name one this build does not know.
public struct MergeJudgement: Decodable, Hashable, Sendable {
    public let id: String
    public let lane: String?
    public let verdict: String?
    /// Nil when the judge could not answer.
    public let score: Double?
    public let threshold: Double?
    /// False while the judge only observes and nothing is acted on.
    public let enforced: Bool?
    /// Epoch milliseconds.
    public let createdAt: Double?

    public init(
        id: String,
        lane: String?,
        verdict: String? = nil,
        score: Double? = nil,
        threshold: Double? = nil,
        enforced: Bool? = nil,
        createdAt: Double? = nil
    ) {
        self.id = id
        self.lane = lane
        self.verdict = verdict
        self.score = score
        self.threshold = threshold
        self.enforced = enforced
        self.createdAt = createdAt
    }
}

/// A row's optional judgement: one this build cannot read is nil for that row alone.
@propertyWrapper
public struct LenientJudgement: Decodable, Hashable, Sendable {
    public var wrappedValue: MergeJudgement?

    public init(wrappedValue: MergeJudgement?) {
        self.wrappedValue = wrappedValue
    }

    public init(from decoder: Decoder) throws {
        wrappedValue = try? MergeJudgement(from: decoder)
    }
}

extension KeyedDecodingContainer {
    /// Keeps a missing key as nil instead of failing the row.
    func decode(_ type: LenientJudgement.Type, forKey key: Key) throws -> LenientJudgement {
        try decodeIfPresent(type, forKey: key) ?? LenientJudgement(wrappedValue: nil)
    }
}

/// `GET /people/merge-judge/decisions/:id` — the request and answer behind one judgement.
public struct MergeDecisionInspection: Decodable, Sendable {
    public let input: Input?
    /// The ledger row's own copy, served where the exact capture is gone.
    public let retained: Retained?

    public init(input: Input? = nil, retained: Retained? = nil) {
        self.input = input
        self.retained = retained
    }

    public struct Input: Decodable, Sendable {
        /// `available`, `oversized`, or another word for a capture that cannot be shown.
        public let availability: String?
        public let request: JSONValue?
        public let response: JSONValue?
        public let error: JSONValue?

        public init(
            availability: String?,
            request: JSONValue? = nil,
            response: JSONValue? = nil,
            error: JSONValue? = nil
        ) {
            self.availability = availability
            self.request = request
            self.response = response
            self.error = error
        }
    }

    public struct Retained: Decodable, Sendable {
        public let request: JSONValue?
        public let response: JSONValue?
        /// `redacted` when source text was removed from the kept request.
        public let requestFidelity: String?

        public init(request: JSONValue?, response: JSONValue?, requestFidelity: String? = nil) {
            self.request = request
            self.response = response
            self.requestFidelity = requestFidelity
        }
    }
}
