// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI
import UniformTypeIdentifiers

/// The recovery key: whether one is saved, how to create or replace it in three steps, and how to
/// restore access with one.
struct DesktopRecoveryView: View {
    var loadStatus = true
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var importing = false
    /// Opened because this Mac's key is gone: using a saved recovery key is all this page can do.
    @State private var withoutKey = false
    @State private var importFile: BridgeValue?
    @State private var importFileName: String?
    @State private var importCode = ""
    @State private var confirmReplace = false
    @State private var revealed = false
    @State private var fileSaved = false
    @State private var codeSaved = false
    @State private var keptSeparately = false
    @State private var error: String?
    /// The command this page last sent, so only its button reads as working.
    @State private var pending: String?

    var body: some View {
        DesktopPage(
            title: restoring ? "Restore with a recovery file" : "Recovery key",
            subtitle: restoring ? "Use the recovery file and code you saved for this library." :
                "Lets you unlock a backup if this Mac’s key is ever lost.",
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            if pending == nil, !restoring, error == nil, let failure = store.failure {
                DesktopStatusCard(
                    kind: .failed,
                    title: DesktopFailureNotice.isPlain(failure) ? failure : "Omnesis couldn’t check your recovery key."
                ) {
                    Button("Check Again") { store.command("recoveryStatus") }
                        .buttonStyle(DesktopButtonStyle(primary: true)).disabled(store.busy)
                        .accessibilityIdentifier("recovery-check-again")
                }
                .accessibilityIdentifier("recovery-protection-error")
            } else {
                content
                if let message = error ?? shownFailure {
                    DesktopStatusCard(kind: .failed, title: DesktopFailureNotice.isPlain(message) ? message : retryMessage)
                        .accessibilityIdentifier("recovery-protection-error")
                }
            }
        }
        .accessibilityIdentifier("recovery-protection-content")
        .task(id: store.recoveryDraft?.draftId) {
            guard let draft = store.recoveryDraft else { return }
            let remaining = max(0, draft.expiresAt / 1000 - Date().timeIntervalSince1970)
            do { try await Task.sleep(for: .seconds(remaining)) } catch { return }
            while store.busy {
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
            }
            guard store.recoveryDraft?.draftId == draft.draftId else { return }
            store.command("recoveryCancel", params: ["draftId": .string(draft.draftId)])
            store.recoveryDraft = nil
            revealed = false
            fileSaved = false
            codeSaved = false
            error = "That took longer than five minutes, so nothing was changed. Start again when you’re ready."
        }
        .onAppear {
            store.recoveryImportOutcome = nil
            store.recoveryImportFailure = nil
            // Without the library's key there is no recovery key to check or create, only one to use.
            withoutKey = store.state.libraryKeyMissing
            if withoutKey { importing = true } else if loadStatus { store.command("recoveryStatus") }
        }
        .onDisappear { importCode = ""
            importFile = nil
            if pending == "import", store.recoveryImportOutcome == nil, store.busy { store.command("cancel") }
            cancelDraft()
        }
        .alert("Replace your recovery key?", isPresented: $confirmReplace) {
            Button("Replace") { prepare(replacing: true) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("New backups use the new key. Keep your old file and code for older backups.")
        }
    }

    private var restoring: Bool {
        importing || store.state.libraryKeyMissing
    }

    /// The reason the page before this one gives for the missing key is not a failure of this page.
    private var shownFailure: String? {
        if restoring, let refusal = store.recoveryImportFailure { return refusal }
        return store.state.libraryKeyMissing && store.failure == store.state.message ? nil : store.failure
    }

    private var retryMessage: String {
        switch pending {
        case "commit": "Omnesis couldn’t confirm that the key was saved. Keep your file and code and try again."
        case "import": "Omnesis couldn’t restore access. Check the recovery file and code and try again."
        default: "Omnesis couldn’t prepare a recovery key. Try again."
        }
    }

    @ViewBuilder private var content: some View {
        if let outcome = store.recoveryImportOutcome, outcome.verified {
            DesktopStatusCard(
                kind: .ready,
                title: outcome.status == "restored" ? "Access to your library is restored" : "This Mac already has this key",
                message: "Keep your recovery file and code in their separate safe places."
            ) {
                Button("Reconnect") { store.command("connect") }.buttonStyle(DesktopButtonStyle(primary: true))
            }
        } else if restoring {
            restore
        } else if store.recoverySaved {
            DesktopStatusCard(kind: .ready, title: "Your recovery key is saved", message: "Keep the file and the code in separate safe places.")
        } else if let draft = store.recoveryDraft {
            create(draft)
        } else if let status = store.recoveryStatus {
            if status.available { overview(status) } else {
                DesktopStatusCard(
                    kind: .off,
                    title: "Managed on \(store.state.homeName ?? "the computer that keeps your library")",
                    message: "Create or replace its recovery key on the computer that keeps your library."
                )
            }
        } else {
            DesktopLoadingRows(count: 2)
        }
    }

    @ViewBuilder private func overview(_ status: DesktopRecoveryStatus) -> some View {
        if status.hasEnvelope, status.envelopeValid {
            DesktopStatusCard(kind: .ready, title: "Your recovery key is saved") {
                Button("Replace…") { confirmReplace = true }.buttonStyle(DesktopButtonStyle()).disabled(store.busy)
            }
        } else if status.hasEnvelope {
            DesktopStatusCard(kind: .attention, title: "Your recovery key couldn’t be checked", message: "Create a new one to be safe.") {
                Button(working("prepare", "Create New Key", "Creating…")) { prepare(replacing: true) }.buttonStyle(DesktopButtonStyle(primary: true)).disabled(store.busy)
            }
        } else {
            DesktopStatusCard(kind: .attention, title: "No recovery key yet", message: "It takes a minute and protects your backups.") {
                Button(working("prepare", "Create Recovery Key", "Creating…")) { prepare(replacing: false) }.buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(store.busy)
            }
        }
        DesktopRowGroup {
            DesktopListRow(
                title: "Restore with a recovery file",
                detail: "If this Mac lost access to its library",
                art: DesktopIdentityArt(symbol: "key"),
                action: { store.recoveryImportOutcome = nil
                    importing = true
                }
            )
            .accessibilityIdentifier("recovery-restore")
        }
    }

    private func create(_ draft: DesktopRecoveryDraft) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopRowGroup {
                DesktopChecklistRow(kind: fileSaved ? .ready : .attention, title: "1. Save the recovery file") {
                    Button(fileSaved ? "Save Again…" : "Save File…") { saveEnvelope(draft) }
                        .buttonStyle(DesktopButtonStyle(primary: !fileSaved)).disabled(store.busy)
                }
                DesktopRowSeparator()
                DesktopChecklistRow(kind: codeSaved ? .ready : .attention, title: "2. Save the code somewhere else") {
                    Button(revealed ? "Hide Code" : "Show Code") { revealed.toggle() }.buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("recovery-protection-reveal")
                    Button("Save Code…") { saveCode(draft) }
                        .buttonStyle(DesktopButtonStyle(primary: fileSaved && !codeSaved)).disabled(store.busy)
                }
                if revealed {
                    Text(draft.recoveryCode).font(.system(size: 15, design: .monospaced)).textSelection(.enabled).privacySensitive()
                        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.bottom, DesktopDesignTokens.Space.medium)
                        // Under its row's title, which stands beside a 20-point mark.
                        .padding(.leading, 20 + DesktopDesignTokens.Space.medium)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("recovery-protection-code")
                }
                DesktopRowSeparator()
                DesktopChecklistRow(
                    kind: keptSeparately ? .ready : .attention, title: "3. Keep them apart",
                    detail: "Whoever has both can open your backups."
                ) {
                    Toggle("I keep the code apart from the file", isOn: $keptSeparately).toggleStyle(.desktopCheckbox)
                }
            }
            if fileSaved || codeSaved {
                Text("What you saved works only once you confirm. If you leave this page first, delete those files.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("recovery-unconfirmed")
            }
            HStack {
                if store.recoveryStatus?.hasEnvelope == true {
                    Text("Your current key stays in place until you confirm.")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
                Spacer()
                Button(working("commit", "Confirm", "Saving…")) {
                    guard !store.busy else { return }
                    guard !draft.expired else {
                        error = "That took longer than five minutes, so nothing was changed. Start again when you’re ready."
                        return
                    }
                    pending = "commit"
                    store.command("recoveryCommit", params: ["draftId": .string(draft.draftId)])
                }
                .buttonStyle(DesktopButtonStyle(primary: true))
                .disabled(!fileSaved || !codeSaved || !keptSeparately || store.busy)
                .accessibilityIdentifier("recovery-protection-confirm")
            }
        }
    }

    private var restore: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopRowGroup {
                DesktopChecklistRow(kind: importFile == nil ? .attention : .ready, title: importFileName ?? "Choose your recovery file") {
                    Button(importFile == nil ? "Choose File…" : "Change…") { chooseRecoveryFile() }
                        .buttonStyle(DesktopButtonStyle(primary: importFile == nil)).disabled(store.busy)
                }
            }
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                Text("Recovery code").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                    .accessibilityIdentifier("recovery-import-code-label")
                SecureField("Recovery code", text: $importCode).desktopField()
                    .privacySensitive().disabled(store.busy)
                    .accessibilityIdentifier("recovery-import-code")
            }
            HStack {
                // Cancel, not Back: the window's own Back button leaves the whole page.
                Button("Cancel") {
                    importCode = ""
                    importFile = nil
                    importFileName = nil
                    error = nil
                    if pending == "import" { store.failure = nil }
                    store.recoveryImportFailure = nil
                    pending = nil
                    if withoutKey { dismiss() } else { importing = false }
                }.buttonStyle(DesktopButtonStyle()).disabled(store.busy)
                    .accessibilityIdentifier("recovery-import-cancel")
                Spacer()
                Button(working("import", "Restore Access", "Restoring…")) {
                    guard let importFile, !store.busy else { return }
                    pending = "import"
                    store.recoveryImportFailure = nil
                    store.command("recoveryImport", params: ["envelope": importFile, "recoveryCode": .string(importCode)])
                    importCode = ""
                }
                .buttonStyle(DesktopButtonStyle(primary: true))
                .disabled(importFile == nil || importCode.isEmpty || importCode.count > 512 || store.busy)
            }
        }
    }

    /// The button's title, or what it is doing while the library carries out the command it sent.
    private func working(_ action: String, _ title: String, _ workingTitle: String) -> String {
        pending == action && store.busy ? workingTitle : title
    }

    private func prepare(replacing: Bool) {
        guard !store.busy else { return }
        error = nil
        pending = "prepare"
        store.command("recoveryPrepare", params: ["replaceExisting": .bool(replacing)])
    }

    private func chooseRecoveryFile() {
        guard let url = DesktopFilePanel.open(type: .json) else { return }
        do {
            importFile = try DesktopRecoveryFile.read(url)
            importFileName = url.lastPathComponent
            error = nil
        } catch {
            importFile = nil
            importFileName = nil
            self.error = "That isn’t an Omnesis recovery file. Choose the file you saved."
        }
    }

    private func saveEnvelope(_ draft: DesktopRecoveryDraft) {
        do { fileSaved = try save(draft.envelopeData(), name: "Omnesis-recovery.json", type: .json) || fileSaved }
        catch { report(error) }
    }

    private func saveCode(_ draft: DesktopRecoveryDraft) {
        do { codeSaved = try save(Data((draft.recoveryCode + "\n").utf8), name: "Omnesis-recovery-code.txt", type: .plainText) || codeSaved }
        catch { report(error) }
    }

    private func report(_ failure: Error) {
        DesktopFailureNotice.record(failure.localizedDescription)
        error = (failure as? POSIXError)?.code == .EEXIST
            ? "A file with that name is already there. Choose another name."
            : "That file couldn’t be saved there. Choose another place."
    }

    private func cancelDraft() {
        if let draft = store.recoveryDraft, !store.busy {
            store.command("recoveryCancel", params: ["draftId": .string(draft.draftId)])
            store.recoveryDraft = nil
        }
    }

    /// Create only a new owner-readable file; never follow or overwrite another file.
    private func save(_ data: Data, name: String, type: UTType) throws -> Bool {
        guard let url = DesktopFilePanel.save(name: name, type: type) else { return false }
        let file = try PrivateSaveFile(url: url)
        do {
            try file.append(data)
            try file.finish()
            error = nil
            return true
        } catch {
            file.discard()
            throw error
        }
    }
}
