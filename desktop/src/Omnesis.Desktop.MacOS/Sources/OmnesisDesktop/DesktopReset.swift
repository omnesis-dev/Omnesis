// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

/// Erases Omnesis from this Mac after its owner agreed; setup then offers to start again. One flow for
/// beginning again and for using another library.
@MainActor @Observable
final class DesktopResetFlow {
    let role: DesktopResetRole
    let purpose: DesktopResetRole.Purpose
    var confirming = false
    private(set) var reviewing = false
    private(set) var failure: String?
    private var reviewed: (installation: String?, confirmation: String)?

    init(role: DesktopResetRole, purpose: DesktopResetRole.Purpose) {
        self.role = role
        self.purpose = purpose
    }

    func review(store: DesktopStore) async {
        guard !reviewing else { return }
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
        reviewing = true
        defer { reviewing = false }
        do {
            let reply = try await store.request("removePreview", params: ["eraseData": .bool(true)])
            guard case let .object(result) = reply, case let .string(id)? = result["confirmationId"],
                  store.removalPlan?.confirmationId == id else { throw DesktopFreshSetup.Failure.unavailable }
            defer { store.removalPlan = nil }
            guard role.matches(store.state, installation: identity),
                  store.removalPlan?.canConfirm == true, store.removalPlan?.mode == .eraseData else {
                throw DesktopFreshSetup.Failure.unavailable
            }
            reviewed = (identity, id)
            confirming = true
        } catch { failure = "Omnesis couldn’t prepare the reset. Reopen the app and try again." }
    }

    func decline() {
        reviewed = nil
    }

    func reset(store: DesktopStore) {
        guard !store.busy, let reviewed, role.matches(store.state, installation: reviewed.installation),
              store.removalPlan == nil, !store.presentRemoval else {
            failure = "Your setup changed. Review the reset again."
            return
        }
        do { try store.remove(erase: true, confirmation: reviewed.confirmation) }
        catch { failure = "Turn off Omnesis in System Settings › Login Items and try again." }
    }
}

private struct DesktopResetConfirmation: ViewModifier {
    @Bindable var flow: DesktopResetFlow
    @Environment(DesktopStore.self) private var store

    func body(content: Content) -> some View {
        content.confirmationDialog(
            flow.role.title(flow.purpose), isPresented: $flow.confirming, titleVisibility: .visible
        ) {
            Button(flow.role.action(flow.purpose), role: .destructive) { flow.reset(store: store) }
            Button("Cancel", role: .cancel) { flow.decline() }
        } message: {
            Text(flow.role.message(flow.purpose))
        }
    }
}

struct DesktopResetRow: View {
    let role: DesktopResetRole
    let purpose: DesktopResetRole.Purpose
    @Environment(DesktopStore.self) private var store
    @State private var flow: DesktopResetFlow

    init(role: DesktopResetRole, purpose: DesktopResetRole.Purpose = .reset) {
        self.role = role
        self.purpose = purpose
        _flow = State(initialValue: DesktopResetFlow(role: role, purpose: purpose))
    }

    var body: some View {
        DesktopSettingsRow(
            title: Self.title(role, purpose),
            detail: Self.detail(role, purpose),
            symbol: purpose == .reset ? "arrow.counterclockwise" : "books.vertical"
        ) {
            Button(purpose == .reset ? "Reset…" : "Change…") { Task { await flow.review(store: store) } }
                .disabled(store.busy)
                .accessibilityIdentifier(purpose == .reset ? "settings-reset" : "settings-switch-library-start")
                .modifier(DesktopResetConfirmation(flow: flow))
        }
        if let failure = flow.failure {
            DesktopInlineNotice(tone: .error, text: failure)
                .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.bottom, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    static func title(_ role: DesktopResetRole, _ purpose: DesktopResetRole.Purpose) -> String {
        if purpose == .reset { return "Reset this Mac" }
        return role == .home ? "Use a library on another computer" : "Use a different library"
    }

    static func detail(_ role: DesktopResetRole, _ purpose: DesktopResetRole.Purpose) -> String {
        switch (purpose, role) {
        case (.reset, .home): "Erase this Mac’s library and set up Omnesis again. Save a backup elsewhere first."
        case (.reset, .joined): "Disconnect from your library and set up Omnesis again."
        case (.switchLibrary, .home): "Erase the library on this Mac, then sign in to the other one."
        case (.switchLibrary, .joined): "Disconnect from this library, then sign in to another one or create your own."
        }
    }
}

/// Where a joined library cannot be reached or refuses this Mac: the way to another one. Absent while the
/// runtime does not name the library to leave, which a runtime of an earlier version does only while it is open.
struct DesktopLeaveLibraryLink: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        if DesktopResetRole(state: store.state) == .joined, store.state.installationId != nil {
            DesktopSwitchLibraryLink(role: .joined)
        }
    }
}

/// For a person who meant to use another library than the one this Mac is set up for.
struct DesktopSwitchLibraryLink: View {
    @Environment(DesktopStore.self) private var store
    @State private var flow: DesktopResetFlow
    private let title: String
    private let primary: Bool

    /// `primary` draws it as the page's main button, where leaving is what solves the problem.
    init(role: DesktopResetRole, title: String? = nil, primary: Bool = false) {
        self.primary = primary
        self.title = title ?? (role == .home ? "Use a Library on Another Computer…" : "Use a Different Library…")
        _flow = State(initialValue: DesktopResetFlow(role: role, purpose: .switchLibrary))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            button
                .disabled(store.busy)
                .accessibilityIdentifier("account-other-library")
                .modifier(DesktopResetConfirmation(flow: flow))
            if let failure = flow.failure { DesktopInlineNotice(tone: .error, text: failure) }
        }
    }

    @ViewBuilder private var button: some View {
        let button = Button(title) { Task { await flow.review(store: store) } }
        if primary {
            button.buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
        } else {
            button.buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                .font(DesktopDesignTokens.Typography.secondary)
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
            } else if !working, let failure = store.failure {
                DesktopInlineNotice(tone: .error, text: failure)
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
