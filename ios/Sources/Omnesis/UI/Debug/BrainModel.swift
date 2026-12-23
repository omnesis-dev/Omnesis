// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Where a run stands, as the owner reads it.
enum BrainRunState {
    case running, queued, scheduled, retrying, completed, gated, failed, unknown
}

extension Brain.Run {
    func state(now: Date) -> BrainRunState {
        switch status {
        case "completed": return gateVerdict == "skip" ? .gated : .completed
        case "failed": return .failed
        default: break
        }
        if running { return .running }
        guard status == "pending" else { return .unknown }
        guard let due = (nextAttemptAt ?? fireAt)?.date, due > now else { return .queued }
        return attempts > 0 ? .retrying : .scheduled
    }
}

/// One thing a recorded run said, thought or did, in order.
enum TranscriptStep: Equatable {
    case said(String)
    case thought(String)
    case called(ToolCall)
    case failed(String)

    struct ToolCall: Equatable {
        let id: String
        let tool: String
        var summary: String?
        var arguments: JSONValue?
        var result: JSONValue?
    }

    /// The steps of a recorded run. Text that arrived in pieces is joined, and each tool call carries
    /// its result. An event this build does not know is passed over.
    static func steps(_ events: [JSONValue]) -> [TranscriptStep] {
        var steps: [TranscriptStep] = []
        for event in events {
            guard let payload = event["payload"] else { continue }
            switch event["type"]?.text {
            case "agent.text.delta":
                guard let piece = payload["delta"]?.text else { continue }
                if case .said(let before) = steps.last {
                    steps[steps.count - 1] = .said(before + piece)
                } else {
                    steps.append(.said(piece))
                }
            case "agent.thinking.delta":
                guard let piece = payload["delta"]?.text else { continue }
                if case .thought(let before) = steps.last {
                    steps[steps.count - 1] = .thought(before + piece)
                } else {
                    steps.append(.thought(piece))
                }
            case "agent.tool.start":
                steps.append(.called(ToolCall(
                    id: payload["toolCallId"]?.text ?? "",
                    tool: payload["tool"]?.text ?? "",
                    summary: payload["argsSummary"]?.text?.filled,
                    arguments: payload["args"]?.present
                )))
            case "agent.tool.result":
                attach(payload["result"]?.present, to: payload["toolCallId"]?.text ?? "", in: &steps)
            case "agent.error":
                if let message = payload["message"]?.text ?? payload["code"]?.text { steps.append(.failed(message)) }
            default:
                continue
            }
        }
        return steps
    }

    private static func attach(_ result: JSONValue?, to id: String, in steps: inout [TranscriptStep]) {
        for index in steps.indices.reversed() {
            guard case .called(var call) = steps[index], call.id == id else { continue }
            call.result = result
            steps[index] = .called(call)
            return
        }
    }
}

extension JSONValue {
    /// Nil for a value with nothing in it to show.
    fileprivate var present: JSONValue? {
        self == .null || self == .object([:]) ? nil : self
    }
}

enum KnowledgeText {
    /// Page text without the tags that tie a passage to its claim; the claims are listed on their own.
    static func withoutClaimTags(_ markdown: String) -> String {
        markdown.replacingOccurrences(of: "</?claim\\b[^>]*>", with: "", options: .regularExpression)
    }
}

extension [Knowledge.Work] {
    /// The work that has not been done yet, most pressing first.
    var waiting: [Knowledge.Work] {
        let order = ["immediate", "soon", "routine"]
        let pending = filter { $0.status == "pending" && $0.count >= 1 }
        return Dictionary(grouping: pending) { [$0.tier, $0.reason] }
            .map { key, same in
                Knowledge.Work(status: "pending", tier: key[0], reason: key[1], count: same.reduce(0) { $0 + $1.count })
            }
            .sorted {
                let ranks = (order.firstIndex(of: $0.tier) ?? order.count, order.firstIndex(of: $1.tier) ?? order.count)
                return ranks.0 == ranks.1 ? $0.reason < $1.reason : ranks.0 < ranks.1
            }
    }
}

/// What the Brain used on one kind of work, over the days asked about.
struct SpendByWork: Equatable {
    let label: String
    var runs = 0
    var promptTokens = 0
    var completionTokens = 0

    var tokens: Int {
        promptTokens + completionTokens
    }
}

extension [BrainReport.SpendRow] {
    /// The heaviest work first.
    var byWork: [SpendByWork] {
        Dictionary(grouping: self, by: \.mechanism)
            .map { mechanism, rows in
                SpendByWork(
                    label: rows.lazy.compactMap { $0.mechanismLabel?.filled }.first ?? DebugFormat.humanized(mechanism),
                    runs: rows.reduce(0) { $0 + $1.runs },
                    promptTokens: rows.reduce(0) { $0 + $1.promptTokens },
                    completionTokens: rows.reduce(0) { $0 + $1.completionTokens }
                )
            }
            .sorted { $0.tokens == $1.tokens ? $0.label < $1.label : $0.tokens > $1.tokens }
    }

    /// Tokens used on each day that has any, oldest first.
    var byDay: [(day: String, tokens: Int)] {
        Dictionary(grouping: self, by: \.day)
            .map { day, rows in (day, rows.reduce(0) { $0 + $1.promptTokens + $1.completionTokens }) }
            .sorted { $0.0 < $1.0 }
    }
}
