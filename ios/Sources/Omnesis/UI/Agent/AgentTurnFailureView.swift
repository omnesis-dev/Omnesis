// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The same terminal failure surface in text and voice conversations: what
/// happened, the settings that put it right, and the technical reason folded
/// away for whoever has to look into it.
struct AgentTurnFailureView: View {
    private let failure: AgentAnswerFailure
    @State private var showsDetails: Bool
    @State private var showsSettings = false

    init(failure: AgentTurnFailure, showsDetails: Bool = false) {
        self.failure = AgentAnswerFailure(failure)
        _showsDetails = State(initialValue: showsDetails)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(Theme.danger)
                    .accessibilityHidden(true)
                Text(failure.message)
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("agent-failure-message")
            }
            if let remedy = failure.remedy {
                Button(remedy == .model ? String(localized: "Choose a model") : String(localized: "Open AI settings")) {
                    showsSettings = true
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .tint(Theme.accent)
                .accessibilityIdentifier("agent-failure-remedy")
            }
            if !failure.details.isEmpty {
                DisclosureGroup(isExpanded: $showsDetails) {
                    Text(verbatim: failure.details)
                        .scaledFont(size: 11, design: .monospaced)
                        .foregroundStyle(Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } label: {
                    Text(String(localized: "Details")).scaledFont(size: 12).foregroundStyle(Theme.textSecondary)
                }
                .tint(Theme.textSecondary)
                .accessibilityIdentifier("agent-failure-details")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(Theme.danger.opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .sheet(isPresented: $showsSettings) {
            SettingsView(initialDestination: .models(initialRole: failure.remedy == .model ? "agent" : nil))
                .omnesisColorScheme()
        }
    }
}
#endif
