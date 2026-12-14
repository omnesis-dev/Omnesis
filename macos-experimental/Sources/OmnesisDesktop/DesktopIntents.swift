// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppIntents
import Foundation
import Observation
import SwiftUI

/// Hands a request to start a conversation from wherever it was made (the menu, the toolbar, Spotlight or Siri) to
/// the Ask page. A request waits here until an Ask page bound to a usable library takes it, so a question asked
/// while Omnesis is still starting, or before setup is finished, is kept rather than dropped.
///
/// A question asked from Spotlight or Siri is sent on arrival only while the person can still expect its answer:
/// held longer than `heldQuestionLifetime`, for example while setup is finished much later, it is filled in for
/// the person to send rather than sent on its own.
@MainActor @Observable
final class DesktopActionRouter {
    static let shared = DesktopActionRouter()
    static let heldQuestionLifetime: Duration = .seconds(120)

    struct Request: Equatable {
        let id: UUID
        let question: String?
        /// The question was already asked elsewhere, so Ask sends it as soon as it can instead of only filling it in.
        var sends = false
        var askedAt = ContinuousClock.now
    }

    var pending: Request?
    /// Brings the main window forward. The app scene provides it; it stays unset in tests.
    @ObservationIgnored var presentMain: (@MainActor () -> Void)?
    private let now: @MainActor () -> ContinuousClock.Instant

    init(now: @escaping @MainActor () -> ContinuousClock.Instant = { ContinuousClock.now }) {
        self.now = now
    }

    /// Starts a new conversation, with `question` filled in but not sent.
    func enqueue(question: String?) {
        pending = Request(id: UUID(), question: question)
    }

    /// A question asked from Spotlight, Siri or Shortcuts: a new conversation that sends it.
    func ask(_ question: String) {
        pending = Request(id: UUID(), question: question, sends: true, askedAt: now())
        presentMain?()
    }

    /// Whether Ask sends `request` as it takes it, rather than only filling the question in.
    func sendsOnArrival(_ request: Request) -> Bool {
        request.sends && request.askedAt.duration(to: now()) < Self.heldQuestionLifetime
    }

    /// True while a question asked elsewhere waits for Omnesis to be ready and will still be sent.
    var holdsQuestion: Bool {
        pending.map { sendsOnArrival($0) } ?? false
    }

    @discardableResult func consume(_ request: Request) -> Bool {
        guard pending?.id == request.id else { return false }
        pending = nil
        return true
    }
}

/// Asks Omnesis a question from Spotlight, Siri or Shortcuts. The app opens on a new conversation and sends the
/// question there, where the answer can stream, cite its sources and stay on screen rather than be read aloud.
struct AskOmnesisDesktopIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask Omnesis"
    static let description = IntentDescription("Ask Omnesis a question. Omnesis opens and answers it in a new conversation.")
    static let openAppWhenRun = true
    @Parameter(title: "Question", requestValueDialog: "What do you want to ask?") var question: String
    static var parameterSummary: some ParameterSummary {
        Summary("Ask Omnesis \(\.$question)")
    }

    @MainActor func perform() async throws -> some IntentResult {
        let trimmed = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw $question.needsValueError("What do you want to ask?") }
        DesktopActionRouter.shared.ask(trimmed)
        return .result()
    }
}

/// The one system shortcut: "Ask Omnesis" in Spotlight, and to Siri, which then asks what you want to know.
struct OmnesisDesktopShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AskOmnesisDesktopIntent(),
            phrases: [
                "Ask \(.applicationName)",
                "Ask \(.applicationName) a question",
                "Question for \(.applicationName)",
            ],
            shortTitle: "Ask Omnesis",
            systemImageName: "questionmark.bubble"
        )
    }
}

/// One sentence, shown while Omnesis is not ready yet, saying a question asked from Spotlight or Siri is kept.
struct DesktopHeldQuestionNotice: View {
    var body: some View {
        if DesktopActionRouter.shared.holdsQuestion {
            Label("If setup finishes within two minutes, Omnesis will ask your question. After that, you choose when to send it.", systemImage: "clock")
                .font(DesktopDesignTokens.Typography.secondary)
                .foregroundStyle(DesktopTheme.secondary)
                .padding(.vertical, DesktopDesignTokens.Space.medium)
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("held-question-notice")
        }
    }
}
