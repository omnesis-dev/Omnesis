// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

/// First run and every state before the library opens: one decision per screen, one primary button,
/// in a calm centred column.
struct DesktopOnboardingView: View {
    @Environment(DesktopStore.self) private var store
    @State private var choosingHome = false
    // Keep both choices when a sign-in window or library picker interrupts the form.
    @State private var home = DesktopHomeChoiceStep.Home.thisMac
    @State private var collect: Bool?
    /// Joining a library elsewhere: how this Mac will use it, before signing in finds it.
    @State private var joining = false
    /// A fresh install leads with creating an account; signing in is one click away.
    @State private var accountIntent = DesktopAccountIntent.create
    @State private var accountDraft = DesktopAccountDraft()

    var body: some View {
        VStack(spacing: 0) {
            GeometryReader { geometry in
                ScrollView {
                    VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                        header
                        if current != .welcome || !showsProgress {
                            step.disabled(store.busy && ![.recovery, .connecting, .verifying].contains(current) && store.accountProgress == nil && store.interaction == nil && store.setupProgress == nil)
                        }
                        // Other work shows its progress in the button that started it.
                        if showsProgress { StartupProgress(step: store.startupStep) }
                    }
                    .frame(maxWidth: Self.width, alignment: .leading)
                    .padding(DesktopDesignTokens.Layout.wideMargin)
                    .frame(maxWidth: .infinity, minHeight: geometry.size.height)
                }
            }
            if store.launchingRuntime {
                Button(store.cancellingStartup ? "Cancelling…" : "Cancel") {
                    Task { await store.cancelStartup() }
                }.buttonStyle(.link).foregroundStyle(DesktopTheme.accent).disabled(store.cancellingStartup).padding(.bottom, DesktopDesignTokens.Space.section)
            }
        }
        .background(DesktopTheme.canvas)
        .onChange(of: store.state.phase) {
            // Retry can return to the same unprepared form after a directory outage.
            guard store.state.phase != .welcome, store.state.phase != .error else { return }
            choosingHome = false
            joining = false
            if store.state.phase == .chooseHome {
                home = .thisMac
                accountIntent = .existing
            }
        }
        .omnesisTheme()
    }

    static let width: CGFloat = 600

    private var header: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            DesktopBrandMark(size: 56).padding(.bottom, DesktopDesignTokens.Space.small)
            Text(title).font(DesktopDesignTokens.Typography.display).accessibilityAddTraits(.isHeader)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("onboarding-page-title")
            if let subtitle {
                Text(subtitle).font(.system(size: 15)).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("onboarding-page-subtitle")
            }
        }
    }

    private enum Step { case cancelled, account, question, settingUp, recovery, connecting, startupRepair, pairingRepair, failure, welcome, home, join, signIn, preparing, waiting, verifying, keyMissing, error }

    /// A pending backup restore is finished from Backups; every other pending change from Updates.
    private var restoring: Bool {
        store.state.pending == "restore"
    }

    private var current: Step {
        if store.startupCancelled, !store.launchingRuntime { return .cancelled }
        if store.accountProgress != nil { return .account }
        if store.interaction != nil { return .question }
        if store.setupProgress != nil { return .settingUp }
        if store.backgroundStartupBlock == .ownerMismatch || store.backgroundStartupBlock == .originRequired || store.state.pending != nil {
            return .recovery
        }
        if store.backgroundStartupBlock == .signedBuildRequired { return .failure }
        if store.startupRepairRequired { return .startupRepair }
        if store.finishingSetup { return .connecting }
        if store.state.needsPairingRepair {
            if let failure = store.failure, failure != store.state.message, !store.stepWasRefused { return .failure }
            return .pairingRepair
        }
        // After an erase, setup starts again from its own page, which also says why it could not.
        if store.state.canStartFresh(after: store.removalOutcome) { return .waiting }
        // On the first screens the welcome stays readable and the failure sits above it.
        // An unfinished sign-in says why the last one ended beside the button that continues it.
        if store.failure != nil, !store.stepWasRefused, store.state.pendingSignIn == nil, ![.error, .welcome, .chooseHome].contains(store.state.phase), !store.launchingRuntime { return .failure }
        if joining, [.welcome, .chooseHome].contains(store.state.phase) { return .join }
        switch store.state.phase {
        case .welcome: return choosingHome ? .home : .welcome
        case .chooseHome: return .home
        case .accountRequired: return .signIn
        case .preparing: return .preparing
        case .waiting: return .waiting
        case .ready: return .verifying
        case .error: return store.state.missingKeyTitle == nil ? .error : .keyMissing
        }
    }

    private var title: String {
        switch current {
        case .cancelled: return "Start-up was cancelled"
        case .account:
            guard let progress = store.accountProgress else { return "" }
            if progress.finished { return "You’re connected" }
            if progress.role == "collector" { return "Approve collection from this Mac" }
            if progress.role == "interactive" { return "Approve access to your library" }
            return progress.intent == .find ? "Sign in to find your library" : "Connect your Omnesis account"
        case .question:
            return RuntimeInteractionView.title(for: store.interaction)
        case .settingUp: return store.setupProgress?.title ?? ""
        case .recovery:
            if restoring { return "Your restore isn’t finished" }
            if store.checkingHeldUpdate || store.applyingReplacement { return "Finishing update…" }
            return store.update?.heldTitle ?? "Omnesis is finishing an update"
        case .connecting: return "Connecting to your library…"
        case .startupRepair: return "Let Omnesis open at login"
        case .pairingRepair: return "Reconnect this Mac"
        case .failure: return store.backgroundStartupBlock == .signedBuildRequired ? "Install a signed copy of Omnesis" : "Omnesis couldn’t start"
        case .welcome: return "Welcome to Omnesis"
        case .home: return "Where should your library live?"
        case .join: return "How will you use Omnesis on this Mac?"
        case .signIn: return DesktopSignInStep.title(policy: store.state.signup?.policy, intent: accountIntent)
        case .preparing: return "Preparing your library"
        case .waiting:
            if store.state.pendingSignIn != nil { return "Finish connecting this Mac" }
            if store.state.canStartFresh(after: store.removalOutcome) { return "Ready to set up Omnesis" }
            if store.state.retired == true || store.state.stopped == true { return "Omnesis is stopped" }
            if store.state.startProblem != nil { return "Your library can’t start" }
            return store.state.waitingForLocalLibrary ? "Starting your library" : "Looking for your library"
        case .verifying: return "Checking your library"
        case .keyMissing: return store.state.missingKeyTitle ?? ""
        case .error:
            return store.state.searchModel?.state == "needs-download" ? "Finish setting up search" : "Something needs your attention"
        }
    }

    private var approvalExplanation: String? {
        guard let progress = store.accountProgress, !progress.finished, collect == true else { return nil }
        switch progress.role {
        case "interactive": return "This lets you use your library here, and lets this Mac collect for it."
        case "collector": return "You can already use your library here. Sign in once more to collect from this Mac."
        default: return nil
        }
    }

    private var subtitle: String? {
        switch current {
        case .welcome: "Keep your information on one computer and use it across your devices."
        case .account: approvalExplanation
        case .home: "Your library stays on the computer you choose. Your other devices connect to it."
        case .join: "Your library stays on the computer that keeps it. This Mac connects to it through your Omnesis account."
        case .signIn: store.state.signup?.policy == "closed" ? nil
            : "Your account connects your devices. Your private library stays on the computer where you keep it."
        case .preparing: "Omnesis is getting search ready on this Mac."
        case .settingUp: "Omnesis moves on by itself as each step finishes."
        case .recovery: restoring ? "Your library is safe. Review the restore to open it again."
            : store.checkingHeldUpdate || store.applyingReplacement ? nil
            : store.update?.heldDetail ?? "Review the update to keep collecting."
        case .keyMissing: store.state.libraryKeyMissing
            ? "Your library is still on this Mac, but only its key opens it, and your Mac’s Keychain no longer has it."
            : "The key to its saved connection is no longer in your Mac’s Keychain. Your library is safe on the computer that keeps it."
        case .startupRepair: "Omnesis needs to open when you sign in so it can keep collecting."
        default: nil
        }
    }

    @ViewBuilder private var step: some View {
        switch current {
        case .cancelled: DesktopCancelledStep()
        case .account: if let progress = store.accountProgress { DesktopAccountProgressView(progress: progress) }
        case .question: if let interaction = store.interaction { RuntimeInteractionView(interaction: interaction, inline: true) }
        case .settingUp:
            if let progress = store.setupProgress { DesktopSetupProgressView(progress: progress) }
            DesktopSetupCancelLink()
        case .recovery:
            if restoring {
                Button("Review Restore") { store.openSettings("backups") }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .controlSize(.large).accessibilityIdentifier("background-review-recovery")
            } else {
                DesktopUpdateRecoveryStep()
            }
        case .connecting: DesktopFinishingStep()
        case .startupRepair: DesktopStartupRepairStep()
        case .pairingRepair: DesktopPairingRepairStep()
        case .failure: DesktopOnboardingFailureStep()
        case .welcome:
            if store.failure != nil, !store.launchingRuntime { DesktopOnboardingFailureStep(inline: true) }
            DesktopWelcomeStep(choosingHome: $choosingHome, joining: $joining)
        case .home:
            if store.failure != nil, !store.launchingRuntime { DesktopOnboardingFailureStep(inline: true) }
            DesktopHomeChoiceStep(choice: $home, back: {
                choosingHome = false
                home = .thisMac
                accountIntent = .create
                if store.state.phase == .chooseHome { store.command("dismissHomeChoice") }
            }, signIn: {
                joining = true
                if store.state.phase == .chooseHome {
                    choosingHome = true
                    accountIntent = .create
                    store.command("dismissHomeChoice")
                }
            })
        case .join:
            if store.failure != nil, !store.launchingRuntime { DesktopOnboardingFailureStep(inline: true) }
            DesktopJoinStep(collect: Binding(
                get: { collect ?? store.state.collectOnJoinByDefault },
                set: { collect = $0 }
            )) { joining = false }
            .onAppear {
                // A status refresh must not change the choice while the person signs in.
                if collect == nil { collect = store.state.collectOnJoinByDefault }
            }
        case .signIn:
            if store.failure != nil, !store.launchingRuntime { DesktopOnboardingFailureStep(inline: true) }
            DesktopSignInStep(intent: $accountIntent, draft: $accountDraft)
        case .preparing: DesktopPreparingStep()
        case .waiting: DesktopWaitingStep()
        case .verifying:
            DesktopChecklistRow(kind: .working, title: "Checking that your library is protected…")
            DesktopAfterHelpDelay { DesktopSetupSettingsLink() }
        case .keyMissing: DesktopMissingKeyStep()
        case .error: DesktopOnboardingErrorStep()
        }
    }

    private var showsProgress: Bool {
        store.busy && store.launchingRuntime && ![.preparing, .account, .question, .settingUp, .connecting, .startupRepair, .waiting, .verifying].contains(current)
    }
}

/// Startup's current step in plain words, with a bar while files are being counted.
struct StartupProgress: View {
    let step: DesktopStartupStep?

    var body: some View {
        let label = step?.description ?? "Opening Omnesis…"
        if case .checkingFiles(let checked, let total)? = step, total > 0 {
            ProgressView(value: Double(checked), total: Double(total)) { Text(label) }
                .accessibilityIdentifier("onboarding-startup-progress")
        } else {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                DesktopActivityIndicator()
                Text(label).foregroundStyle(DesktopTheme.secondary)
            }.accessibilityElement(children: .combine).accessibilityIdentifier("onboarding-startup-progress")
        }
    }
}
