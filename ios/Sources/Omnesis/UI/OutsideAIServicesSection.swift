// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The switch that lets AI services outside the library's computer receive
/// information, for every kind of work at once.
@available(iOS 17.0, *)
struct OutsideAIServicesSection: View {
    /// What the gateway last said.
    let allowed: Bool
    /// Who receives information once they are allowed, so that it is asked about first.
    let services: [String]
    let onChange: (Bool) async throws -> Void

    /// The choice shown until the gateway reports it.
    @State private var chosen: Bool?
    @State private var saving = false
    @State private var asking: Bool
    @State private var failed: Bool

    init(
        allowed: Bool, services: [String], previewFailed: Bool = false, previewAsking: Bool = false,
        onChange: @escaping (Bool) async throws -> Void
    ) {
        self.allowed = allowed
        self.services = services
        self.onChange = onChange
        _failed = State(initialValue: previewFailed)
        _asking = State(initialValue: previewAsking)
    }

    var body: some View {
        let shown = chosen ?? allowed
        Section {
            Toggle(isOn: Binding(get: { shown }, set: { allow in
                if allow, !services.isEmpty { asking = true } else { save(allow) }
            })) {
                GroupedRow(
                    title: String(localized: "Use AI services outside your library’s computer"),
                    caption: shown
                        ? String(localized: "The services you chose receive what their work needs.")
                        : String(localized: "Nothing is sent to an AI service. Work that needs one is skipped."),
                    symbol: "cloud"
                )
            }
            .disabled(saving)
            .accessibilityIdentifier("models.outsideServices")
            if failed {
                GroupedOutcome(text: String(localized: "Omnesis couldn’t save this choice. Try again."), failed: true)
            }
        } header: {
            Text(String(localized: "External AI services"))
        } footer: {
            Text(String(localized: "Search works without any AI service."))
        }
        .groupedRows()
        .onChange(of: allowed) { chosen = nil }
        .alert(String(localized: "Send information to AI services?"), isPresented: $asking) {
            Button(String(localized: "Cancel"), role: .cancel) {}
            Button(String(localized: "Allow")) { save(true) }
        } message: {
            Text(ModelsOverview.outsideServicesQuestion(services))
        }
    }

    private func save(_ allow: Bool) {
        guard !saving else { return }
        saving = true
        failed = false
        chosen = allow
        Task {
            defer { saving = false }
            do {
                try await onChange(allow)
            } catch {
                chosen = nil
                failed = true
            }
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Outside AI services") {
    Form {
        OutsideAIServicesSection(allowed: true, services: ["OpenAI"]) { _ in }
        OutsideAIServicesSection(allowed: false, services: ["OpenAI"], previewFailed: true) { _ in }
    }
    .groupedPage()
}
#endif
#endif
