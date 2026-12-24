// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// How re-stamping every stopped watch is going, or how it went.
struct WatchesRestampState: Equatable {
    var running = false
    var outcome: String?
    var failure: String?

    var hasOutcome: Bool {
        outcome != nil || failure != nil
    }
}

/// Says some watches stopped because what they read changed, and resumes them.
@available(iOS 17.0, *)
struct WatchesDriftNotice: View {
    let count: Int
    let state: WatchesRestampState
    let onRestampAll: () -> Void

    private var stopped: Bool {
        count >= 1
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if stopped {
                Label(
                    count == 1
                        ? String(localized: "1 watch is paused because the ontology it reads changed.")
                        : String(localized: "\(count) watches are paused because the ontology they read changed."),
                    systemImage: "exclamationmark.triangle"
                )
                .font(.subheadline)
                .foregroundStyle(Theme.warning)
                Button(action: onRestampAll) {
                    Text(state.running ? "Re-stamping…" : "Re-stamp all")
                }
                .buttonStyle(.bordered)
                .disabled(state.running)
                .accessibilityIdentifier("watches-restamp-all")
            }
            if let failure = state.failure {
                Text(failure).font(.caption).foregroundStyle(Theme.danger)
            } else if let outcome = state.outcome {
                Text(outcome).font(.caption).foregroundStyle(Theme.textSecondary)
            }
        }
        .padding(.vertical, 6)
    }
}

/// No model can compile a new watch; opens where one is assigned.
@available(iOS 17.0, *)
struct WatchCompilerMissingNotice: View {
    @State private var showingModels = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(String(localized: "Omnesis can't compile new watches. Check the Agent model or choose a separate Watch compiler model."))
                .font(.subheadline)
                .foregroundStyle(Theme.warning)
            Button("Assign one in Models") { showingModels = true }
                .buttonStyle(.bordered)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Theme.Spacing.lg)
        .background(Theme.bgSecondary)
        .sheet(isPresented: $showingModels) {
            SettingsView(initialDestination: .models(initialRole: nil)).omnesisColorScheme()
        }
    }
}
#endif
