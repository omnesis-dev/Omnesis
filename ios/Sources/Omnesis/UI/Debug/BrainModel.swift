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
    /// Whether `validity` says the information a page stands on changed since it was written.
    static func needsReview(_ validity: String) -> Bool {
        validity.filled != nil && validity != "current"
    }

    /// Page text without the tags that tie a passage to its claim; the claims are listed on their own.
    static func withoutClaimTags(_ markdown: String) -> String {
        markdown.replacingOccurrences(of: "</?claim\\b[^>]*>", with: "", options: .regularExpression)
    }
}

extension [Knowledge.Work] {
    /// The work that has not been done yet, most pressing first.
    var waiting: [Knowledge.Work] {
        let order = ["immediate", "soon", "routine"]
        func rank(_ work: Knowledge.Work) -> [String] {
            ["\(order.firstIndex(of: work.tier) ?? order.count)", work.reason, work.readiness ?? ""]
        }
        return filter { $0.status == "pending" && $0.count >= 1 }.sorted { rank($0).lexicographicallyPrecedes(rank($1)) }
    }
}

/// When a task is due: how firmly (`kind`), the day if there is one, and what the agent noted about it.
struct BrainDeadline: Equatable {
    var kind = ""
    var day: Date?
    var note: String?

    init(kind: String = "", day: Date? = nil, note: String? = nil) {
        self.kind = kind
        self.day = day
        self.note = note
    }

    /// Reads the deadline of a task, which is a date or an object around one. Nil when it has none.
    init?(_ value: JSONValue?) {
        let written: String?
        switch value {
        case .string(let text)?: written = text
        case .object(let fields)?: written = (fields["date"] ?? fields["at"] ?? fields["end"])?.text
        default: return nil
        }
        kind = (value?["type"] ?? value?["kind"])?.text ?? ""
        // The day a time falls on is how it starts, whether or not a time follows.
        day = written.flatMap { DebugFormat.plainDate(String($0.prefix(10)), parts: 3) }
        note = value?["note"]?.text?.filled
    }
}

extension Knowledge.Item {
    /// Where a task or an observation of the library stands. Pages have no state.
    var state: String? {
        canonicalFields?["state"]?.text
    }

    var importance: Double? {
        number("importance")
    }

    var deadline: BrainDeadline? {
        BrainDeadline(canonicalFields?["deadline"])
    }

    func number(_ name: String) -> Double? {
        switch canonicalFields?[name] {
        case .int(let value)?: Double(value)
        case .double(let value)?: value
        default: nil
        }
    }

    func instant(_ name: String) -> WireInstant? {
        number(name).map { WireInstant(Date(timeIntervalSince1970: $0 / 1000)) }
    }
}

/// How the tasks of the library are ordered.
enum TaskSort {
    case updated, deadline, importance
}

extension BrainReport.Bootstrap {
    /// Days until `remaining` documents are read at the pace the owner allows. Nil when nothing is
    /// being read or about to be, and the pace would promise what will not happen.
    func daysToRead(_ remaining: Int) -> Int? {
        guard ["running", "unstarted"].contains(state), let perDay = settings?.maxRunsPerDay, perDay > 0 else { return nil }
        let allowed = settings?.maxRuns.map { max($0 - totalEnqueued, 0) } ?? remaining
        let left = min(remaining, allowed)
        return left > 0 ? (left + perDay - 1) / perDay : nil
    }
}

extension BrainReport.Backlog {
    /// Whether counting again now would give another count than this one.
    func canRecount(now: Date) -> Bool {
        staleAfter?.date.map { $0 <= now } ?? true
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

extension [Knowledge.Item] {
    func ordered(by sort: TaskSort) -> [Knowledge.Item] {
        switch sort {
        case .updated: sorted { ($0.updatedAt?.date ?? .distantPast) > ($1.updatedAt?.date ?? .distantPast) }
        case .deadline: sorted { ($0.deadline?.day ?? .distantFuture) < ($1.deadline?.day ?? .distantFuture) }
        case .importance: sorted { ($0.importance ?? 0) > ($1.importance ?? 0) }
        }
    }

    /// The pages whose title or text contains `text`, and only those waiting for a review when `onlyReview`.
    func matching(_ text: String, onlyReview: Bool) -> [Knowledge.Item] {
        let wanted = text.filled
        return filter { item in
            (!onlyReview || KnowledgeText.needsReview(item.validity))
                && (wanted.map { item.title.localizedStandardContains($0) || item.plainText.localizedStandardContains($0) } ?? true)
        }
    }
}

extension [BrainReport.Signal] {
    /// The signals about `text`, and only those that point one way when `interested` is set.
    func matching(_ text: String, interested: Bool?) -> [BrainReport.Signal] {
        let wanted = text.filled
        return filter { signal in
            (interested == nil || (signal.polarity > 0) == interested)
                && (wanted.map {
                    signal.text.localizedStandardContains($0) || (signal.note ?? "").localizedStandardContains($0)
                } ?? true)
        }
    }
}

/// A day written `2026-12-23`, as the gateway names a brief.
enum BriefDay {
    private static let calendar = Calendar(identifier: .gregorian)

    static func text(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// The day `days` later, or nil when `day` is not one.
    static func moved(_ day: String, by days: Int) -> String? {
        DebugFormat.plainDate(day, parts: 3).flatMap { calendar.date(byAdding: .day, value: days, to: $0) }.map(text)
    }
}
