// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

struct DesktopAuditTranscripts: View {
    let traces: [PrivacyAgentTrace]
    let omitted: Int
    var live: PrivacyLiveAnswerTranscript?

    var body: some View {
        if !traces.isEmpty || omitted > 0 || live != nil {
            VStack(alignment: .leading, spacing: 8) {
                Text(traces.count + (live == nil ? 0 : 1) == 1 ? "Agent transcript" : "Agent transcripts").fontWeight(.semibold)
                Text("Local generation activity. Only the final draft, when one exists, enters the privacy check.")
                    .foregroundStyle(DesktopTheme.secondary)
                if omitted > 0 { Text(agentTraceOmittedAttemptsNote(omitted)) }
                ForEach(Array(traces.enumerated()), id: \.offset) { index, trace in
                    DesktopAuditAttempt(trace: trace, open: index == 0 && live == nil)
                        .id(trace.sessionId)
                }
                if let live {
                    DesktopAuditAttempt(live: live, number: privacyLiveAnswerAttemptNumber(after: traces, omittedAttempts: omitted))
                        .id("live-\(live.startedAt)")
                }
            }
            .font(DesktopDesignTokens.Typography.secondary).padding(12)
            .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: 8))
        }
    }
}

/// Only recorded user and assistant messages belong in this transcript. Keep tools in their
/// original positions while the shared projection pairs results and suppresses citation tools.
enum DesktopAuditPart {
    case words(String, String)
    case tool(AgentTraceToolCall)

    static func parts(_ messages: [PrivacyAgentTraceMessage]) -> [DesktopAuditPart] {
        var calls = Dictionary(uniqueKeysWithValues: agentTraceToolCalls(messages: messages).map { ($0.toolCallId, $0) })
        var output: [DesktopAuditPart] = []
        for message in messages where message.role == "user" || message.role == "assistant" {
            for part in message.parts {
                guard case .object(let fields) = part, case .string(let kind) = fields["kind"] else { continue }
                switch kind {
                case "text", "thinking":
                    guard case .string(let text) = fields["text"], !text.isEmpty else { continue }
                    let author = message.role == "user" ? "Request" : "Omnesis"
                    output.append(.words(kind == "thinking" ? "Thinking" : author, text))
                case "tool_use":
                    if case .string(let id) = fields["toolCallId"], let call = calls.removeValue(forKey: id) {
                        output.append(.tool(call))
                    }
                default:
                    continue
                }
            }
        }
        return output
    }
}

private struct DesktopAuditAttempt: View {
    private let number: Int
    private let title: String
    private let messages: [PrivacyAgentTraceMessage]
    private let note: String?
    private let running: Bool
    @State private var open: Bool

    init(trace: PrivacyAgentTrace, open: Bool) {
        number = trace.attempt
        title = agentTraceAttemptTitle(trace)
        messages = trace.messages
        note = agentTraceTruncatedNote(trace)
            ?? (trace.messages.contains { $0.type == "trace_truncated" } ? "The stored transcript is incomplete." : nil)
        running = false
        _open = State(initialValue: open)
    }

    init(live: PrivacyLiveAnswerTranscript, number: Int) {
        self.number = number
        title = privacyLiveAnswerAttemptTitle(live, attempt: number)
        messages = live.messages
        note = privacyLiveAnswerOmittedNote(live)
        running = true
        _open = State(initialValue: true)
    }

    var body: some View {
        DisclosureGroup(isExpanded: $open) {
            if open {
                let parts = DesktopAuditPart.parts(messages)
                VStack(alignment: .leading, spacing: 10) {
                    if parts.isEmpty {
                        Text(running ? "Waiting for the first step." : "No transcript messages are available.")
                    }
                    ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                        switch part {
                        case .words(let role, let text):
                            VStack(alignment: .leading, spacing: 4) {
                                Text(role).fontWeight(.semibold).foregroundStyle(DesktopTheme.secondary)
                                Text(verbatim: text).textSelection(.enabled)
                            }
                        case .tool(let call):
                            DesktopAuditTool(call: call, attemptRuns: running)
                        }
                    }
                    if let note { Text(note) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 8)
            }
        } label: {
            HStack(spacing: 8) {
                Text(title)
                if running { DesktopStatusBadge(kind: .working, label: "Running") }
            }
        }
        .accessibilityIdentifier("audit-attempt-\(number)")
    }
}

private struct DesktopAuditTool: View {
    let call: AgentTraceToolCall
    let attemptRuns: Bool
    @State private var open = false

    /// A call of the running attempt is at work until its result is there.
    private var works: Bool {
        guard attemptRuns, case .object(let record) = call.record else { return false }
        return record["result"] == nil
    }

    var body: some View {
        DisclosureGroup(isExpanded: $open) {
            if open, case .object(let record) = call.record {
                VStack(alignment: .leading, spacing: 6) {
                    if let args = record["args"] { field("Arguments", args) }
                    if let result = record["result"] { field("Result", result) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        } label: {
            HStack(spacing: 8) {
                Label(AskActivityContent.title(call.tool), systemImage: AgentToolCards.symbol(for: call.tool))
                if works { DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Running") }
            }
        }
    }

    private func field(_ title: String, _ value: JSONValue) -> some View {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let encoded = try? encoder.encode(value)
        return VStack(alignment: .leading, spacing: 4) {
            Text(title).fontWeight(.medium)
            Text(verbatim: encoded.map { String(decoding: $0, as: UTF8.self) } ?? "Unavailable")
                .font(DesktopDesignTokens.Typography.metadata.monospaced()).textSelection(.enabled)
        }
    }
}

/// The running attempt that is followed, and what makes a new one.
struct DesktopAuditFollow: Equatable {
    let taskId: String
    let stored: Int
}

/// The attempt that is running, with how many attempts the record had stored when it began.
struct DesktopAuditLiveAttempt {
    let transcript: PrivacyLiveAnswerTranscript
    let stored: Int

    static func stored(in exchange: PrivacyExchangePresentation) -> Int {
        exchange.agentTraces.count + exchange.agentTraceOmittedAttempts
    }

    /// The transcript until the record stores the attempt itself, or is no longer running.
    func shown(in exchange: PrivacyExchangePresentation) -> PrivacyLiveAnswerTranscript? {
        exchange.status == .running && Self.stored(in: exchange) == stored ? transcript : nil
    }
}
