// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

struct DesktopAuditTranscripts: View {
    let traces: [PrivacyAgentTrace]
    let omitted: Int

    var body: some View {
        if !traces.isEmpty || omitted > 0 {
            VStack(alignment: .leading, spacing: 8) {
                Text(traces.count == 1 ? "Agent transcript" : "Agent transcripts").fontWeight(.semibold)
                Text("Local generation activity. Only the final draft, when one exists, enters the privacy check.")
                    .foregroundStyle(DesktopTheme.secondary)
                if omitted > 0 { Text(agentTraceOmittedAttemptsNote(omitted)) }
                ForEach(Array(traces.enumerated()), id: \.offset) { index, trace in
                    DesktopAuditAttempt(trace: trace, open: index == 0)
                        .id(trace.sessionId)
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

    static func parts(_ trace: PrivacyAgentTrace) -> [DesktopAuditPart] {
        var calls = Dictionary(uniqueKeysWithValues: agentTraceToolCalls(trace).map { ($0.toolCallId, $0) })
        var output: [DesktopAuditPart] = []
        for message in trace.messages where message.role == "user" || message.role == "assistant" {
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
    let trace: PrivacyAgentTrace
    @State private var open: Bool

    init(trace: PrivacyAgentTrace, open: Bool) {
        self.trace = trace
        _open = State(initialValue: open)
    }

    var body: some View {
        DisclosureGroup(agentTraceAttemptTitle(trace), isExpanded: $open) {
            if open {
                let parts = DesktopAuditPart.parts(trace)
                VStack(alignment: .leading, spacing: 10) {
                    if parts.isEmpty { Text("No transcript messages are available.") }
                    ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                        switch part {
                        case .words(let role, let text):
                            VStack(alignment: .leading, spacing: 4) {
                                Text(role).fontWeight(.semibold).foregroundStyle(DesktopTheme.secondary)
                                Text(verbatim: text).textSelection(.enabled)
                            }
                        case .tool(let call):
                            DesktopAuditTool(call: call)
                        }
                    }
                    if let note = agentTraceTruncatedNote(trace) {
                        Text(note)
                    } else if trace.messages.contains(where: { $0.type == "trace_truncated" }) {
                        Text("The stored transcript is incomplete.")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 8)
            }
        }
        .accessibilityIdentifier("audit-attempt-\(trace.attempt)")
    }
}

private struct DesktopAuditTool: View {
    let call: AgentTraceToolCall
    @State private var open = false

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
            Label(call.tool, systemImage: "wrench.and.screwdriver")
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
