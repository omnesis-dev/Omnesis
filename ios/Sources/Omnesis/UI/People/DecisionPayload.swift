// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A judge's request and answer read into plain rows, whichever store the
/// gateway found them in.
struct DecisionPayload: Equatable {
    /// `name` is nil where the request carried one block of text.
    struct Field: Equatable {
        let name: String?
        let value: String
    }

    struct Question: Equatable {
        let id: String
        let instructions: String?
        let criteria: [Field]
    }

    enum AnswerKind: Equatable {
        case yes(Double?)
        case choice(String)
        case score(Double?)
    }

    struct Answer: Equatable {
        let id: String
        let kind: AnswerKind
        let confidence: Double?
        let explanation: String?
        let probabilities: [Probability]
    }

    struct Probability: Equatable {
        let key: String
        let description: String?
        let share: Double

        /// The possibility without the conditions it was explained with: "Different people" from a whole paragraph.
        var shortDescription: String {
            guard let description else { return key }
            return description.split(maxSplits: 1, whereSeparator: { $0 == "." || $0 == ":" }).first.map(String.init) ?? key
        }
    }

    let state: [Field]
    let questions: [Question]
    let answeredBy: String?
    let answers: [Answer]
    let hasRequest: Bool
    let hasResponse: Bool
    let failure: String?
    /// The ledger's kept copy rather than the exact capture.
    let retained: Bool
    let redacted: Bool

    /// Nil when the gateway holds neither the exact capture nor a kept copy.
    init?(_ inspection: MergeDecisionInspection) {
        if let kept = inspection.retained {
            self.init(
                request: kept.request,
                response: kept.response,
                error: nil,
                retained: true,
                redacted: kept.requestFidelity == "redacted"
            )
        } else if let input = inspection.input, input.availability == "available" {
            self.init(request: input.request, response: input.response, error: input.error, retained: false, redacted: false)
        } else {
            return nil
        }
    }

    private init(request: JSONValue?, response: JSONValue?, error: JSONValue?, retained: Bool, redacted: Bool) {
        let body = request?.members ?? [:]
        let asked = body["questions"]?.members ?? [:]
        let answer = response?.members ?? [:]
        state = Self.fields(body["state"])
        questions = asked.sorted { $0.key < $1.key }.map { id, value in
            Question(id: id, instructions: value.members["instructions"]?.prose, criteria: Self.fields(value.members["criteria"]))
        }
        answeredBy = answer["model"]?.prose
        answers = (answer["answers"]?.members ?? [:]).sorted { $0.key < $1.key }.map { id, value in
            Self.answer(id, value.members, criteria: Self.fields(asked[id]?.members["criteria"]))
        }
        hasRequest = request?.isPresent == true
        hasResponse = response?.isPresent == true
        failure = error?.prose
        self.retained = retained
        self.redacted = redacted
    }

    /// Rows named by their key, or by their position in a list.
    private static func fields(_ value: JSONValue?) -> [Field] {
        switch value {
        case .none, .null: []
        case .object(let members):
            members.sorted { $0.key < $1.key }.map { Field(name: $0.key, value: $0.value.prose ?? "") }
        case .array(let values):
            values.enumerated().map { Field(name: String($0.offset), value: $0.element.prose ?? "") }
        case .some(let single): single.prose.map { [Field(name: nil, value: $0)] } ?? []
        }
    }

    private static func answer(_ id: String, _ answer: [String: JSONValue], criteria: [Field]) -> Answer {
        let kind: AnswerKind = switch answer["type"]?.prose {
        case "noul": .yes(answer["noul"]?.number)
        case "choice": .choice(answer["choice"]?.prose ?? "")
        default: .score(answer["score"]?.number)
        }
        let shares = (answer["probabilities"]?.members ?? [:]).sorted { $0.key < $1.key }
        return Answer(
            id: id,
            kind: kind,
            confidence: answer["confidence"]?.number,
            explanation: answer["explanation"]?.prose,
            probabilities: shares.compactMap { key, value in
                value.number.map { share in
                    Probability(key: key, description: criteria.first { $0.name == key }?.value.nilIfBlank, share: share)
                }
            }
        )
    }
}

extension JSONValue {
    /// The members of an object; empty for any other value.
    fileprivate var members: [String: JSONValue] {
        if case .object(let value) = self { value } else { [:] }
    }

    fileprivate var number: Double? {
        switch self {
        case .double(let value): value
        case .int(let value): Double(value)
        default: nil
        }
    }

    fileprivate var isPresent: Bool {
        if case .null = self { false } else { true }
    }

    /// The value as text to read: a word or number as it is, anything nested as JSON.
    fileprivate var prose: String? {
        switch self {
        case .null: return nil
        case .string(let text): return text.nilIfBlank
        case .int(let value): return String(value)
        case .double(let value): return String(value)
        case .bool(let value): return String(value)
        case .array, .object:
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            return (try? encoder.encode(self)).flatMap { String(data: $0, encoding: .utf8) }
        }
    }
}
