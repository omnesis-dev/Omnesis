// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import SwiftUI

/// Remembers that this Mac finished setup once, so a later launch opens on a short starting
/// screen instead of the first-run welcome. Without defaults it remembers only for this process.
@MainActor
final class DesktopSetupMemory {
    static let key = "desktop.setupCompleted"
    private let defaults: UserDefaults?
    private(set) var completed: Bool

    init(defaults: UserDefaults?) {
        self.defaults = defaults
        completed = defaults?.bool(forKey: Self.key) ?? false
    }

    func clear() {
        completed = false
        defaults?.removeObject(forKey: Self.key)
    }

    func markCompleted() {
        guard !completed else { return }
        completed = true
        defaults?.set(true, forKey: Self.key)
    }
}

extension DesktopStore {
    /// After setup has finished once, a launch shows only the starting screen while the library
    /// opens. Anything that needs the person (a question, a failure, a sign-in, a stopped or
    /// moved library) shows the setup screens as on a first launch.
    var showsStartingScreen: Bool {
        guard !state.canOpenLibrary, failure == nil, interaction == nil, accountProgress == nil, setupProgress == nil,
              state.pending == nil, state.pendingSignIn == nil, !startupRepairRequired, !presentSettings, !presentRestore, !startupCancelled
        else { return false }
        // A failed native launch invalidates the store before any library reports.
        // Keep Retry on local startup until the authenticated service answers.
        if !stateReported, state.phase == .waiting, state.retired != true {
            switch backgroundStartupBlock {
            case .ownerMismatch, .originRequired, .signedBuildRequired: return false
            case .approvalRequired, .helperUnavailable, .unverifiedHelper: return launchingRuntime
            case nil: return true
            }
        }
        guard setupMemory.completed, backgroundStartupBlock == nil else { return false }
        guard stateReported else { return true }
        switch state.phase {
        case .ready: return state.retired != true
        case .waiting: return state.waitingForLocalLibrary && state.startProblem == nil
        case .welcome, .chooseHome, .accountRequired, .preparing, .error: return false
        }
    }
}

private struct DesktopHelpDelayKey: EnvironmentKey {
    static let defaultValue = Duration.seconds(30)
}

extension EnvironmentValues {
    /// How long a wait stays quiet before its screen explains the delay and offers help.
    var desktopHelpDelay: Duration {
        get { self[DesktopHelpDelayKey.self] }
        set { self[DesktopHelpDelayKey.self] = newValue }
    }
}

/// What a launch after setup shows: the mark and one line saying what Omnesis is doing.
struct DesktopStartingView: View {
    @State private var delayed = false
    @Environment(\.desktopHelpDelay) private var helpDelay
    @Environment(DesktopStore.self) private var store

    var body: some View {
        VStack(spacing: DesktopDesignTokens.Space.large) {
            DesktopBrandMark(size: 64)
            Text("Omnesis is starting…").font(DesktopDesignTokens.Typography.pageTitle)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("starting-title")
            progress.frame(maxWidth: 360)
        }
        .padding(DesktopDesignTokens.Layout.wideMargin)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .bottom) {
            // The same way out as the setup screens while the runtime is still being prepared.
            if store.launchingRuntime && delayed {
                Button(store.cancellingStartup ? "Cancelling…" : "Cancel") {
                    Task { await store.cancelStartup() }
                }.buttonStyle(.link).foregroundStyle(DesktopTheme.accent).disabled(store.cancellingStartup)
                    .accessibilityIdentifier("starting-cancel")
                    .padding(.bottom, DesktopDesignTokens.Space.section)
            }
        }
        .task(id: store.launchingRuntime) {
            delayed = false
            guard store.launchingRuntime else { return }
            do { try await Task.sleep(for: helpDelay) } catch { return }
            delayed = true
        }
        .background(DesktopTheme.canvas)
        // Settings opened from here names the window; this names it again afterwards.
        .navigationTitle("Omnesis")
        .omnesisTheme()
    }

    @ViewBuilder private var progress: some View {
        if store.launchingRuntime || !store.stateReported {
            StartupProgress(step: store.startupStep)
        } else if store.state.waitingForLocalLibrary {
            DesktopLocalLibraryWait { spinner("Starting your library…") }
        } else {
            VStack(spacing: DesktopDesignTokens.Space.medium) {
                spinner("Checking that your library is protected…")
                DesktopAfterHelpDelay { DesktopSetupSettingsLink() }
            }
        }
    }

    private func spinner(_ title: String) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.small) {
            DesktopActivityIndicator()
            Text(title).foregroundStyle(DesktopTheme.secondary)
        }.accessibilityElement(children: .combine).accessibilityIdentifier("onboarding-startup-progress")
    }
}
