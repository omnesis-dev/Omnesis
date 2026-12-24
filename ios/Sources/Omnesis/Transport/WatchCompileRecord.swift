// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How a watch was compiled, as the ledger keeps it once the compile is over.
public struct WatchCompileRecord: Decodable, Equatable, Sendable {
    public struct Attempt: Decodable, Equatable, Hashable, Sendable {
        public let fileName: String
        public let attempt: Int?
    }

    public let request: String?
    /// `completed`, `pending` or `failed`.
    public let status: String
    public let failureCode: String?
    /// The `backend/model` it ran on; nil when nothing recorded it.
    public let model: String?
    public let startedAt: Date?
    /// Why it could not be compiled, one sentence each.
    public let refusals: [String]
    /// The stored transcripts, one per attempt. Empty once they are no longer kept.
    public let attempts: [Attempt]

    private enum CodingKeys: String, CodingKey { case compile, transcripts }
    private enum CompileKeys: String, CodingKey { case request, status, failureCode, model, startedAt, refusals }
    private struct Refusal: Decodable { let sentence: String }

    public init(
        request: String?,
        status: String,
        failureCode: String? = nil,
        model: String? = nil,
        startedAt: Date? = nil,
        refusals: [String] = [],
        attempts: [Attempt] = []
    ) {
        self.request = request
        self.status = status
        self.failureCode = failureCode
        self.model = model
        self.startedAt = startedAt
        self.refusals = refusals
        self.attempts = attempts
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let compile = try values.nestedContainer(keyedBy: CompileKeys.self, forKey: .compile)
        request = compile.lenient(String.self, forKey: .request)
        status = compile.lenient(String.self, forKey: .status) ?? ""
        failureCode = compile.lenient(String.self, forKey: .failureCode)
        model = compile.lenient(String.self, forKey: .model)
        startedAt = compile.lenientInstant(forKey: .startedAt)
        refusals = compile.lenient([LenientElement<Refusal>].self, forKey: .refusals)?
            .compactMap { $0.value?.sentence } ?? []
        attempts = values.lenient([LenientElement<Attempt>].self, forKey: .transcripts)?.compactMap(\.value) ?? []
    }

    /// How it ended, in a word.
    public var outcomeLabel: String {
        if status == "completed" { return String(localized: "Compiled") }
        if status == "pending" { return String(localized: "Compiling") }
        return switch failureCode {
        case "refused": String(localized: "Could not be compiled")
        case "timed_out": String(localized: "Timed out")
        case "withdrawn": String(localized: "Withdrawn")
        default: String(localized: "Failed")
        }
    }
}

/// A stored transcript, read as the steps a live compile shows: the agent
/// events in order, with one message's streamed pieces joined back together.
struct StoredCompileTranscript: Decodable {
    let entries: [WatchCompileEntry]

    private enum CodingKeys: String, CodingKey { case events, finalText }
    private struct Event: Decodable {
        let type: String
        let payload: JSONValue?
    }

    private struct Step {
        let kind: String
        var key: String?
        var text: String
    }

    /// The longest text one step shows, as the gateway bounds a live one.
    private static let maxTextChars = 4000

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let events = values.lenient([LenientElement<Event>].self, forKey: .events)?.compactMap(\.value) ?? []
        var steps: [Step] = []
        var tools: [String: String] = [:]
        var sawRequest = false
        for event in events {
            guard case .object(let payload)? = event.payload else { continue }
            func text(_ key: String) -> String {
                payload[key]?.stringValue ?? ""
            }
            switch event.type {
            case "agent.user.message":
                steps.append(Step(kind: sawRequest ? "feedback" : "request", text: text("text")))
                sawRequest = true
            case "agent.text.delta", "agent.thinking.delta":
                let kind = event.type == "agent.text.delta" ? "reply" : "thinking"
                let key = "\(kind):\(text("messageId"))"
                if let last = steps.indices.last, steps[last].key == key {
                    steps[last].text += text("delta")
                } else {
                    steps.append(Step(kind: kind, key: key, text: text("delta")))
                }
            case "agent.tool.start":
                tools[text("toolCallId")] = text("tool")
                let summary = text("argsSummary")
                let args = summary.isEmpty ? payload["args"].map(Self.compact) ?? "" : summary
                steps.append(Step(kind: "tool_call", text: "\(text("tool")) \(args)"))
            case "agent.tool.result":
                let result = payload["result"].map(Self.compact) ?? ""
                let named = tools[text("toolCallId")].map { "\($0): \(result)" }
                steps.append(Step(kind: "tool_result", text: named ?? result))
            case "agent.error":
                steps.append(Step(kind: "error", text: text("message")))
            default:
                continue
            }
        }
        if !steps.contains(where: { $0.kind == "reply" }), let final = values.lenient(String.self, forKey: .finalText) {
            steps.append(Step(kind: "reply", text: final))
        }
        entries = steps
            .map { Step(kind: $0.kind, text: $0.text.trimmingCharacters(in: .whitespacesAndNewlines)) }
            .filter { !$0.text.isEmpty }
            .enumerated()
            .map { index, step in
                let long = step.text.count > Self.maxTextChars
                return WatchCompileEntry(
                    seq: index,
                    kind: step.kind,
                    text: long ? String(step.text.prefix(Self.maxTextChars)) + "…" : step.text
                )
            }
    }

    private static func compact(_ value: JSONValue) -> String {
        if let text = value.stringValue { return text }
        guard let data = try? JSONEncoder().encode(value) else { return "" }
        return String(data: data, encoding: .utf8) ?? ""
    }
}
