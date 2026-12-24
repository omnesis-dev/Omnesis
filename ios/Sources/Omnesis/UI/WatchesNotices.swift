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

/// Says some watches need the owner's OK after an update, and resumes them.
@available(iOS 17.0, *)
struct WatchesDriftNotice: View {
    let count: Int
    let state: WatchesRestampState
    let onRestampAll: () -> Void

    var body: some View {
        if count >= 1 {
            GroupedRow(
                title: count == 1
                    ? String(localized: "1 watch needs your OK to continue")
                    : String(localized: "\(count) watches need your OK to continue"),
                caption: String(localized: "Omnesis was updated. Resume them and they go on as before."),
                symbol: "exclamationmark.triangle",
                symbolColor: Theme.warning
            )
            GroupedActionRow(
                title: count == 1 ? String(localized: "Resume") : String(localized: "Resume all"),
                symbol: "play",
                running: state.running,
                action: onRestampAll
            )
            .disabled(state.running)
            .accessibilityIdentifier("watches-restamp-all")
        }
        if let failure = state.failure {
            GroupedOutcome(text: failure, failed: true)
        } else if let outcome = state.outcome {
            GroupedOutcome(text: outcome)
        }
    }
}

/// No model can turn a request into a watch; opens where one is chosen. The
/// owner can put it away for now.
@available(iOS 17.0, *)
struct WatchCompilerMissingNotice: View {
    let onClose: () -> Void

    @State private var showingModels = false

    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.sm) {
            GroupedRow(
                title: String(localized: "New watches can't be created"),
                caption: String(localized: "No AI model is chosen for turning a request into a watch. The ones you have keep running."),
                symbol: "exclamationmark.triangle",
                symbolColor: Theme.warning
            )
            Spacer(minLength: 0)
            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.textSecondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .padding(.top, -10)
            .padding(.trailing, -12)
            .accessibilityLabel(String(localized: "Close"))
            .accessibilityIdentifier("watches-compiler-notice-close")
        }
        GroupedOpenRow(title: String(localized: "Choose a model")) { showingModels = true }
            .sheet(isPresented: $showingModels) {
                SettingsView(initialDestination: .models(initialRole: nil)).omnesisColorScheme()
            }
    }
}
#endif
