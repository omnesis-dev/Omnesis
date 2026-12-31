// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// What one kind of work uses now, whether it answers, and a short test of it.
struct DesktopModelCurrentCard: View {
    let role: String
    let model: DesktopAISettingsModel
    /// Whether a change is being made, which a test would get in the way of.
    var busy = false
    @StateObject private var actions = DesktopActionRunner()
    /// The model that answered the last test.
    @State private var answered: String?

    private var capability: CapabilityMeta? {
        model.overview?.capabilities.first { $0.role == role }
    }

    private var assignment: ResolvedAssignment? {
        model.overview?.inference.assignments[role]
    }

    /// Where the model in use runs, for work whose services can be anywhere.
    private var location: String? {
        guard model.roleProviders[role] != nil, let backend = assignment?.backendKey,
              let url = model.overview?.inference.backends[backend]?.url else { return nil }
        return DesktopModelSelection.isOnHost(url) ? "On your library’s computer" : URL(string: url)?.host
    }

    /// Why the model can't be used and what to do, which a reason the app knows says itself.
    static func problem(_ reason: String, of assignment: ResolvedAssignment?) -> String {
        assignment?.saysWhatToDo == true ? reason : reason + (reason.hasSuffix(".") ? "" : ".") + " Choose another model below."
    }

    var body: some View {
        let choice = model.overview.flatMap { capability?.modelChoiceLabel(in: $0) }
        if let overview = model.overview, let reason = capability?.brokenModelReason(in: overview) {
            DesktopStatusCard(kind: .attention, title: choice ?? "Model unavailable", message: Self.problem(reason, of: assignment))
                .accessibilityIdentifier("model-current-" + role)
        } else if let display = model.overview?.assignmentDisplays[role], display.configured {
            using(display, choice: choice)
        } else {
            nothing
        }
    }

    private func using(_ display: ModelDisplay, choice: String?) -> some View {
        let name = DesktopAIProviderCatalog.plainModelName(display.modelName)
        let native = assignment?.nativeRuntime != nil
        let provider = native ? "Built into macOS" : DesktopAIProviderCatalog.plainProviderName(display.providerLabel)
        let starting = model.starting(role)
        let known = display.available || starting || assignment?.saysWhatToDo != true ? nil : assignment?.plainReason
        return VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            DesktopStatusCard(
                kind: display.available ? .ready : starting ? .working : .attention,
                title: display.available ? "Using \(name) · \(provider)" : starting ? "Starting \(name) · \(provider)"
                    : known != nil ? "\(name) · \(provider) can’t be used right now"
                    : native ? "\(name) can’t run yet" : "\(name) · \(provider) isn’t responding",
                message: display.available || starting
                    ? joined([
                        choice ?? location,
                        display.available && answered != nil && answered == tested?.model ? "It answered the check." : nil,
                    ])
                    : joined([
                        choice,
                        known ?? (native ? "Choose another model below, or set \(name) up on your library’s computer."
                            : "Choose another model below, or reconnect \(provider)."),
                    ]),
                icon: AnyView(DesktopProviderMark(brandId: display.providerId, size: 40, context: model.context))
            ) {
                if let tested {
                    Button(actions.isWorking("check") ? "Checking…" : "Check") { check(tested, name: name) }
                        .buttonStyle(DesktopButtonStyle()).disabled(busy || actions.isWorking("check"))
                        .help("Send this model a short test")
                        .accessibilityIdentifier("model-check")
                }
            }
            .accessibilityIdentifier("model-current-" + role)
            if display.confidential { DesktopPrivateExplanation() }
            if case .failed(let problem) = actions.phase("check") {
                DesktopInlineNotice(tone: .error, text: problem).accessibilityIdentifier("model-check-problem")
            }
        }
    }

    @ViewBuilder
    private var nothing: some View {
        if let setup = model.setupLine(for: role), setup.setup.settingUp {
            DesktopStatusCard(
                kind: .working, title: setup.line,
                message: "Omnesis is setting up \(setup.setup.name ?? "a private model") on your library’s computer "
                    + "and uses it once it’s ready. Choose another model below, or turn this off."
            )
            .accessibilityIdentifier("model-current-" + role)
        } else {
            let follows = model.overview.map { capability?.followsAgent(in: $0) == true } ?? false
            DesktopStatusCard(
                kind: .off, title: "Not set up",
                message: [
                    model.setupLine(for: role)?.line,
                    follows
                        ? "Choose a model for answers, or select one here for this task."
                        : "Choose a model below to turn this on.",
                ]
                .compactMap(\.self).joined(separator: " ")
            )
            .accessibilityIdentifier("model-current-" + role)
        }
    }

    private func joined(_ parts: [String?]) -> String? {
        let said = parts.compactMap(\.self)
        return said.isEmpty ? nil : said.joined(separator: " · ")
    }

    /// The model in use, when the library has a short test for it.
    private var tested: (backend: String, model: String)? {
        guard model.canCheck(role, backend: assignment?.backendKey), let backend = assignment?.backendKey, let name = assignment?.model
        else { return nil }
        return (backend, name)
    }

    private func check(_ tested: (backend: String, model: String), name: String) {
        answered = nil
        actions.run("check") {
            var found = DesktopModelCheck(supported: false)
            try await DesktopSettingsError.explained("\(name) didn’t answer. Try again, or choose another model.") {
                found = try await model.check(backend: tested.backend, model: tested.model, for: role, again: true)
            }
            guard found.supported else {
                throw DesktopAPIError.message(
                    found.refused ? "\(name) answered, but it can’t do this work." : "The check didn’t finish. Try again."
                )
            }
            answered = tested.model
        }
    }
}
