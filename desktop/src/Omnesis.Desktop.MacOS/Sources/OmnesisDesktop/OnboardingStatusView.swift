// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import ServiceManagement
import SwiftUI

/// The person stopped Omnesis from opening: nothing runs until they try again.
struct DesktopCancelledStep: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopStatusCard(
                kind: .off,
                title: "Omnesis isn’t open on this Mac",
                message: "Nothing was changed. Open it again when you’re ready."
            ).accessibilityIdentifier("startup-cancelled")
            Button("Try Again") { store.start() }
                .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                .disabled(store.busy)
                .accessibilityIdentifier("startup-cancelled-retry")
        }
    }
}

/// The way to a backup, the recovery key or the removal while no library is open.
struct DesktopSetupSettingsLink: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        Button("Settings…") { store.openSettings() }
            .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
            .font(DesktopDesignTokens.Typography.secondary)
            .accessibilityIdentifier("setup-settings")
    }
}

/// Stops the setup step that is running, so the person can choose again. Absent while nothing runs.
struct DesktopSetupCancelLink: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        if store.busy, !store.launchingRuntime {
            Button("Cancel") { store.cancelSetup() }
                .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                .font(DesktopDesignTokens.Typography.secondary)
                .accessibilityIdentifier("setup-cancel")
        }
    }
}

/// Shows its content once a wait has lasted long enough to look wrong.
struct DesktopAfterHelpDelay<Content: View>: View {
    @Environment(\.desktopHelpDelay) private var delay
    @ViewBuilder let content: () -> Content
    @State private var prolonged = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if prolonged { content() } else { Color.clear.frame(height: 0).accessibilityHidden(true) }
        }
            .task {
                do { try await Task.sleep(for: delay) } catch { return }
                prolonged = true
            }
    }
}

/// The library was chosen or a code compared; the rest of the connection needs nothing from the person.
struct DesktopFinishingStep: View {
    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                DesktopActivityIndicator()
                Text("Finishing on this Mac. This can take a minute.").foregroundStyle(DesktopTheme.secondary)
            }
            .accessibilityElement(children: .combine).accessibilityIdentifier("connecting-progress")
            DesktopAfterHelpDelay { DesktopSetupCancelLink() }
        }
    }
}

/// Why the library on this Mac does not start, and what its owner can do about it.
struct DesktopStartProblemStep: View {
    let problem: DesktopStartProblem
    @Environment(DesktopStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopStatusCard(kind: .failed, title: problem.title, message: problem.message)
                .accessibilityIdentifier("library-start-failure")
            if problem.restores {
                Button("Restore from a Backup") { store.presentRestore = true }
                    .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                    .accessibilityIdentifier("library-start-restore")
            }
            // Settings › Updates looks for a new version only while the library is open.
            if problem == .newer { DesktopGetOmnesisButton(large: true) }
            DesktopSetupSettingsLink()
        }
    }
}

/// Search is downloading: a bar with real sizes, and after a while the reassurance that the window
/// can close.
struct DesktopPreparingStep: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopHelpDelay) private var helpDelay
    @State private var patient = false

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if let connected = store.accountConnected { DesktopAccountConnectedNote(progress: connected) }
            if let model = store.state.searchModel, let downloaded = model.downloadedBytes, let total = model.totalBytes, total > 0 {
                DesktopDownloadCard(title: "Downloading search", bytes: downloaded, total: total)
            } else {
                DesktopActivityIndicator("Getting ready…").font(DesktopDesignTokens.Typography.secondary)
                    .foregroundStyle(DesktopTheme.secondary)
                    .modifier(DesktopProgressSurface())
            }
            if patient {
                Text("You can close this window. Omnesis keeps going.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
            DesktopSetupCancelLink()
        }
        .task {
            do { try await Task.sleep(for: helpDelay) } catch { return }
            patient = true
        }
    }
}

/// Waiting for a library: on this Mac it is starting; elsewhere Omnesis keeps looking by itself.
struct DesktopWaitingStep: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        if store.state.canStartFresh(after: store.removalOutcome) {
            DesktopFreshSetupView()
        } else if store.state.retired == true {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                DesktopStatusCard(
                    kind: .off,
                    title: "Omnesis is stopped on this Mac",
                    message: "It won’t open in the background. Your removal choice is kept."
                ).accessibilityIdentifier("waiting-retired-summary")
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    if store.state.retirement?.mode == "keep-data", store.state.retirement?.phase == "complete" {
                        Button("Set Up Omnesis Again") { store.command("connect") }
                            .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                    }
                    Button("Review Removal") {
                        store.removalPlan = nil
                        store.removalOutcome = nil
                        store.presentRemoval = true
                    }.buttonStyle(DesktopButtonStyle()).controlSize(.large)
                }
            }
        } else if store.state.stopped == true {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                DesktopStatusCard(
                    kind: .off,
                    title: "Omnesis is stopped on this Mac",
                    message: store.state.mode == "joined"
                        ? "Nothing is collected on this Mac until you start Omnesis again. Your library and its information are not affected."
                        : "Your phone, the browser extension and your assistants can’t reach your library until you start it or open Omnesis again. Nothing collects meanwhile."
                ).accessibilityIdentifier("waiting-stopped-summary")
                Button("Start Omnesis") { store.command("connect") }
                    .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                    .accessibilityIdentifier("waiting-stopped-start")
                DesktopSetupSettingsLink()
            }
        } else if let role = store.state.pendingSignIn {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                if let failure = store.failure {
                    DesktopStatusCard(kind: .failed, title: DesktopFailureNotice.message(for: failure, libraryOpen: false))
                        .accessibilityIdentifier("runtime-error")
                        .onChange(of: failure, initial: true) { DesktopFailureNotice.record(failure) }
                }
                Text(role == "collector"
                    ? "You’ve approved access to your library. Sign in once more to collect from this Mac."
                    : "Sign in to finish connecting this Mac to your library.")
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    Button("Continue Sign-In") { store.command("connect", params: ["intent": .string("existing")]) }
                        .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                        .accessibilityIdentifier("resume-library-sign-in")
                    if role == "collector" {
                        // Access to the library is approved already, so it can open without collecting.
                        Button("Just Use Omnesis Here") { store.command("setCollecting", params: ["collect": .bool(false)]) }
                            .buttonStyle(DesktopButtonStyle()).controlSize(.large)
                            .accessibilityIdentifier("resume-library-use-only")
                    }
                }
                DesktopLeaveLibraryLink()
                DesktopSetupSettingsLink()
            }
        } else if let problem = store.state.startProblem {
            DesktopStartProblemStep(problem: problem)
        } else if store.state.waitingForLocalLibrary {
            DesktopLocalLibraryWait {
                DesktopStatusCard(
                    kind: .working,
                    title: "Starting your library on this Mac",
                    message: "This usually takes a moment. Your library is safe."
                )
            }
        } else {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                DesktopStatusCard(
                    kind: .working,
                    title: "Waiting for \(store.state.homeName ?? "the computer that keeps your library")",
                    message: "Your library is kept there. Make sure it’s on, awake and connected to the same Omnesis account. This Mac connects by itself as soon as it finds it.",
                    // A still icon: this screen can stay up for hours, and an endless symbol animation keeps
                    // the main thread redrawing for as long as it is shown.
                    icon: AnyView(Image(systemName: "antenna.radiowaves.left.and.right").font(.system(size: 20, weight: .medium))
                        .foregroundStyle(DesktopTheme.accent))
                ).accessibilityIdentifier("waiting-disconnected-summary")
                if store.state.canChangeUnpreparedChoice {
                    Button("Change Setup Choice") { store.command("status") }.buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                        .font(DesktopDesignTokens.Typography.secondary)
                } else {
                    DesktopLeaveLibraryLink()
                    DesktopSetupSettingsLink()
                }
            }
            // Keeps looking while this screen is shown; there is nothing to press.
            .task {
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(15)) } catch { return }
                    store.commandAutomatically("connect")
                }
            }
        }
    }
}

/// Keep the timer with the visible wait across status polls. DesktopStore keeps checking
/// independently, including while the person reviews macOS background permissions.
struct DesktopLocalLibraryWait<Initial: View>: View {
    @Environment(\.desktopHelpDelay) private var delay
    @ViewBuilder let initial: () -> Initial
    @State private var prolonged = false

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if prolonged {
                DesktopStatusCard(
                    kind: .attention,
                    title: "Your library is taking longer to start",
                    message: "Omnesis keeps checking automatically. In Login Items, check that Omnesis is allowed to run in the background."
                )
                Button("Open Login Items") { SMAppService.openSystemSettingsLoginItems() }
                    .buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("waiting-local-login-items")
                DesktopSetupSettingsLink()
            } else {
                initial()
            }
        }
        .task {
            do { try await Task.sleep(for: delay) } catch { return }
            prolonged = true
        }
    }
}

/// A revoked joined connection resumes only after the person explicitly signs in again.
struct DesktopPairingRepairStep: View {
    static let explanation = "Sign in again to reconnect this Mac to your library."
    @Environment(DesktopStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if store.stepWasRefused, store.failure != Self.explanation { DesktopOnboardingFailureStep(inline: true) }
            DesktopStatusCard(kind: .attention, title: Self.explanation)
                .accessibilityIdentifier("pairing-repair-explanation")
            Button("Sign In Again") { store.command("connect", params: ["intent": .string("existing")]) }
                .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                .disabled(store.busy)
                .accessibilityIdentifier("pairing-repair-sign-in")
            DesktopLeaveLibraryLink()
            DesktopSetupSettingsLink()
        }
    }
}

/// The Keychain no longer has this Mac's key. For a library kept here the saved recovery key brings it
/// back; a Mac that uses a library elsewhere connects to it again.
struct DesktopMissingKeyStep: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        let home = store.state.libraryKeyMissing
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if let failure = store.failure, failure != store.state.message {
                DesktopStatusCard(kind: .failed, title: DesktopFailureNotice.message(for: failure, libraryOpen: false))
                    .accessibilityIdentifier("runtime-error")
                    .onChange(of: failure, initial: true) { DesktopFailureNotice.record(failure) }
            }
            if home {
                DesktopStatusCard(
                    kind: .attention,
                    title: "Did you save a recovery key?",
                    message: "Its file and code open your library again. Without them nothing can open it, and you can reset this Mac in Settings to start over."
                ).accessibilityIdentifier("key-missing")
            }
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                if home {
                    Button("Use Your Recovery Key…") { store.presentRecovery = true }
                        .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                        .disabled(store.busy)
                        .accessibilityIdentifier("key-missing-recover")
                } else {
                    DesktopSwitchLibraryLink(role: .joined, title: "Connect Again…", primary: true)
                }
                Button("Try Again") { store.checkAgain() }
                    .buttonStyle(DesktopButtonStyle()).controlSize(.large)
                    .disabled(store.busy)
                    .accessibilityIdentifier("onboarding-error-retry")
            }
            DesktopSetupSettingsLink()
        }
    }
}

/// The runtime stopped at a step: one plain sentence and the one action that continues.
struct DesktopOnboardingErrorStep: View {
    @Environment(DesktopStore.self) private var store
    @State private var leaving = false

    var body: some View {
        let needsSearch = store.state.searchModel?.state == "needs-download"
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if let connected = store.accountConnected { DesktopAccountConnectedNote(progress: connected) }
            DesktopStatusCard(
                kind: needsSearch ? .attention : .failed,
                title: needsSearch ? "Search isn’t installed yet" : explanation,
                message: needsSearch ? "Omnesis downloads it to this Mac." : refusal == nil ? store.state.folder : nil
            ).accessibilityIdentifier("onboarding-error-explanation")
            if needsSearch {
                Button("Install Search") { store.command("prepare", params: ["mode": .string("home")]) }
                    .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                    .accessibilityIdentifier("onboarding-error-retry")
            } else {
                Button("Try Again") { store.checkAgain() }.buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                    .accessibilityIdentifier("onboarding-error-retry")
            }
            if store.state.libraryMissing == true {
                Button("Set Up Without It…") { leaving = true }
                    .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                    .font(DesktopDesignTokens.Typography.secondary)
                    .disabled(store.busy)
                    .accessibilityIdentifier("missing-library-leave")
                    .confirmationDialog("Set up Omnesis without this library?", isPresented: $leaving, titleVisibility: .visible) {
                        Button("Set Up Again", role: .destructive) { store.leaveMissingLibrary() }
                        Button("Cancel", role: .cancel) {}
                    } message: { Text(Self.leavingMessage(store.state.folder)) }
                DesktopSetupSettingsLink()
            } else if store.state.mode != nil {
                DesktopLeaveLibraryLink()
                DesktopSetupSettingsLink()
            }
        }
        .onAppear { if let message = store.state.message { DesktopFailureNotice.record(message) } }
    }

    static func leavingMessage(_ folder: String?) -> String {
        "Do this only if the disk is lost or broken. You can then create a library, restore a backup or use a library on another computer. Omnesis won’t open the library on that disk on this Mac again. Nothing on the disk is changed."
            + (folder.map { "\n\n\($0)" } ?? "")
    }

    /// Why the library could not be left behind.
    private var refusal: String? {
        store.state.libraryMissing == true ? store.failure : nil
    }

    private var explanation: String {
        if let refusal { return DesktopFailureNotice.message(for: refusal, libraryOpen: false) }
        guard let message = store.state.message?.trimmingCharacters(in: .whitespacesAndNewlines), !message.isEmpty
        else { return "Omnesis couldn’t finish this step." }
        return DesktopFailureNotice.isPlain(message) ? message : "Omnesis couldn’t finish this step."
    }
}

/// Starting failed before any library was open: one sentence and Try Again. Above the welcome screen
/// it is a card whose button stays secondary to the setup choice.
struct DesktopOnboardingFailureStep: View {
    @Environment(DesktopStore.self) private var store
    var inline = false

    var body: some View {
        let failure = store.failure ?? ""
        Group {
            if inline {
                DesktopStatusCard(kind: .failed, title: DesktopFailureNotice.message(for: failure, libraryOpen: false)) {
                    // A refused step is tried again from the page below, which kept what was entered.
                    if !store.stepWasRefused { retry.buttonStyle(DesktopButtonStyle()) }
                }
                    .accessibilityIdentifier("runtime-error")
            } else {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                    DesktopStatusCard(kind: .failed, title: DesktopFailureNotice.message(for: failure, libraryOpen: false))
                        .accessibilityIdentifier("runtime-error")
                    if store.backgroundStartupBlock != .signedBuildRequired {
                        retry.buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                    }
                    DesktopSetupSettingsLink()
                }
            }
        }
        .onChange(of: failure, initial: true) { DesktopFailureNotice.record(failure) }
    }

    private var retry: some View {
        Button("Try Again") { store.failure = nil
            store.start()
        }
        .disabled(store.busy)
        .accessibilityIdentifier("runtime-error-retry")
    }
}

/// Open at Login is off and starting failed because of it. Turning it on retries by itself.
struct DesktopStartupRepairStep: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopRowGroup { DesktopStartupPrerequisiteView() }
                .accessibilityIdentifier("startup-repair-explanation")
        }
        .onChange(of: store.automaticStartup.ready) {
            if store.automaticStartup.ready { store.failure = nil
                store.start()
            }
        }
    }
}
