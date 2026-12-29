// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import OSLog
import SwiftUI

/// Why an answer failed, in the person's words, with the technical reason kept apart. The Linux and
/// Windows apps say the same sentences.
struct DesktopAnswerFailure: Equatable {
    /// What puts it right in the AI settings: another model, or the service's own key or account.
    enum Remedy: Equatable { case model, service }

    let code: String
    let message: String
    let remedy: Remedy?
    let details: String

    private static let modelCodes: Set<String> = [
        "remote_inference_disabled", "model_not_allowed", "model_unavailable", "no_model", "model_not_configured",
        "agent_unconfigured",
    ]
    /// Says more than the status it came with.
    private static let limitedCodes: Set<String> = ["anthropic_usage_limited", "codex_usage_limited", "claude_code_usage_limited"]
    private static let signedOutCodes: Set<String> = ["codex_not_authenticated", "claude_code_not_authenticated"]

    init(_ failure: AgentTurnFailure) {
        self.init(code: failure.code, message: failure.message, provider: failure.provider)
    }

    init(code: String?, message said: String, provider: AgentProviderFailureDetail?) {
        let code = code ?? ""
        self.code = code
        let status = Self.status(code: code, message: said, provider: provider)
        let limited = Self.limitedCodes.contains(code)
        let refusal = limited ? nil : Self.refusal(status)
        let unusable = Self.modelCodes.contains(code)
        remedy = unusable || (status == 404 && !limited) ? .model : refusal != nil ? .service : nil
        message = unusable ? "Your AI model can’t answer this conversation."
            : limited ? "Your AI service has reached its usage limit. Try again later, or choose another model."
            : refusal ?? (status == 429 ? "Your AI service is receiving too many requests. Wait a moment, then ask again." : nil)
            ?? Self.sentence(code)
        let reasons: [String?] = [
            said, code, provider?.status.map { "HTTP \($0)" }, provider?.code ?? provider?.type,
            provider?.param.map { "param=\($0)" }, provider?.requestId.map { "request \($0)" },
        ]
        var kept: [String] = []
        for case let reason? in reasons where !reason.isEmpty && !kept.contains(reason) {
            kept.append(reason)
        }
        details = kept.joined(separator: " · ")
    }

    /// The status a failure stands for. A used-up account is also reported as too many requests.
    private static func status(code: String, message: String, provider: AgentProviderFailureDetail?) -> Int? {
        if [provider?.code, provider?.type].contains("insufficient_quota") { return 402 }
        if signedOutCodes.contains(code) { return 401 }
        // An answer read back from the library's history carries the status only in its message.
        return provider?.status ?? status(in: message)
    }

    private static func status(in message: String) -> Int? {
        guard let found = message.range(of: #"\(HTTP \d{3}\)"#, options: .regularExpression) else { return nil }
        return Int(message[found].filter(\.isNumber))
    }

    /// What the service's own refusal means: what the person settles with the service or in Settings.
    private static func refusal(_ status: Int?) -> String? {
        switch status {
        case 401, 403: "Your AI service didn’t accept its key or sign-in. Update it in Settings, then ask again."
        case 402: "Your AI service says your account is out of credit. Add credit there, or choose another model."
        case 404: "Your AI service no longer offers this model. Choose another model, then ask again."
        default: nil
        }
    }

    private static func sentence(_ code: String) -> String {
        switch code {
        case "context_window_exceeded": "This conversation is too long for your AI model. Start a new conversation to continue."
        case "session_busy": "This conversation is still working on another question. Try again in a moment."
        case "output_truncated": "The answer was cut off before it finished. Try asking again."
        case "http_api_error", "anthropic_api_error", "http_protocol_mismatch", "provider_error", "agent_unavailable",
             "http_empty_response":
            "Your AI model’s service didn’t answer. Try again, or choose another model."
        case "http_request_error":
            "Omnesis couldn’t reach your AI model. Check your internet connection, or the computer it runs on, then ask again."
        case "http_request_timeout": "Your AI model took too long to answer. Try again, or choose another model."
        case "http_stream_error", "anthropic_stream_error": "The connection to your AI model was cut off. Try asking again."
        default: "Omnesis couldn’t finish this answer. Try asking again."
        }
    }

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
    let failure: DesktopAnswerFailure
    let answerId: String
    @State private var showsDetails = false
    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "ask")

    var body: some View {
        let question = failure.remedy == .model ? nil : DesktopAnswerFailure.question(before: answerId, in: engine.turns)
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
