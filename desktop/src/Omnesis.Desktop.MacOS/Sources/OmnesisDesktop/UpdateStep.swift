// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// The one button that carries an update forward, and the step it is on while it runs.
struct DesktopUpdateButton: View {
    let action: DesktopUpdateAction
    var large = false
    @Environment(DesktopStore.self) private var store

    var body: some View {
        Button(action.title) {
            Task {
                await store.performUpdateCommand(
                    action.command,
                    params: action.confirmation.map { ["confirmationId": .string($0)] } ?? [:]
                )
            }
        }
        .buttonStyle(DesktopButtonStyle(primary: true))
        .controlSize(large ? .large : .regular)
        .disabled(store.busy)
        .accessibilityIdentifier("update-primary")
    }
}

/// Where to get an Omnesis that is new enough, for a copy that is older than the library.
struct DesktopGetOmnesisButton: View {
    static let page = URL(string: "https://omnesis.dev/#install")!
    var large = false
    @Environment(DesktopStore.self) private var store

    var body: some View {
        Button("Get Omnesis") { store.openBrowser(Self.page) }
            .buttonStyle(DesktopButtonStyle(primary: true))
            .controlSize(large ? .large : .regular)
            .accessibilityIdentifier("update-get-omnesis")
    }
}

/// What a running update is doing, in its own words, with a way to stop before code changes.
struct DesktopUpdateProgressRow: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            DesktopActivityIndicator().controlSize(.small)
            Text(store.updateProgress?.description ?? "Working…")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .accessibilityIdentifier("update-progress")
            Spacer()
            if store.updateProgress.map({ [.download, .verify, .prepare].contains($0.stage) }) ?? true {
                Button("Cancel") { store.command("cancel") }
                    .accessibilityIdentifier("update-cancel")
            }
        }
    }
}

/// The whole window while an update leaves nothing else to do: the mark, a title, and what is next.
struct DesktopUpdateStanding<Content: View>: View {
    let title: String
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(spacing: DesktopDesignTokens.Space.large) {
            DesktopBrandMark(size: 64)
            Text(title).font(DesktopDesignTokens.Typography.pageTitle).multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            content().frame(maxWidth: 360)
        }
        .padding(DesktopDesignTokens.Layout.wideMargin)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(DesktopTheme.canvas)
        .navigationTitle("Omnesis")
    }
}

/// The step on the screens that find the library held by an update: finish it here when the app can,
/// otherwise review it in Settings.
struct DesktopUpdateRecoveryStep: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if store.checkingHeldUpdate {
                DesktopActivityIndicator("Checking the update…").controlSize(.small)
            } else if store.applyingReplacement {
                DesktopUpdateProgressRow()
            } else if let action = DesktopUpdateAction(store.update) {
                DesktopUpdateButton(action: action, large: true)
                if store.busy { DesktopUpdateProgressRow() }
            } else if store.update?.phase == .applicationOlder {
                DesktopGetOmnesisButton(large: true)
            } else {
                Button("Review Update") { store.openSettings("updates") }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .controlSize(.large).accessibilityIdentifier("background-review-recovery")
            }
            if let failure = store.failure { DesktopInlineNotice(tone: .error, text: failure) }
        }
    }
}
