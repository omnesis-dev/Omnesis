// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Claude Code runs on the library's computer under the sign-in its owner made there. This page gives the command
/// that signs in, checks whether it is done, and then has it answer.
struct DesktopClaudeCodePage: View {
    let model: DesktopAISettingsModel
    /// The person checked, and the library still can't use it.
    @State private var checked = false
    @State private var confirmingSwitch = false
    @StateObject private var actions = DesktopActionRunner()

    private static let guide = URL(string: "https://claude.com/claude-code")!

    private var status: ClaudeCodeBackendStatus? {
        model.overview?.inference.claudeCode
    }

    var body: some View {
        DesktopSettingsSubpage(
            title: "Claude Code",
            subtitle: "Use the Claude plan you already have, through Claude Code on your library’s computer. "
                + "Claude receives what Omnesis needs to answer each question.",
            icon: AnyView(DesktopProviderMark(brandId: "claude-code", symbol: "asterisk", size: 44, context: model.context))
        ) {
            if status?.loggedIn == true { signedIn } else { signIn }
            ForEach(["check", "use"], id: \.self) { action in
                if case .failed(let message) = actions.phase(action) { DesktopInlineNotice(tone: .error, text: message) }
            }
        }
        .confirmationDialog("Switch to Claude Code for answers?", isPresented: $confirmingSwitch) {
            Button("Use Claude Code") { useForAnswers() }.accessibilityIdentifier("claude-code-confirm-switch")
        } message: {
            Text(
                "Claude Code will replace your current model and receive what it needs to answer your questions. Other AI services you chose may also receive information."
            )
        }
    }

    // MARK: Signing in

    @ViewBuilder
    private var signIn: some View {
        if checked, !actions.isWorking("check") {
            DesktopStatusCard(
                kind: .attention, title: "Claude Code isn’t signed in there yet",
                message: status?.installed == true
                    ? "Run the command below on your library’s computer, then check again."
                    : "Install Claude Code on your library’s computer and sign in, then check again."
            )
            .accessibilityIdentifier("claude-code-not-yet")
        }
        if status?.installed != true {
            Link("Install Claude Code on your library’s computer", destination: Self.guide).desktopTextLink()
                .accessibilityIdentifier("claude-code-install")
        }
        if status?.state == .outdated {
            command("claude update", title: "Update Claude Code: run this on your library’s computer", identifier: "claude-code-update")
        } else {
            command("claude auth login", title: "Sign in: run this on your library’s computer", identifier: "claude-code-sign-in")
        }
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            Button(actions.isWorking("check") ? "Checking…" : "Check Again") { check() }
                .buttonStyle(DesktopButtonStyle(primary: true)).disabled(actions.isWorking("check"))
                .accessibilityIdentifier("claude-code-check")
            if actions.isWorking("check") { DesktopActivityIndicator().controlSize(.small) }
        }
    }

    private func command(_ text: String, title: String, identifier: String) -> some View {
        DesktopSection(title: title) {
            HStack(spacing: DesktopDesignTokens.Space.regular) {
                Text(text).font(.system(size: 17, weight: .semibold, design: .monospaced)).textSelection(.enabled)
                    .accessibilityIdentifier(identifier)
                Spacer()
                DesktopCopyButton(title: "Copy Command", value: text)
            }
            .padding(DesktopDesignTokens.Space.regular)
            .omnesisCard()
        }
    }

    private func check() {
        checked = false
        actions.run("check") {
            try await DesktopSettingsError.explained("Omnesis couldn’t check Claude Code. Try again.") {
                try await model.checkClaudeCode()
            }
            checked = true
        }
    }

    // MARK: Signed in

    private var signedIn: some View {
        let answering = model.claudeCodeAnswerModel
        let choice = model.claudeCodeChoice
        return DesktopStatusCard(
            kind: status?.state == .unavailable ? .attention : .ready,
            title: status?
                .state == .unavailable ? "Claude Code is signed in, but it isn’t responding" : "Signed in on your library’s computer",
            message: answering.map { "Answering with \($0)." } ?? idle(choice)
        ) {
            if answering == nil, choice != nil {
                Button(actions.isWorking("use") ? "Setting up…" : "Use for answers") {
                    if model.overview?.assignmentDisplays["agent"]?.configured == true { confirmingSwitch = true } else { useForAnswers() }
                }
                .buttonStyle(DesktopButtonStyle(primary: true)).disabled(actions.isWorking("use"))
                .accessibilityIdentifier("claude-code-use-for-answers")
            }
        }
        .accessibilityIdentifier("claude-code-connected")
    }

    private func idle(_ choice: DesktopModelChoice?) -> String {
        guard choice != nil else { return status?.reason ?? "No Claude Code model is available for answers right now." }
        if let display = model.overview?.assignmentDisplays["agent"], display.configured {
            return "Your chosen answer model is still \(DesktopAIProviderCatalog.plainModelName(display.modelName))."
        }
        return "Claude Code is ready to use."
    }

    private func useForAnswers() {
        guard let choice = model.claudeCodeChoice else { return }
        actions.run("use") {
            try await DesktopSettingsError.explained("Omnesis couldn’t start using Claude Code. Try again.") {
                try await model.apply(choice, for: "agent")
            }
        }
    }
}

extension DesktopAISettingsModel {
    /// Has the library look at Claude Code on its computer again.
    func checkClaudeCode() async throws {
        guard let context else { throw CancellationError() }
        try await context.perform { try await $0.admin.refreshClaudeCodeModels() }
        await reloadAfterWrite()
    }

    /// The model Claude Code would answer with: the first it lists.
    var claudeCodeChoice: DesktopModelChoice? {
        overview.flatMap { DesktopModelSelection.claudeCodeChoices(for: "agent", overview: $0).first }
    }

    /// The model Claude Code answers with now, by its name.
    var claudeCodeAnswerModel: String? {
        guard let display = overview?.assignmentDisplays["agent"], display.configured,
              overview?.inference.assignments["agent"]?.kind == "claude-code" else { return nil }
        return DesktopAIProviderCatalog.plainModelName(display.modelName)
    }
}

extension DesktopModelSelection {
    /// The models of Claude Code on the library's computer that can do `role`'s work.
    static func claudeCodeChoices(for role: String, overview: ModelsOverview) -> [DesktopModelChoice] {
        (overview.inference.claudeCode?.models(for: role) ?? []).map { model in
            DesktopModelChoice(
                id: "claude-code/" + model.id,
                title: "Claude Code · \(model.name ?? model.id)",
                onHost: false,
                apply: .assign("claude-code/" + model.id),
                provider: "Claude Code",
                model: model.name ?? model.id,
                brandId: "claude-code"
            )
        }
    }
}
