// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

struct DesktopRestoreBackupView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State var flow: DesktopRestoreBackupFlow
    var atRoot = false
    @State private var confirmedHome = false
    @State private var confirmApply = false
    @State private var confirmRecovery = false
    @State private var accountIntent = DesktopAccountIntent.existing
    @State private var draft = DesktopAccountDraft()

    private var termsAccepted: Bool {
        draft.accepts(flow.signup?.readableTermsURL)
    }

    var body: some View {
        @Bindable var flow = flow
        @Bindable var store = store
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                    DesktopPageHeader(title: title) { EmptyView() }
                    if let error = flow.error { DesktopStatusCard(kind: .failed, title: error).accessibilityIdentifier("restore-error") }
                    content
                    if let progress = flow.progress, !showsWork, signingIn == nil { DesktopActivityIndicator(progress) }
                }
                .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
                .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
                .padding(.vertical, DesktopDesignTokens.Space.section)
                .frame(maxWidth: .infinity)
            }
            footer
                .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth)
                .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
                .padding(.vertical, DesktopDesignTokens.Space.regular)
                .frame(maxWidth: .infinity)
        }
        .background(DesktopTheme.canvas)
        .navigationTitle("Restore a backup")
        .interactiveDismissDisabled(flow.busy || flow.cancelling)
        .task { flow.observeAccountContext(store.state)
            if flow.status == nil {
                if store.state.mode == "home" { flow.begin() }
                else { flow.refreshRecovery() }
            }
        }
        .onChange(of: store.state) { flow.observeAccountContext(store.state) }
        .onDisappear {
            // The root now owns the operation during a library transition.
            if !atRoot, store.activeRestore !== flow { Task { await flow.cancel() } }
        }
        .desktopPage(item: $store.questionOnPage) { RuntimeInteractionView(interaction: $0).environment(store) }
        .confirmationDialog("Replace the library on this Mac?", isPresented: $confirmApply) {
            Button("Replace Library", role: .destructive) { flow.apply() }
        } message: {
            Text(
                "The backup you reviewed takes its place. Omnesis keeps a protected copy of the current library first, "
                    + "and pauses automatic deletion, sources and watches until you review them. Omnesis stays stopped until you start it."
            )
        }
        .confirmationDialog("Go back to your previous library?", isPresented: $confirmRecovery) {
            Button("Go Back", role: .destructive) { flow.recoverPreviousLibrary() }
        } message: {
            Text(
                "Omnesis uses the protected copy it made. Anything the restore changed is replaced. Omnesis stays stopped until you start it."
            )
        }
    }

    // MARK: Where the restore stands

    /// A backup, or the library from before, is in place and has not been started.
    private var needsStart: Bool {
        store.state.mode != "joined" && flow.outcome != nil && !flow.startupVerified
    }

    /// A restore from before this page, left between the two libraries.
    private var interrupted: DesktopRestoreStatus? {
        guard flow.outcome == nil, !flow.startupVerified, let status = flow.status,
              status.status == .pending || status.status == .recoveryRequired else { return nil }
        return status
    }

    /// The account sign-in this restore waits for, step by step.
    private var signingIn: DesktopAccountProgress? {
        flow.busy ? store.accountProgress : nil
    }

    /// A card says what is being done, so no line under the page repeats it.
    private var showsWork: Bool {
        !flow.cancelling && (needsStart || (interrupted == nil && flow.needsRecoveryAttention))
    }

    private var title: String {
        guard store.state.mode != "joined", flow.startupVerified else { return "Restore a backup" }
        return flow.outcome?.status == .rolledBack ? "Your previous library is running" : "Your backup is restored"
    }

    @ViewBuilder private var content: some View {
        @Bindable var flow = flow
        if store.state.mode == "joined" {
            DesktopStatusCard(
                kind: .off, title: "Your library is kept on \(store.state.homeName ?? "another computer")",
                message: "Open Omnesis there to restore a backup."
            )
        } else if let progress = signingIn {
            DesktopAccountProgressView(progress: progress, offersCancel: false)
        } else if flow.startupVerified {
            DesktopRecordingReviewScope(afterRestore: true) { restoredLibrary(recordingReview: $0) }
        } else if let outcome = flow.outcome {
            inPlace(outcome)
        } else if let interrupted {
            DesktopStatusCard(
                kind: .attention, title: "An earlier restore isn’t finished",
                message: interrupted.status == .pending
                    ? "Omnesis keeps your library stopped until you start it, or go back to the library you had before."
                    : "Omnesis keeps your library stopped until you go back to the one you had before."
            )
            if interrupted.status == .pending { goBackLink }
            recoveryChecks
        } else if flow.needsRecoveryAttention {
            if flow.busy {
                DesktopStatusCard(
                    kind: .working, title: flow.applying ? "Replacing your library" : "Checking your library",
                    message: flow.applying
                        ? "Keep Omnesis open. A recovery copy of your current library is made first." : "Keep Omnesis open."
                )
            } else {
                DesktopStatusCard(
                    kind: .attention, title: "Omnesis doesn’t know yet whether the backup was applied",
                    message: "Check before you choose the backup again."
                ) {
                    Button("Check") { flow.refreshRecovery() }.buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("restore-check")
                }
            }
        } else if flow.requiresAccount {
            account(
                "Connect your Omnesis account first",
                "Omnesis links the library on this Mac to your account, then comes back here for your backup."
            )
        } else if let preview = flow.preview {
            if preview.needsRecoveryCode {
                DesktopRestoreRecoveryInput(
                    code: $flow.recoveryCode, envelope: $flow.recoveryEnvelope, includesFile: preview.hasRecoveryEnvelope
                )
            } else {
                review(preview)
            }
        } else if let slot = flow.slot, slot.selectable {
            DesktopRestoreSelectionView(selected: flow.selected) { flow.select($0) }.disabled(flow.busy)
            if flow.imported {
                Button("Review This Backup Again") { flow.unlockOrReview() }.disabled(flow.busy)
            }
        } else if store.state.mode == "home" {
            if flow.error == nil { DesktopLoadingRows(count: 2) }
        } else {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                Text(
                    "Your restored library will live on this Mac. Your other devices can use it only while this Mac is on and awake, so choose one that stays at home."
                )
                Text(
                    "Stop Omnesis on any other computer that keeps this library. You may need to connect your devices again."
                )
                .foregroundStyle(DesktopTheme.secondary)
                Toggle("Keep the restored library on this Mac", isOn: $confirmedHome).disabled(flow.busy)
                    .toggleStyle(.desktopCheckbox).accessibilityIdentifier("restore-home")
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: The way out and the way on

    private var footer: some View {
        HStack {
            if !flow.startupVerified {
                Button(flow.busy ? "Cancel" : needsStart || interrupted != nil ? "Finish Later" : "Close") {
                    let wasRunning = flow.busy
                    Task { await flow.cancel()
                        if !flow.busy, !flow.cancelling, !wasRunning || !flow.needsRecoveryAttention { close() }
                    }
                }.disabled(flow.cancelling).accessibilityIdentifier("restore-close")
            }
            Spacer()
            if flow.preview != nil, flow.outcome == nil, interrupted == nil, !flow.needsRecoveryAttention, !flow.requiresAccount,
               store.state.mode != "joined", !flow.busy, !flow.cancelling {
                Button("Choose Another File") { flow.chooseAnother() }.buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("restore-another")
            }
            wayOn.buttonStyle(DesktopButtonStyle(primary: true)).disabled(flow.busy || flow.cancelling)
        }
    }

    /// The next step stands under the page, so a long review never hides it.
    @ViewBuilder private var wayOn: some View {
        if store.state.mode == "joined" {
            EmptyView()
        } else if flow.startupVerified {
            Button("Open My Library") { close() }.accessibilityIdentifier("restore-done")
        } else if needsStart {
            // Starting the library is a separate choice.
            Button("Start Omnesis and Finish") { flow.startAndVerify(params: accountParameters) }
                .disabled(flow.requiresAccount && !canConnect)
                .accessibilityIdentifier("restore-start-and-verify")
        } else if let interrupted {
            if interrupted.status == .pending {
                Button("Start Omnesis") { flow.startAndVerify() }.accessibilityIdentifier("restore-start")
            } else if interrupted.recoveryOperation != nil {
                Button(Self.goBack) { confirmRecovery = true }.accessibilityIdentifier("restore-go-back")
            }
        } else if flow.needsRecoveryAttention {
            EmptyView()
        } else if flow.requiresAccount {
            Button("Connect My Account") { flow.connectAccount(params: accountParameters) }
                .disabled(!canConnect).accessibilityIdentifier("restore-connect-account")
        } else if let preview = flow.preview {
            if preview.needsRecoveryCode {
                Button("Open Backup") { flow.unlockOrReview() }
                    .disabled(
                        flow.recoveryCode.isEmpty || flow.recoveryCode.count > 512 ||
                            (!preview.hasRecoveryEnvelope && flow.recoveryEnvelope == nil)
                    )
                    .accessibilityIdentifier("restore-unlock")
            } else {
                Button("Replace My Library…") { confirmApply = true }.disabled(!flow.canApply)
                    .accessibilityIdentifier("restore-apply")
            }
        } else if flow.slot?.selectable != true {
            if store.state.mode == "home" {
                if flow.error != nil { Button("Try Again") { flow.begin() }.accessibilityIdentifier("restore-begin") }
            } else {
                Button("Continue") { flow.prepareHome(name: Host.current().localizedName ?? "My Mac") }
                    .disabled(!confirmedHome).accessibilityIdentifier("restore-prepare")
            }
        }
    }

    private static let goBack = "Go Back to My Previous Library…"

    /// Beside the way on, going back is the quieter choice.
    @ViewBuilder private var goBackLink: some View {
        if flow.status?.recoveryOperation != nil {
            Button(Self.goBack) { confirmRecovery = true }
                .buttonStyle(.link).foregroundStyle(DesktopTheme.accent).disabled(flow.busy)
                .accessibilityIdentifier("restore-go-back")
        }
    }

    // MARK: Steps

    @ViewBuilder private func inPlace(_ outcome: DesktopRestoreOutcome) -> some View {
        if flow.busy {
            DesktopStatusCard(
                kind: .working, title: "Working on your library", message: "Keep Omnesis open. This can take a few minutes."
            )
        } else {
            DesktopStatusCard(
                kind: .paused,
                title: outcome.status == .committed ? "Your backup is in place" : "Your previous library is back in place",
                message: "Start Omnesis so it can check that the library opens and is encrypted."
            )
        }
        if flow.requiresAccount {
            account(
                "Connect your account to finish the restore",
                "Your account is connected before the library starts. The restore is finished once Omnesis has checked that the library opens."
            )
        }
        if outcome.recoveryCopyRetained {
            Text("A protected copy of the library you had before is kept.").foregroundStyle(DesktopTheme.secondary)
        }
        if outcome.status == .committed {
            DesktopSection(title: "Paused until you review it") {
                DesktopFactsCard(items: [
                    ("Sources", (outcome.sourcesPaused ?? 0).formatted()), ("Watches", (outcome.watchesPaused ?? 0).formatted()),
                    ("Automatic deletion", "Paused"), ("Models", "Paused"),
                ]) {
                    Text("Your model connections are kept. Choose what each is used for in Settings.")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
            }
        }
        if let review = flow.status?.review { DesktopRestoreReviewView(review: review) }
        goBackLink
        recoveryChecks
    }

    /// The recovery state changes outside this page; it is read again while the page is shown.
    private var recoveryChecks: some View {
        Color.clear.frame(width: 0, height: 0).accessibilityHidden(true)
            .task {
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(10))
                    if !Task.isCancelled, !flow.busy { flow.refreshRecovery() }
                }
            }
    }

    private var canConnect: Bool {
        termsAccepted && flow.signup?.readableTermsURL != nil
    }

    private func close() {
        if atRoot {
            if store.activeRestore === flow { store.activeRestore = nil }
        } else { dismiss() }
    }

    private var accountParameters: [String: BridgeValue] {
        guard flow.requiresAccount else { return [:] }
        return accountIntent.parameters(invite: draft.invitation, termsAccepted: termsAccepted, policy: flow.signup?.policy)
    }

    @ViewBuilder private func restoredLibrary(recordingReview: DesktopRecordingReviewContent) -> some View {
        let restored = flow.outcome?.status != .rolledBack
        DesktopStatusCard(
            kind: .ready, title: "Your library opened and is encrypted",
            message: restored ? "Its sources are paused. Resume the ones you want to collect from." : nil
        )
        recordingReview
        if restored {
            DesktopSection(title: "Review before Omnesis goes on") {
                DesktopRowGroup {
                    DesktopSettingsRow(
                        title: "Models", detail: "Choose which models may use your restored information", symbol: "sparkles",
                        identifier: "restore-review-models",
                        open: { store.reviewModelsAfterRestore = true
                            leave(forSettings: "ai")
                        }
                    )
                    DesktopRowSeparator()
                    DesktopSettingsRow(
                        title: "Storage and retention", detail: "Automatic deletion stays paused until you do", symbol: "internaldrive",
                        identifier: "restore-review-storage", open: { leave(forSettings: "storage") }
                    )
                    DesktopRowSeparator()
                    DesktopSettingsRow(
                        title: "Sources", symbol: "square.stack.3d.up", identifier: "restore-review-sources",
                        open: { close()
                            store.destination = .sources
                        }
                    )
                }
            }
        }
        if let review = flow.status?.review { DesktopRestoreReviewView(review: review) }
    }

    private func leave(forSettings tab: String) {
        store.settingsTab = tab
        close()
        store.openSettings()
    }

    private func account(_ title: String, _ message: String) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopStatusCard(kind: .attention, title: title, message: message)
            accountFields
        }
    }

    private var accountFields: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if flow.signup?.policy == "closed" {
                Text("New accounts are closed for now. Sign in with your existing Omnesis account.")
            } else {
                Picker("Omnesis account", selection: $accountIntent) {
                    Text("I have an account").tag(DesktopAccountIntent.existing)
                    Text("Create an account").tag(DesktopAccountIntent.create)
                }.pickerStyle(.segmented)
            }
            if accountIntent.needsInvitation(policy: flow.signup?.policy) {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                    Text("Invitation code or link").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                        .accessibilityIdentifier("restore-invitation-code-label")
                    TextField("Invitation code or link", text: $draft.invitation).desktopField().privacySensitive()
                        .accessibilityIdentifier("restore-invitation-code")
                }
            }
            Text("A certificate authority issues the certificate for your private address, so your devices can verify this Mac.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            Toggle("I accept the certificate authority’s terms for my secure address", isOn: Binding(
                get: { termsAccepted }, set: { draft.accept(flow.signup?.readableTermsURL, $0) }
            ))
            .toggleStyle(.desktopCheckbox).disabled(flow.signup?.readableTermsURL == nil)
            if let terms = flow.signup?.readableTermsURL {
                Link("Certificate authority terms", destination: terms).desktopTextLink()
            } else {
                Text(
                    "The certificate authority’s terms could not be loaded. Check your connection, then check restoration status again before continuing."
                )
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
            Text(
                "Finish sign-in in your browser and return here. A startup check still has to pass before this backup is reported restored."
            )
            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
        }
    }

    @ViewBuilder private func review(_ preview: DesktopRestorePreview) -> some View {
        @Bindable var flow = flow
        DesktopSection(title: "In this backup") {
            DesktopFactsCard(items: facts(preview)) {
                if let included = preview.includedData, !included.isEmpty { lines(included) }
            }
            .privacySensitive()
        }
        DesktopSection(title: "What changes") {
            let consequences = preview.consequences ?? []
            lines(consequences.isEmpty ? [
                "Your model connections are kept. Choose which models may use your restored information in Settings.",
                "Automatic deletion is paused until you review it.",
            ] : consequences)
        }
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if preview.originalMayBeReadable {
                Toggle(isOn: $flow.acknowledgeReadableOriginal) {
                    VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                        Text("I understand the backup file itself isn’t encrypted")
                        Text("It may hold readable private information. Omnesis doesn’t change or remove it.")
                            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    }
                }
                .toggleStyle(.desktopCheckbox).accessibilityIdentifier("restore-readable")
            }
            Toggle("Replace this Mac’s library with this backup", isOn: $flow.confirmReplacement)
                .toggleStyle(.desktopCheckbox).accessibilityIdentifier("restore-replace")
        }
    }

    private func lines(_ texts: [String]) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
            ForEach(texts, id: \.self) { Text($0).fixedSize(horizontal: false, vertical: true) }
        }
    }

    private func facts(_ preview: DesktopRestorePreview) -> [(label: String, value: String)] {
        let made = preview.createdAt.map {
            DesktopSourceText.date($0)?.formatted(date: .abbreviated, time: .shortened) ?? "Date unavailable"
        }
        let file = flow.selected.map { URL(fileURLWithPath: $0.path).lastPathComponent }
        let texts = [("File", file), ("Made", made), ("Made by", preview.version.map { "Omnesis \($0)" })]
        let counts = [
            ("Documents", preview.summary?.documents), ("Sources", preview.summary?.sources), ("Watches", preview.summary?.watches),
            ("Analytics rows", preview.summary?.analyticsRows),
        ].map { ($0.0, $0.1?.formatted()) }
        return (texts + counts).compactMap { label, value in value.map { (label, $0) } }
    }
}
