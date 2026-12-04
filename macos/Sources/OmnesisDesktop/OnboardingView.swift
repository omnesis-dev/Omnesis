// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
import SwiftUI

struct DesktopOnboardingView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.openSettings) private var openSettings
    @State private var showNewLibrary = false
    @State private var accountIntent = DesktopAccountIntent.existing
    @State private var invitation = ""
    @State private var termsAccepted = false
    var body: some View {
        VStack(spacing: 0) {
            GeometryReader { geometry in
                ScrollView {
                    VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                        DesktopBrandMark(size: 48)
                        Text(pageTitle).font(DesktopDesignTokens.Typography.display).accessibilityAddTraits(.isHeader)
                            .accessibilityIdentifier("onboarding-page-title")
                        if let progress = store.accountProgress {
                            // The step under way in the browser replaces the form that started it.
                            DesktopAccountProgressView(progress: progress)
                        } else if let interaction = store.interaction {
                            RuntimeInteractionView(interaction: interaction, inline: true)
                        } else if store.backgroundStartupBlock == .ownerMismatch || store.backgroundStartupBlock == .originRequired {
                            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                                Text("Review app recovery").font(DesktopDesignTokens.Typography.section).accessibilityAddTraits(.isHeader)
                                Text(
                                    "Omnesis is finishing an app or library change. Review recovery before starting collection from this copy. Your existing library is kept."
                                )
                                .foregroundStyle(DesktopTheme.secondary)
                                Button("Review recovery") { store.settingsTab = "updates"
                                    openSettings()
                                }
                                .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("background-review-recovery")
                                Button("Retry background connection") { store.start() }.buttonStyle(DesktopButtonStyle())
                            }
                        } else if store.startupRepairRequired {
                            DesktopStartupRepairView(flow: store.automaticStartup, retry: { store.start() })
                        } else {
                            Group {
                                switch store.state.phase {
                                case .welcome, .chooseHome:
                                    // Choosing to create a library moves on to where it lives; Back returns to the choice.
                                    let creating = store.state.phase == .welcome && showNewLibrary
                                    if creating {
                                        Button("Back") { showNewLibrary = false }.buttonStyle(DesktopButtonStyle())
                                            .accessibilityIdentifier("onboarding-back")
                                    } else {
                                        Text(
                                            "Omnesis brings your information together in a private library. Sign in to find an Omnesis library you already keep on another computer, or start one here."
                                        )
                                        .foregroundStyle(DesktopTheme.secondary)
                                        Text(
                                            "When you connect to another computer, macOS may ask for Local Network access so Omnesis can find your library nearby. You can review this access later in Settings."
                                        ).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                                        HStack(spacing: DesktopDesignTokens.Space.medium) {
                                            Button("Find my library") {
                                                accountIntent = .existing
                                                store.command("connect", params: accountIntent.parameters(invite: "", termsAccepted: false))
                                            }.buttonStyle(DesktopButtonStyle(primary: true))
                                                .accessibilityIdentifier("find-library")
                                            if store.state.phase == .welcome {
                                                Button("Create a new library") {
                                                    accountIntent = .create
                                                    showNewLibrary = true
                                                }.buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("create-library")
                                            }
                                        }
                                    }
                                    if store.state.phase == .chooseHome || creating {
                                        GroupBox {
                                            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                                                Label("Keep your library on this Mac?", systemImage: "desktopcomputer")
                                                    .font(DesktopDesignTokens.Typography.body.weight(.medium))
                                                Text(
                                                    "A desktop Mac you leave powered on, such as a Mac mini, is a good home for your library. This Mac must stay awake and start Omnesis when you sign in. Setup will guide and verify those required settings. Your other devices use this Mac to search and ask questions. Moving your library to another computer is not available yet."
                                                )
                                                .fixedSize(horizontal: false, vertical: true)
                                                .accessibilityIdentifier("home-location-warning")
                                                DesktopMacServerTip(compact: true)
                                                if let free = availableStorage {
                                                    Text("\(free) available on this Mac").font(DesktopDesignTokens.Typography.secondary)
                                                        .foregroundStyle(DesktopTheme.secondary)
                                                }
                                                Button("Use this Mac") {
                                                    store.command(
                                                        "prepare",
                                                        params: [
                                                            "mode": .string("home"),
                                                            "name": .string(Host.current().localizedName ?? "My Mac"),
                                                        ]
                                                    )
                                                }.buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                                                    .accessibilityIdentifier("use-this-mac")
                                                Button("I’ll set up another computer first") { store.command(
                                                    "prepare",
                                                    params: ["mode": .string("joined")]
                                                )
                                                }
                                            }.padding(DesktopDesignTokens.Space.medium).frame(maxWidth: .infinity, alignment: .leading)
                                        }
                                    }
                                case .accountRequired:
                                    Text(
                                        "An Omnesis account connects your devices securely, at home and away. Your private library stays on the computer where you keep it."
                                    )
                                    Picker("Omnesis account", selection: $accountIntent) {
                                        Text("I have an account").tag(DesktopAccountIntent.existing)
                                        Text("Create an account").tag(DesktopAccountIntent.create)
                                    }.pickerStyle(.segmented)
                                    if accountIntent == .create, store.state.signup?.policy != "open" {
                                        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                                            Text("Invitation code (if required)")
                                                .font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                                                .accessibilityIdentifier("invitation-code-label")
                                            TextField("Invitation code (if required)", text: $invitation)
                                                .textFieldStyle(.roundedBorder)
                                                // A copied link often carries a line break, which would scroll the
                                                // one-line field past the link and leave it looking empty.
                                                .onChange(of: invitation) {
                                                    let trimmed = invitation.trimmingCharacters(in: .whitespacesAndNewlines)
                                                    if trimmed != invitation { invitation = trimmed }
                                                }
                                                .accessibilityIdentifier("invitation-code")
                                        }
                                        Text("New accounts may need an invitation. You can paste either the invitation link or its code.")
                                            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                                    }
                                    Text(
                                        "A certificate authority issues the certificate for your private address, so your devices can verify this Mac when they connect."
                                    )
                                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                                    Toggle("I accept the certificate authority’s terms for my secure address", isOn: $termsAccepted)
                                        .disabled(store.state.signup?.readableTermsURL == nil)
                                        .accessibilityIdentifier("account-terms")
                                    HStack {
                                        if let terms = store.state.signup?.readableTermsURL {
                                            Link("Certificate authority terms", destination: terms).desktopTextLink()
                                        }
                                        Link("Privacy policy", destination: URL(string: "https://omnesis.dev/privacy")!).desktopTextLink()
                                    }.font(DesktopDesignTokens.Typography.secondary)
                                    if store.state.signup?.readableTermsURL == nil {
                                        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                                            Label("Read the terms before continuing", systemImage: "exclamationmark.triangle")
                                                .font(DesktopDesignTokens.Typography.body.weight(.medium))
                                                .foregroundStyle(DesktopTheme.warning)
                                            Text(
                                                "The certificate authority’s terms could not be loaded. Check your internet connection and try again. Sign-in stays paused until you can read them."
                                            )
                                            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                                            .fixedSize(horizontal: false, vertical: true)
                                            .accessibilityIdentifier("account-terms-unavailable-explanation")
                                            Button("Load terms again") { store.command("status") }
                                        }.padding(DesktopDesignTokens.Space.medium).background(
                                            DesktopTheme.surface,
                                            in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)
                                        )
                                    }
                                    Button(accountIntent == .create ? "Create my Omnesis account" : "Sign in to my Omnesis account") {
                                        store.command(
                                            "connect",
                                            params: accountIntent.parameters(invite: invitation, termsAccepted: termsAccepted)
                                        )
                                    }.buttonStyle(DesktopButtonStyle(primary: true))
                                        .disabled(!termsAccepted || store.state.signup?.readableTermsURL == nil)
                                        .accessibilityIdentifier("connect-account")
                                    Text("Your browser opens for this. Omnesis moves on by itself once you’re done there.")
                                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                                case .preparing:
                                    if let connected = store.accountConnected { DesktopAccountConnectedNote(progress: connected) }
                                    if let model = store.state.searchModel, let downloaded = model.downloadedBytes,
                                       let total = model.totalBytes,
                                       total > 0 {
                                        ProgressView(value: Double(min(downloaded, total)), total: Double(total))
                                        Text(
                                            "Downloaded \(ByteCountFormatter.string(fromByteCount: downloaded, countStyle: .file)) of \(ByteCountFormatter.string(fromByteCount: total, countStyle: .file))"
                                        )
                                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                                    } else { ProgressView().controlSize(.large) }
                                    Text(
                                        "Omnesis is downloading what it needs to search your library on this Mac. You can keep this window open to follow along."
                                    )
                                case .waiting:
                                    if store.state.retired == true {
                                        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                                            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                                                Text("Omnesis is stopped on this Mac")
                                                    .font(DesktopDesignTokens.Typography.body.weight(.medium))
                                                    .accessibilityIdentifier("waiting-retired-summary")
                                                Text(store.state
                                                    .message ?? "Your removal choice is kept. Omnesis will not start in the background.")
                                                    .foregroundStyle(DesktopTheme.secondary)
                                            }
                                            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                                                Button("Review removal") {
                                                    store.removalPlan = nil
                                                    store.removalOutcome = nil
                                                    store.presentRemoval = true
                                                }
                                                if store.state.retirement?.mode == "keep-data",
                                                   store.state.retirement?.phase == "complete" {
                                                    Button("Set up Omnesis again") { store.command("connect") }
                                                        .buttonStyle(DesktopButtonStyle(primary: true))
                                                }
                                            }
                                        }
                                    } else if store.state.waitingForLocalLibrary {
                                        ProgressView("Starting your library on this Mac…")
                                        Text(
                                            "Keep Omnesis open while your library starts. If it does not connect, check again or reopen the app. Your saved library stays on this Mac."
                                        )
                                        .foregroundStyle(DesktopTheme.secondary)
                                        Button("Check this Mac’s library") { store.command("connect") }
                                            .buttonStyle(DesktopButtonStyle(primary: true))
                                    } else {
                                        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                                            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                                                Text("Your library is not connected yet")
                                                    .font(DesktopDesignTokens.Typography.body.weight(.medium))
                                                    .accessibilityIdentifier("waiting-disconnected-summary")
                                                Text(
                                                    "Start Omnesis on the computer that keeps your library. If it has not been set up yet, start there first."
                                                )
                                                .foregroundStyle(DesktopTheme.secondary)
                                            }
                                            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                                                Button("Look again") { store.command("connect") }
                                                    .buttonStyle(DesktopButtonStyle(primary: true))
                                                if store.state.canChangeUnpreparedChoice {
                                                    Button("Change setup choice") { store.command("status") }
                                                }
                                            }
                                        }
                                    }
                                case .ready:
                                    ProgressView("Verifying your protected library…")
                                case .error:
                                    Text(store.state.message.flatMap { message in
                                        message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : message
                                    } ?? "Omnesis could not finish this step. Try again to check the current status.")
                                        .foregroundStyle(DesktopTheme.secondary)
                                        .textSelection(.enabled)
                                        .accessibilityIdentifier("onboarding-error-explanation")
                                    if let connected = store.accountConnected { DesktopAccountConnectedNote(progress: connected) }
                                    if store.state.searchModel?.state == "needs-download" {
                                        Button("Install search") { store.command("prepare", params: ["mode": .string("home")]) }
                                            .buttonStyle(DesktopButtonStyle(primary: true))
                                            .accessibilityIdentifier("onboarding-error-retry")
                                    } else {
                                        Button("Try again") { store.command("status") }.buttonStyle(DesktopButtonStyle(primary: true))
                                            .accessibilityIdentifier("onboarding-error-retry")
                                    }
                                }
                            }.disabled(store.busy)
                        }
                        if store.accountProgress == nil, store.state.phase != .error, let message = store.state
                            .message { Text(message).foregroundStyle(DesktopTheme.secondary).textSelection(.enabled) }
                        if store.busy, store.state.phase != .preparing, store.accountProgress == nil, store.interaction == nil {
                            if store.launchingRuntime { StartupProgress(step: store.startupStep) } else { ProgressView("Working…") }
                        }
                    }.frame(maxWidth: DesktopDesignTokens.Layout.formWidth, alignment: .leading)
                        .padding(DesktopDesignTokens.Layout.wideMargin).frame(maxWidth: .infinity)
                        .frame(minHeight: geometry.size.height)
                }.disabled(store.startupCancelled)
            }
            if store.launchingRuntime {
                Button(store.cancellingStartup ? "Cancelling…" : "Cancel") {
                    Task { await store.cancelStartup() }
                }.disabled(store.cancellingStartup).padding(.bottom, DesktopDesignTokens.Space.section)
            }
        }.onChange(of: store.state.signup?.readableTermsURL) { termsAccepted = false }
            .omnesisTheme()
    }

    private var pageTitle: String {
        guard let progress = store.accountProgress else { return store.state.statusLabel }
        if progress.finished { return "You’re connected" }
        return progress.intent == .find ? "Sign in to find your library" : "Connect your Omnesis account"
    }

    private var availableStorage: String? {
        guard let values = try? FileManager.default.homeDirectoryForCurrentUser
            .resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]),
            let bytes = values.volumeAvailableCapacityForImportantUsage else { return nil }
        return ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

struct RuntimeInteractionView: View {
    @Environment(DesktopStore.self) private var store
    let interaction: RuntimeInteraction
    /// On the setup screen itself rather than in a sheet over it.
    var inline = false
    @State private var promptHeight: CGFloat?
    /// Comparison prompts also keep their safety instruction and approval action visible.
    private var maximumPromptHeight: CGFloat {
        interaction.kind == "compareCode" ? 240 : 320
    }

    var body: some View {
        if inline {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.large) {
                Text(title).font(DesktopDesignTokens.Typography.section).accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("runtime-prompt-title")
                promptContent
                comparison
                Button("Cancel") { store.cancelInteraction(interaction.id) }
                    .accessibilityIdentifier("runtime-prompt-cancel")
            }
        } else {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.large) {
                Text(title).font(DesktopDesignTokens.Typography.pageTitle).accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("runtime-prompt-title")
                ScrollView {
                    promptContent.frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                        .background(GeometryReader { geometry in
                            Color.clear.preference(key: RuntimePromptHeight.self, value: geometry.size.height)
                        })
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(height: min(promptHeight ?? maximumPromptHeight, maximumPromptHeight))
                .onPreferenceChange(RuntimePromptHeight.self) { height in
                    if let height, height.isFinite, height >= 0 { promptHeight = height }
                }
                .accessibilityIdentifier("runtime-prompt-content")
                comparison
                HStack {
                    Button("Cancel") { store.cancelInteraction(interaction.id) }.keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("runtime-prompt-cancel")
                    Spacer()
                }
            }.padding(DesktopDesignTokens.Space.section).frame(width: 480).fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private var comparison: some View {
        if interaction.kind == "compareCode" {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                if let code = interaction.code {
                    Text(code).font(.largeTitle.monospaced()).textSelection(.enabled).accessibilityIdentifier("comparison-code")
                }
                Text("Only approve if the same code is shown on your other device.")
                Button("The codes match") { store.respond("approve", interactionID: interaction.id) }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("runtime-prompt-approve")
            }
        }
    }

    private var promptContent: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.large) {
            if let message = interaction.message { Text(message).accessibilityIdentifier("runtime-prompt-message") }
            ForEach(interaction.choices ?? []) { choice in
                Button(choice.name) { store.respond(choice.id, interactionID: interaction.id) }.buttonStyle(.bordered)
                    .accessibilityIdentifier("runtime-prompt-choice-" + choice.id)
            }
        }
    }

    private var title: String {
        switch interaction.kind {
        case "chooseGateway": "Choose your library"
        case "compareCode": "Confirm this is your device"
        default: "Omnesis needs your answer"
        }
    }
}

/// Connecting an account, one step at a time: what is done, what is happening now, and what is
/// left. Each step moves on by itself once the browser part is finished.
struct DesktopAccountProgressView: View {
    @Environment(DesktopStore.self) private var store
    let progress: DesktopAccountProgress
    @State private var copiedCode: String?

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                ForEach(progress.steps) { step in
                    HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
                        stepMark(step.state).frame(width: 20)
                        Text(step.title)
                            .font(step.state == .current ? DesktopDesignTokens.Typography.body.weight(.semibold) : DesktopDesignTokens
                                .Typography.body)
                            .foregroundStyle(step.state == .upcoming ? DesktopTheme.secondary : DesktopTheme.ink)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(accessibilityState(step.state))
                    .accessibilityIdentifier("account-step-" + step.id)
                }
            }
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                Text(progress.detail).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("account-step-detail")
                if progress.waitsOnBrowser {
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        ProgressView().controlSize(.small)
                        Text("Waiting for you in your browser…").foregroundStyle(DesktopTheme.secondary)
                    }
                    Button("Open the page again") { store.reopenAccountPage() }
                        .buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("account-step-reopen")
                } else if !progress.finished {
                    ProgressView().controlSize(.small)
                } else if store.busy {
                    ProgressView("Getting search ready on this Mac…").controlSize(.small)
                }
            }
            if case .signIn(_, let code?, let other?) = progress.stage {
                otherDevice(code: code, url: other)
            }
            if !progress.finished {
                Button("Cancel") { store.cancelAccountConnection() }.accessibilityIdentifier("account-step-cancel")
            }
        }
    }

    private func otherDevice(code: String, url: URL) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            Text("Signing in on another device instead?").font(DesktopDesignTokens.Typography.body.weight(.medium))
            Text("Go to \(Self.display(url)) on that device and enter this code:")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .textSelection(.enabled)
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Text(code).font(.title2.monospaced()).textSelection(.enabled).accessibilityIdentifier("account-step-code")
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(code, forType: .string)
                    copiedCode = code
                } label: {
                    Label(copiedCode == code ? "Copied" : "Copy code", systemImage: copiedCode == code ? "checkmark" : "doc.on.doc")
                }
                .help("Copy the code to the clipboard")
                .accessibilityIdentifier("account-step-copy-code")
            }
        }
        .padding(DesktopDesignTokens.Space.medium)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
    }

    @ViewBuilder private func stepMark(_ state: DesktopAccountProgress.StepState) -> some View {
        switch state {
        case .done: Image(systemName: "checkmark.circle.fill").foregroundStyle(DesktopTheme.success)
        case .current: Image(systemName: "arrow.right.circle.fill").foregroundStyle(DesktopTheme.accent)
        case .upcoming: Image(systemName: "circle").foregroundStyle(DesktopTheme.decorative)
        }
    }

    private func accessibilityState(_ state: DesktopAccountProgress.StepState) -> String {
        switch state {
        case .done: "Done"
        case .current: "In progress"
        case .upcoming: "Not started"
        }
    }

    /// An address as a person types it: host and path, without the scheme.
    static func display(_ url: URL) -> String {
        let host = url.host ?? url.absoluteString
        return url.path.isEmpty || url.path == "/" ? host : host + url.path
    }
}

/// Confirms a finished account connection on the screens that follow it.
struct DesktopAccountConnectedNote: View {
    static let title = "Connected to your Omnesis account"
    let progress: DesktopAccountProgress

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(DesktopTheme.success).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                Text(Self.title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                Text(progress.detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(Self.title). \(progress.detail)"))
        .accessibilityIdentifier("account-connected")
    }
}

private struct RuntimePromptHeight: PreferenceKey {
    static let defaultValue: CGFloat? = nil
    static func reduce(value: inout CGFloat?, nextValue: () -> CGFloat?) {
        guard let next = nextValue() else { return }
        value = value.map { max($0, next) } ?? next
    }
}

struct DesktopSetupChecklist: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.openSettings) private var openSettings
    @State private var health = DesktopSourceHealthMonitor()
    @State private var model: ModelDisplay?
    @State private var assistantStatus = DesktopAssistantConnections()
    @Environment(\.scenePhase) private var scenePhase
    var presentSettings: (() -> Void)?
    var loadStatus = true
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                    Text("Set up Omnesis").font(DesktopDesignTokens.Typography.pageTitle).accessibilityAddTraits(.isHeader)
                    Text("Complete the required checks, then choose the information you want to find. Optional connections can wait.")
                        .foregroundStyle(DesktopTheme.secondary)
                }
                if let connected = store.accountConnected { DesktopAccountConnectedNote(progress: connected) }
                if !store.requiredSetupReady {
                    HStack(spacing: DesktopDesignTokens.Space.medium) {
                        Image(systemName: store.state.canOpenLibrary ? "checkmark.shield.fill" : "clock")
                            .foregroundStyle(store.state.canOpenLibrary ? DesktopTheme.success : DesktopTheme.secondary)
                        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                            Text(store.state.canOpenLibrary ? "Your library is connected" : "Checking your library")
                                .font(DesktopDesignTokens.Typography.body.weight(.medium))
                            Text(store.state.encrypted == true
                                ?
                                (store.state
                                    .mode == "joined" ? "This Mac and your library use encrypted storage" : "Encrypted storage on this Mac")
                                : "Checking your library’s protection")
                                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        }
                    }
                }
                DesktopSetupReadinessView()
                GroupBox {
                    VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                        Text("Your information").font(DesktopDesignTokens.Typography.section).accessibilityAddTraits(.isHeader)
                        Text(sourceSummary).foregroundStyle(DesktopTheme.secondary)
                        Button(store.sources.isEmpty ? "Add your first source" : "Review your sources") { store.destination = .sources }
                            .buttonStyle(DesktopButtonStyle(primary: !store.requiredSetupNeedsAction))
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
                GroupBox {
                    VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                        Label("Access on this Mac", systemImage: "lock.shield").font(DesktopDesignTokens.Typography.section)
                            .accessibilityAddTraits(.isHeader)
                        Text(
                            "Choose the information this Mac may collect. Omnesis checks only the access needed for those sources; search and answers from a library elsewhere do not require broad local permissions."
                        )
                        .foregroundStyle(DesktopTheme.secondary)
                        Button("Review collection access") { store.accessFocus = nil
                            store.presentAccess = true
                        }
                        .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("setup-collection-access")
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.large) {
                    Text("More ways to use your library").font(DesktopDesignTokens.Typography.section).accessibilityAddTraits(.isHeader)
                    optionalStep("Answers in this app", detail: modelSummary, symbol: "sparkles", action: "Set up answers") {
                        store.settingsTab = "ai"
                        if let presentSettings { presentSettings() } else { openSettings() }
                    }
                    Divider()
                    optionalStep("Your phone", detail: phoneSummary, symbol: "iphone", action: "Connect a phone") {
                        store.destination = .devices
                    }
                    Divider()
                    optionalStep(
                        "Use Omnesis in an assistant",
                        detail: assistantStatus.checking ? "Checking assistant connections…" : assistantStatus.progress.text,
                        symbol: "link",
                        action: "Open assistants"
                    ) { store.destination = .assistants }
                }
            }.padding(DesktopDesignTokens.Layout.wideMargin).frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
                .frame(maxWidth: .infinity)
        }.navigationTitle("Setup").omnesisTheme()
            .task(id: store.apiContext?.id) { if loadStatus { await assistantStatus.observe(store.apiContext) } }
            .onChange(of: scenePhase) { if scenePhase == .active { store.apiContext?.run { scope in
                await assistantStatus.refresh(context: scope)
            } } }
            .task(id: DesktopModelObservation(api: store.api.map(ObjectIdentifier.init), revision: store.modelConfigurationRevision)) {
                guard loadStatus, let api = store.api else { return }
                async let modelCheck: Void = checkModel(api)
                await health.observe(api: api)
                await modelCheck
            }
    }

    private var sourceSummary: String {
        guard !store.sources.isEmpty else { return "Connect an account or a folder. Your originals stay where they are." }
        guard health.failure == nil else { return "Collection status could not be refreshed. Open Sources to check your connection." }
        guard health.loaded else { return "Checking collection status…" }
        let active = store.sources.filter { $0.enabled && !DesktopSourceActionPolicy(source: $0, devices: store.devices).historical }
        guard !active.isEmpty else { return "Your saved sources are paused or no longer collecting. Open Sources to review them." }
        let statuses = active.compactMap { health.statuses[$0.id] }
        let reports = statuses.flatMap { report in
            if let members = report.members, !members.isEmpty { return members }
            return [report]
        }
        if reports.contains(where: \.needsAttention) { return "Some sources need your attention. Open Sources to see what to do next." }
        if reports
            .contains(where: { $0.state == "syncing" }) { return "Your information is being collected. You can follow progress in Sources."
        }
        let complete = statuses.filter { status in
            let members = status.members.flatMap { $0.isEmpty ? nil : $0 } ?? [status]
            return members.allSatisfy { $0.state == "synced" || $0.state == "completed" }
        }.count
        if complete == active.count { return "Your enabled sources finished their last collection. Open Sources to review them." }
        if complete >
            0 { return "\(complete) of \(active.count) enabled sources finished their last collection. Check Sources for the others." }
        if !reports.isEmpty,
           reports.allSatisfy({ $0.state == "idle" }) { return "Waiting for the first collection. Open Sources to check progress." }
        return "Open Sources to check collection progress for your enabled sources."
    }

    private var modelSummary: String {
        guard let model else { return "Choose an AI provider for questions and answers. Search works without one." }
        if model.configured, model.available { return "Ready · \(model.providerLabel) · \(model.modelName)" }
        if model.configured { return "Your selected model needs attention. Review its connection in Settings." }
        return "No model is in use. Choose a provider when you want to ask questions."
    }

    private var phoneSummary: String {
        let phones = store.devices.filter { ($0.revokedAt == nil || $0.needsPairing == true) && ["ios", "android"].contains($0.kind) }
        if phones
            .contains(where: { $0.needsPairing == true }) {
            return "A phone needs pairing again. Open Devices to repair its existing connection."
        }
        if phones.contains(where: { $0.online == true }) { return "A phone is connected to your library." }
        if !phones.isEmpty { return "A phone is paired. It is not connected right now." }
        return "Take your library with you and connect information from your phone."
    }

    private func checkModel(_ api: DesktopAPI) async {
        model = nil
        do {
            let observed: ModelDisplay = try await api.request("GET", "agent/model")
            guard !Task.isCancelled, store.api === api else { return }
            model = observed
        } catch { if !Task.isCancelled { model = nil } }
    }

    private func optionalStep(_ title: String, detail: String, symbol: String, action: String, perform: @escaping () -> Void) -> some View {
        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.regular) {
            Image(systemName: symbol).font(.system(size: DesktopDesignTokens.Icon.prominent)).foregroundStyle(DesktopTheme.secondary)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                HStack { Text(title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                    Text("Optional").font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                }
                Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                Button(action, action: perform).accessibilityIdentifier(title == "Answers in this app" ? "setup-models" : "setup-" + symbol)
            }
            Spacer(minLength: 0)
        }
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
            ProgressView(label).accessibilityIdentifier("onboarding-startup-progress")
        }
    }
}
