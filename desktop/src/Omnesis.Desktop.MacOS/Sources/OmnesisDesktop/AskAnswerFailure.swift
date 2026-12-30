// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import OSLog
import SwiftUI

extension AgentAnswerFailure {
    /// The question the newest answer replied to, when that answer is `answerId`; asking again repeats it.
    static func question(before answerId: String, in turns: [AgentTurn]) -> String? {
        guard case .assistant(let last)? = turns.last, last.id == answerId else { return nil }
        for turn in turns.reversed() {
            if case .user(_, let text) = turn { return text.isEmpty ? nil : text }
        }
        return nil
    }
}

/// A failed answer: what happened, what puts it right, and the same question again.
struct AskAnswerFailure: View {
    @Environment(DesktopStore.self) private var store
    @Environment(AgentCoordinator.self) private var engine
    @Environment(DesktopChat.self) private var chat: DesktopChat?
    let failure: AgentAnswerFailure
    let answerId: String
    @State private var showsDetails = false
    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "ask")

    var body: some View {
        let question = failure.remedy == .model ? nil : AgentAnswerFailure.question(before: answerId, in: engine.turns)
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack(alignment: .center, spacing: DesktopDesignTokens.Space.medium) {
                Image(systemName: "exclamationmark.circle.fill").foregroundStyle(DesktopTheme.danger).accessibilityHidden(true)
                Text(failure.message)
                    .font(DesktopDesignTokens.Typography.secondary).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("chat-failure-message")
                Spacer(minLength: 0)
                if let remedy = failure.remedy {
                    Button(remedy == .model ? "Choose a Model" : "Open AI Settings") { store.openSettings("ai") }
                        .buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("chat-failure-remedy")
                }
                if let question, let chat {
                    Button("Ask Again") { chat.requestAskAgain(question, in: store.apiContext) }
                        .buttonStyle(DesktopButtonStyle())
                        .disabled(!chat.canAskAgain)
                        .accessibilityIdentifier("chat-ask-again")
                }
            }
            if !failure.details.isEmpty {
                DisclosureGroup("Details", isExpanded: $showsDetails) {
                    Text(failure.details).font(DesktopDesignTokens.Typography.metadata.monospaced())
                        .foregroundStyle(DesktopTheme.secondary).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(DesktopDesignTokens.Typography.metadata)
                .accessibilityIdentifier("chat-failure-details")
            }
        }
        .padding(DesktopDesignTokens.Space.medium)
        .background(DesktopTheme.dangerSurface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .accessibilityElement(children: .contain)
        .onAppear {
            Self.log.error("Answer failed: \(failure.code.isEmpty ? "no code" : failure.code, privacy: .public): \(failure.details, privacy: .private)")
        }
    }
}
