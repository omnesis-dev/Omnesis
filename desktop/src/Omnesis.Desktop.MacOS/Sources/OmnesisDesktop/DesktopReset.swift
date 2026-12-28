// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

struct DesktopResetRow: View {
    let role: DesktopResetRole
    @Environment(DesktopStore.self) private var store
    @State private var confirming = false
    @State private var reviewed: (installation: String?, role: DesktopResetRole, confirmation: String)?
    @State private var failure: String?

    var body: some View {
        DesktopSettingsRow(
            title: "Reset this Mac",
            detail: role == .home
                ? "Erase this Mac’s library and set up Omnesis again. Save a backup elsewhere first."
                : "Disconnect from your remote library and set up Omnesis again.",
            symbol: "arrow.counterclockwise"
        ) {
            Button("Reset…") { review() }
                .disabled(store.busy)
                .accessibilityIdentifier("settings-reset")
                .confirmationDialog("Reset Omnesis on this Mac?", isPresented: $confirming, titleVisibility: .visible) {
                    Button(reviewed?.role == .home ? "Erase Library and Reset" : "Reset this Mac", role: .destructive) { reset() }
                    Button("Cancel", role: .cancel) { reviewed = nil }
                } message: {
                    Text((reviewed?.role ?? role).warning)
                }
        }
        if let failure { DesktopInlineNotice(tone: .error, text: failure) }
    }

    private func review() {
        failure = nil
        reviewed = nil
        store.removalPlan = nil
        store.removalOutcome = nil
        // Every installed state names its library, but a runtime of an earlier version names it only while open.
        let identity = store.state.installationId
        guard role.matches(store.state, installation: identity) else {
            failure = "Reopen Omnesis to check which library is connected."
            return
        }
        Task {
            do {
                let reply = try await store.request("removePreview", params: ["eraseData": .bool(true)])
                guard case let .object(result) = reply, case let .string(id)? = result["confirmationId"],
                      store.removalPlan?.confirmationId == id else { throw DesktopFreshSetup.Failure.unavailable }
                defer { store.removalPlan = nil }
                guard role.matches(store.state, installation: identity),
                      store.removalPlan?.canConfirm == true, store.removalPlan?.mode == .eraseData else {
                    throw DesktopFreshSetup.Failure.unavailable
                }
                reviewed = (identity, role, id)
                confirming = true
            } catch { failure = "Omnesis couldn’t prepare the reset. Reopen the app and try again." }
        }
    }

    private func reset() {
        guard !store.busy, let reviewed, reviewed.role == role,
              reviewed.role.matches(store.state, installation: reviewed.installation),
              store.removalPlan == nil, !store.presentRemoval else {
            failure = "Your setup changed. Review the reset again."
            return
        }
        do {
            try store.automaticStartup.turnOffForRemoval()
            store.command("remove", params: ["eraseData": .bool(true), "confirmationId": .string(reviewed.confirmation)])
        } catch {
            failure = "Turn off Omnesis in System Settings › Login Items and try again."
        }
    }
}

/// Explicit setup after a successful erase also works if the app quit between the two steps.
struct DesktopFreshSetupView: View {
    @Environment(DesktopStore.self) private var store
    @State private var working = false
    @State private var failed = false

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            Text("Omnesis erased its local data and saved connections from this Mac. You can now create a library or connect to an existing one.")
            if failed {
                DesktopInlineNotice(tone: .error, text: "Omnesis couldn’t restart setup. Quit and reopen the app to continue.")
            }
            Button("Set Up Omnesis Again") {
                guard !working, store.state.canStartFresh(after: store.removalOutcome) else { return }
                working = true
                Task {
                    do {
                        try await DesktopFreshSetup.prepare(releaseHelper: store.releaseErasedHelper) {
                            try await store.request($0, params: $1)
                        }
                        store.setupMemory.clear()
                        try await DesktopUpdateInstaller.openReplacedApplication(Bundle.main.bundleURL)
                        DesktopApplicationTermination.request()
                    } catch {
                        working = false
                        failed = true
                    }
                }
            }
            .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
            .disabled(working || store.busy)
            .accessibilityIdentifier("reset-setup")
            if working { DesktopActivityIndicator("Restarting Omnesis…") }
        }
    }
}
