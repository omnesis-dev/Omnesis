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
        let needsStart = store.state.mode != "joined" && flow.outcome != nil && !flow.startupVerified
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            Text("Restore a backup").font(DesktopDesignTokens.Typography.pageTitle).accessibilityAddTraits(.isHeader)
            ScrollView {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                    if store.state.mode == "joined" {
                        Text(store.state.homeName
                            .map { "Your library is kept on \($0). Restore its backup there." } ??
                            "Restore a backup on the computer that keeps your library.")
                        Text("This Mac connects to that library. Restore the library on its server.")
                            .foregroundStyle(DesktopTheme.secondary)
                    } else if flow.startupVerified {
                        DesktopRecordingReviewScope(afterRestore: true) { notice in
                            restoredLibrary(recordingReview: notice)
                        }
                    } else if let outcome = flow.outcome {
                        Label(
                            outcome.status == .committed ? "Backup applied" : "Previous library recovered",
                            systemImage: "pause.circle"
                        )
                        .font(DesktopDesignTokens.Typography.body.weight(.medium))
                        Text("Omnesis still needs to check that the library opens and its data is encrypted.")
                        if flow.requiresAccount { accountFields }
                        if outcome.modelRolesPaused == true {
                            Text("Your model connections are kept. Choose which models may use your restored information in Settings.")
                        }
                        if outcome
                            .automaticDeletionPaused ==
                            true { Text("Automatic deletion is paused. Review how long information is kept after your library starts.") }
                        if let count = outcome.sourcesPaused { LabeledContent("Sources kept paused", value: count.formatted()) }
                        if let count = outcome.watchesPaused { LabeledContent("Watches kept paused", value: count.formatted()) }
                        Text(outcome
                            .recoveryCopyRetained ? "A protected recovery copy has been kept." : "No retained recovery copy was reported.")
                            .foregroundStyle(DesktopTheme.secondary)
                        recoveryControls
                    } else if let status = flow.status, status.status == .pending || status.status == .recoveryRequired {
                        Label("A previous restoration needs attention", systemImage: "exclamationmark.triangle")
                        Text(
                            "Omnesis has kept this library stopped. Check the pending operation or return to its verified recovery copy before starting another restore."
                        )
                        Button("Start Omnesis to check the restoration") { flow.startAndVerify() }
                            .disabled(flow.busy || status.status != .pending)
                        recoveryControls
                    } else if flow.needsRecoveryAttention {
                        if flow.busy {
                            Text("Keep Omnesis open while it checks your library.")
                        } else {
                            Text("Omnesis couldn’t verify the restore. Check its status before choosing the backup again.")
                            Button("Check restoration status") { flow.refreshRecovery() }
                        }
                    } else if flow.requiresAccount {
                        accountFields
                        Button("Connect account for restoration") {
                            flow.connectAccount(params: accountParameters)
                        }.buttonStyle(DesktopButtonStyle(primary: true))
                            .disabled(!termsAccepted || flow.signup?.readableTermsURL == nil || flow.busy)
                    } else if let preview = flow.preview {
                        if preview.needsRecoveryCode {
                            DesktopRestoreRecoveryInput(code: $flow.recoveryCode, envelope: $flow.recoveryEnvelope)
                            Button("Unlock and review backup") { flow.unlockOrReview() }
                                .disabled(flow.busy || flow.recoveryCode.isEmpty || flow.recoveryCode.count > 512)
                        } else {
                            review(preview)
                        }
                    } else if let slot = flow.slot, slot.selectable {
                        DesktopRestoreSelectionView(maximumBytes: slot.maxBytes ?? 0, selected: flow.selected) { flow.select($0) }
                            .disabled(flow.busy || flow.imported)
                        if flow.imported {
                            Button("Review imported backup again") { flow.unlockOrReview() }.disabled(flow.busy)
                        }
                    } else if store.state.mode == "home" {
                        Text(
                            "Choose an Omnesis backup to review before replacing this Mac’s managed library stores. A recovery copy is required before any replacement."
                        )
                        Button("Prepare backup selection") { flow.begin() }.disabled(flow.busy)
                    } else {
                        Text("Restore your saved library on this Mac")
                            .font(DesktopDesignTokens.Typography.body.weight(.medium))
                        Text(
                            "Choose the Mac you leave at home and keep awake. Your other devices cannot use its library while this Mac sleeps."
                        )
                        Text(
                            "This will keep the restored library on this Mac. Leave any other computer that keeps this library stopped while you restore it. You may need to reconnect your devices."
                        )
                        Toggle("I want this Mac to keep the restored library", isOn: $confirmedHome)
                        Button("Prepare this Mac for restoration") {
                            flow.prepareHome(name: Host.current().localizedName ?? "My Mac")
                        }.disabled(!confirmedHome || flow.busy)
                    }
                    if let error = flow.error { Text(error).foregroundStyle(DesktopTheme.danger).textSelection(.enabled) }
                    if needsStart, let review = flow.status?.review { DesktopRestoreReviewView(review: review) }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if flow.busy || flow
                .cancelling { DesktopActivityIndicator(flow.cancelling ? "Cancelling and checking the operation…" : "Working on the backup…") }
            HStack {
                Button(flow.busy ? "Cancel operation" : needsStart ? "Finish Later" : "Close") {
                    let wasRunning = flow.busy
                    Task { await flow.cancel()
                        if !flow.busy, !flow.cancelling, !wasRunning || !flow.needsRecoveryAttention { close() }
                    }
                }.disabled(flow.cancelling)
                Spacer()
                // Starting the library requires a separate choice, even with a long settings review.
                if needsStart {
                    Button("Start Omnesis and finish restoring") {
                        flow.startAndVerify(params: accountParameters)
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(flow.busy || flow.cancelling || (flow.requiresAccount && (!termsAccepted || flow.signup?.readableTermsURL == nil)))
                    .accessibilityIdentifier("restore-start-and-verify")
                }
            }
        }.padding(DesktopDesignTokens.Space.section)
            .frame(idealWidth: 680, maxWidth: 680, idealHeight: 650, maxHeight: 650)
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
            .confirmationDialog("Replace this Mac’s library?", isPresented: $confirmApply) {
                Button("Apply the reviewed backup", role: .destructive) { flow.apply() }
            } message: {
                Text(
                    "This Mac’s library will be replaced by the backup you reviewed. Omnesis first preserves a protected recovery copy. Your model connections are kept. Choose which models may use your restored information in Settings. Automatic deletion is paused for review. Omnesis stays stopped until you choose to start it and finish checking the restored library."
                )
            }
            .confirmationDialog("Return to the previous library?", isPresented: $confirmRecovery) {
                Button("Recover previous library", role: .destructive) { flow.recoverPreviousLibrary() }
            } message: {
                Text(
                    "Omnesis will use its verified recovery copy, or verify that the previous library was not changed before clearing the interrupted operation. This replaces changes from the pending restoration. Omnesis stays stopped until you start it or open Omnesis again."
                )
            }
    }

    private func close() {
        if atRoot {
            if store.activeRestore === flow { store.activeRestore = nil }
        } else { dismiss() }
    }

    @ViewBuilder private var recoveryControls: some View {
        if flow.status?.recoveryOperation != nil {
            Button("Return to previous library…") { confirmRecovery = true }.disabled(flow.busy)
        }
        // The recovery state changes outside this page; it is read again while the page is shown.
        Color.clear.frame(width: 0, height: 0).accessibilityHidden(true)
            .task {
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(10))
                    if !Task.isCancelled, !flow.busy { flow.refreshRecovery() }
                }
            }
    }

    private var accountParameters: [String: BridgeValue] {
        guard flow.requiresAccount else { return [:] }
        return accountIntent.parameters(invite: draft.invitation, termsAccepted: termsAccepted, policy: flow.signup?.policy)
    }

    private func restoredLibrary(recordingReview: DesktopRecordingReviewContent) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            Label(
                flow.outcome?.status == .rolledBack ? "Previous library is running" : "Your backup is restored",
                systemImage: "checkmark.shield"
            )
            .font(DesktopDesignTokens.Typography.section).foregroundStyle(DesktopTheme.success)
            Text(
                "The library has passed its startup and encryption checks. Review Sources and resume only the connections you want to collect from."
            )
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                if flow.outcome?.modelRolesPaused == true {
                    Text("Your model connections are kept. Choose which models may use your restored information in Settings.")
                }
                Button("Review models") { store.reviewModelsAfterRestore = true
                    store.settingsTab = "ai"
                    close()
                    store.openSettings()
                }
            }
            if let review = flow.status?.review { DesktopRestoreReviewView(review: review) }
            recordingReview
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                if flow.outcome?.automaticDeletionPaused == true {
                    Text("Automatic deletion stays paused until you review storage and retention choices.")
                }
                Button("Review storage and retention") { store.settingsTab = "storage"
                    close()
                    store.openSettings()
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private var accountFields: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Text("Connect your account before starting").font(DesktopDesignTokens.Typography.body.weight(.medium))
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
                    TextField("Invitation code or link", text: $draft.invitation).privacySensitive()
                        .accessibilityIdentifier("restore-invitation-code")
                }
            }
            Text("A certificate authority issues the certificate for your private address, so your devices can verify this Mac.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            Toggle("I accept the certificate authority’s terms for my secure address", isOn: Binding(
                get: { termsAccepted }, set: { draft.accept(flow.signup?.readableTermsURL, $0) }
            ))
                .disabled(flow.signup?.readableTermsURL == nil)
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

    private func review(_ preview: DesktopRestorePreview) -> some View {
        @Bindable var flow = flow
        return VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Text("Review this backup").font(DesktopDesignTokens.Typography.body.weight(.medium))
            if let selected = flow.selected { Text(URL(fileURLWithPath: selected.path).lastPathComponent).privacySensitive() }
            if let version = preview.version { LabeledContent("Created by Omnesis", value: version) }
            if let date = preview.createdAt {
                let formatted = DesktopSourceText.date(date)?.formatted(date: .abbreviated, time: .shortened)
                LabeledContent("Backup date", value: formatted ?? "Date unavailable")
            }
            count("Documents", preview.summary?.documents)
            count("Sources", preview.summary?.sources)
            if let watches = preview.summary?.watches { count("Watches", watches) }
            count("Analytics rows", preview.summary?.analyticsRows)
            ForEach(preview.includedData ?? [], id: \.self) { Text($0) }
            ForEach(preview.consequences ?? [], id: \.self) { Label($0, systemImage: "info.circle") }
            if preview.originalMayBeReadable {
                Text(
                    "The original selected archive may contain readable private information. Omnesis does not change or remove that original file."
                )
                Toggle("I understand the original file remains readable", isOn: $flow.acknowledgeReadableOriginal)
            }
            Toggle("Replace this Mac’s library with this backup", isOn: $flow.confirmReplacement)
            if preview.consequences?.isEmpty != false {
                Text("Your model connections are kept. Choose which models may use your restored information in Settings.")
                Text("Automatic deletion will be paused until you review storage and retention choices.")
            }
            Button("Apply backup…") { confirmApply = true }.buttonStyle(DesktopButtonStyle(primary: true)).disabled(!flow.canApply)
        }
    }

    private func count(_ label: String, _ value: Int64?) -> some View {
        LabeledContent(label, value: value.map { $0 >= 0 ? $0.formatted() : "Unavailable" } ?? "Not measured")
    }
}
