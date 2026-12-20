// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// MARK: - Agent transcripts

/// The local-generation attempts behind an exchange: one collapsible section
/// per stored attempt, each rendering its tool calls through the same shared
/// card the Direct transcript uses, then the attempt still running, when the
/// gateway is serving it live. Mirrors the portal's `PrivacyAgentTranscripts`:
/// text/thinking parts are shown elsewhere (the draft card above), and
/// citation calls with results render nothing. Old gateways omit traces and
/// serve nothing live, and then this renders nothing at all.
///
/// The first stored attempt is open, unless an attempt is running: that one
/// is what the reader came to watch, so it is the open one.
@available(iOS 17.0, *)
struct PrivacyAgentTranscriptsView: View {
    let traces: [PrivacyAgentTrace]
    let omittedAttempts: Int
    var live: PrivacyLiveAnswerTranscript?

    private var shownLive: PrivacyLiveAnswerTranscript? {
        privacyLiveAnswerIsShown(live) ? live : nil
    }

    var body: some View {
        if !traces.isEmpty || omittedAttempts > 0 || shownLive != nil {
            VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                Text(traces.count + (shownLive == nil ? 0 : 1) == 1 ? "Agent transcript" : "Agent transcripts")
                    .scaledFont(size: 13, weight: .semibold)
                    .foregroundStyle(Theme.textPrimary)
                Text("Local generation activity. Only the final draft, when one exists, enters the privacy check.")
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                if omittedAttempts > 0 {
                    Text(agentTraceOmittedAttemptsNote(omittedAttempts))
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.textMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                ForEach(Array(traces.enumerated()), id: \.offset) { index, trace in
                    PrivacyAgentTranscriptView(trace: trace, open: index == 0 && shownLive == nil)
                }
                if let shownLive {
                    PrivacyLiveAgentTranscriptView(
                        live: shownLive,
                        attempt: privacyLiveAnswerAttemptNumber(after: traces, omittedAttempts: omittedAttempts)
                    )
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            // The transcripts follow the draft card in the same moment, as their own block.
            .padding(.top, Theme.Spacing.lg)
        }
    }
}

@available(iOS 17.0, *)
private struct PrivacyAgentTranscriptView: View {
    let trace: PrivacyAgentTrace
    let open: Bool
    @State private var isOpen: Bool

    init(trace: PrivacyAgentTrace, open: Bool) {
        self.trace = trace
        self.open = open
        self._isOpen = State(initialValue: open)
    }

    var body: some View {
        let calls = agentTraceToolCalls(trace)
        DisclosureGroup(isExpanded: $isOpen) {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                if calls.isEmpty {
                    Text("No tool calls were recorded.")
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.textMuted)
                } else {
                    PrivacyAgentToolCallCards(calls: calls)
                }
                if let note = agentTraceTruncatedNote(trace) {
                    PrivacyAgentTranscriptNote(text: note)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, Theme.Spacing.xs)
        } label: {
            Text(agentTraceAttemptTitle(trace))
                .scaledFont(size: 13, weight: .medium)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(2)
        }
    }
}

/// The attempt still running, growing as the gateway reports each step. Open
/// from the start, and titled like a stored attempt with the working dots
/// where a stored one names its stop reason.
@available(iOS 17.0, *)
private struct PrivacyLiveAgentTranscriptView: View {
    let live: PrivacyLiveAnswerTranscript
    let attempt: Int
    @State private var isOpen = true

    var body: some View {
        let calls = agentTraceToolCalls(messages: live.messages)
        DisclosureGroup(isExpanded: $isOpen) {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                if calls.isEmpty {
                    Text(String(localized: "Waiting for the first step…"))
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.textMuted)
                } else {
                    PrivacyAgentToolCallCards(calls: calls)
                }
                if let note = privacyLiveAnswerOmittedNote(live) {
                    PrivacyAgentTranscriptNote(text: note)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, Theme.Spacing.xs)
        } label: {
            HStack(spacing: Theme.Spacing.xs) {
                Text(privacyLiveAnswerAttemptTitle(live, attempt: attempt))
                    .scaledFont(size: 13, weight: .medium)
                    .foregroundStyle(Theme.textSecondary)
                    .lineLimit(2)
                AgentWorkingDots().accessibilityHidden(true)
            }
            .accessibilityElement(children: .combine)
            .accessibilityValue("In progress")
        }
    }
}

/// One card per tool call. A batch call projects one card per child, as in
/// the Direct transcript and the portal.
@available(iOS 17.0, *)
private struct PrivacyAgentToolCallCards: View {
    let calls: [AgentTraceToolCall]

    var body: some View {
        ForEach(Array(calls.enumerated()), id: \.offset) { _, call in
            ForEach(Array(directTranscriptCards(tool: call.tool, record: call.record).enumerated()), id: \.offset) { _, card in
                DirectToolCardView(
                    tool: card.tool,
                    content: card.content,
                    rawPayload: call.rawPart
                )
            }
        }
    }
}

@available(iOS 17.0, *)
private struct PrivacyAgentTranscriptNote: View {
    let text: String

    var body: some View {
        Text(text)
            .scaledFont(size: 12)
            .foregroundStyle(Theme.textMuted)
            .fixedSize(horizontal: false, vertical: true)
    }
}

#endif
