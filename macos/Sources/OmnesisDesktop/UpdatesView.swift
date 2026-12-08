// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// Settings › Updates: one card that says where an update stands and offers its next step. Omnesis
/// looks for updates by itself when the tab opens.
struct DesktopUpdatesView: View {
    var loadStatus = true
    @Environment(DesktopStore.self) private var store
    @State private var confirmation: Action?

    private struct Action: Identifiable {
        let command: String
        let title: String
        let question: String
        let explanation: String
        let token: String?
        var id: String {
            command
        }
    }

    var body: some View {
        DesktopSettingsPane {
            if let update = store.update {
                card(update)
                if update.currentApplicationAvailable == true, update.codeCleanup == nil { newerCopyCard }
                if let cleanup = update.codeCleanup { cleanupCard(cleanup) }
            } else {
                DesktopStatusCard(kind: .working, title: "Looking for updates…").accessibilityIdentifier("update-status")
            }
            if store.busy { progress }
            if let failure = store.failure { DesktopInlineNotice(tone: .error, text: failure) }
            Text("Updates keep your library encrypted. Omnesis backs it up before switching versions, so you can go back.")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
        }
        .task {
            guard loadStatus, !store.busy else { return }
            store.command("updateStatus")
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, !store.busy, [nil, .idle, .resumed].contains(store.update?.phase) else { return }
            store.command("updateCheck")
        }
        .confirmationDialog(
            confirmation?.question ?? "Continue?",
            isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
            presenting: confirmation
        ) { action in
            Button(action.title) {
                confirmation = nil
                run(action.command, token: action.token)
            }
            .accessibilityIdentifier("update-confirm")
        } message: { action in Text(action.explanation) }
    }

    // MARK: Main card

    @ViewBuilder
    private func card(_ update: DesktopUpdatePresentation) -> some View {
        let target = update.targetVersion.map { "Omnesis \($0)" } ?? "The new version"
        switch update.phase {
        case .idle, .resumed:
            DesktopStatusCard(kind: .ready, title: "Omnesis is up to date", message: "Version \(update.currentVersion)")
                .accessibilityIdentifier("update-status")
        case .available:
            DesktopStatusCard(
                kind: .attention,
                title: "\(target) is available",
                message: "You have \(update.currentVersion). Your library keeps working while it downloads."
            ) {
                if let token = update.confirmation {
                    Button("Download") { run("updateDownload", token: token) }
                        .buttonStyle(DesktopButtonStyle(primary: true)).disabled(store.busy)
                        .accessibilityIdentifier("update-primary")
                }
            }
            .accessibilityIdentifier("update-status")
        case .verified:
            DesktopStatusCard(
                kind: .attention,
                title: "\(target) is ready to install",
                message: "Omnesis backs up your library first, then switches to the new version."
            ) {
                if let token = update.confirmation {
                    Button("Install…") {
                        confirmation = Action(
                            command: "updateInstall", title: "Back up and install",
                            question: "Install \(target)?",
                            explanation: "Omnesis pauses your library, backs it up, then opens the new version. If Finder opens, drag Omnesis to Applications and open it.",
                            token: token
                        )
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true)).disabled(store.busy)
                    .accessibilityIdentifier("update-primary")
                }
            }
            .accessibilityIdentifier("update-status")
        case .stopping, .backedUp:
            DesktopStatusCard(kind: .working, title: "Installing \(target)…", message: "Your library is backed up and pauses for a moment.")
                .accessibilityIdentifier("update-status")
        case .installerOpened:
            DesktopStatusCard(
                kind: .attention,
                title: "Finish installing in Finder",
                message: "Drag Omnesis to Applications, then open it. Omnesis notices by itself."
            ) { goBackMenu(update) }
                .accessibilityIdentifier("update-status")
        case .candidateStarted:
            DesktopStatusCard(
                kind: .attention,
                title: "Check that everything works",
                message: "You’re on \(update.targetVersion ?? update.currentVersion). Finish once your library looks right."
            ) {
                if let token = update.confirmation {
                    Button("Finish update") { run("updateFinish", token: token) }
                        .buttonStyle(DesktopButtonStyle(primary: true)).disabled(store.busy)
                        .accessibilityIdentifier("update-primary")
                }
                goBackMenu(update)
            }
            .accessibilityIdentifier("update-status")
        case .complete:
            DesktopStatusCard(kind: .ready, title: "Updated to \(update.targetVersion ?? update.currentVersion)", message: "Your library is running on the new version.") {
                if store.state.canOpenLibrary {
                    Button("Free up space…") { store.command("updateCleanupPreview") }.disabled(store.busy)
                        .accessibilityIdentifier("update-cleanup-preview")
                }
                goBackMenu(update)
            }
            .accessibilityIdentifier("update-status")
        case .recoveryRequired:
            DesktopStatusCard(
                kind: .failed,
                title: "The update didn’t finish",
                message: "Go back to the previous version to keep using your library."
            ) {
                if update.confirmation != nil {
                    Button("Go back…") { confirmGoBack(update) }
                        .buttonStyle(DesktopButtonStyle(primary: true)).disabled(store.busy)
                        .accessibilityIdentifier("update-primary")
                }
            }
            .accessibilityIdentifier("update-status")
        }
    }

    /// The menu's one entry needs the runtime's confirmation, so without one there is no menu.
    @ViewBuilder
    private func goBackMenu(_ update: DesktopUpdatePresentation) -> some View {
        if update.confirmation != nil {
            Menu {
                Button("Go back to the previous version…") { confirmGoBack(update) }
            } label: { Image(systemName: "ellipsis.circle").font(.system(size: 16)) }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .disabled(store.busy)
                .accessibilityLabel("More update actions")
                .accessibilityIdentifier("update-actions")
        }
    }

    private func confirmGoBack(_ update: DesktopUpdatePresentation) {
        confirmation = Action(
            command: "updateRestore", title: "Go back",
            question: "Go back to Omnesis \(update.currentVersion)?",
            explanation: "Omnesis restores the backup taken before this update and opens the previous version. Changes made since then are replaced.",
            token: update.confirmation
        )
    }

    // MARK: Other cards

    private var newerCopyCard: some View {
        DesktopStatusCard(kind: .attention, title: "A newer copy of Omnesis is in Applications", message: "Switch to it after Omnesis checks it.") {
            Button("Use it…") {
                confirmation = Action(
                    command: "updatePrepareCurrent", title: "Check the app",
                    question: "Use the copy in Applications?",
                    explanation: "Omnesis checks this copy and keeps the previous one. You confirm again before it backs up your library and switches.",
                    token: nil
                )
            }
            .disabled(store.busy)
            .accessibilityIdentifier("update-prepare-current")
        }
    }

    @ViewBuilder
    private func cleanupCard(_ cleanup: DesktopUpdatePresentation.CodeCleanup) -> some View {
        let size = { (bytes: Int64) in ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file) }
        if !cleanup.valid {
            DesktopStatusCard(kind: .attention, title: "Omnesis couldn’t check the older app files", message: "Nothing was removed.") {
                Button("Done") { store.command("updateStatus") }.disabled(store.busy)
            }
        } else if cleanup.phase == .preview {
            DesktopStatusCard(
                kind: .attention,
                title: "\(size(cleanup.reclaimableBytes)) of older app files can be removed",
                message: "Running versions, your library and your backups are kept."
            ) {
                if let token = cleanup.confirmation {
                    Button("Remove…") {
                        confirmation = Action(
                            command: "updateCleanup", title: "Remove older files",
                            question: "Remove older app files?",
                            explanation: "Only older copies of Omnesis are removed. The running version and the previous one stay, and so do your library and backups.",
                            token: token
                        )
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true)).disabled(store.busy)
                }
                Button("Not now") { store.command("updateStatus") }.disabled(store.busy)
            }
            .accessibilityIdentifier("update-cleanup")
        } else {
            DesktopStatusCard(
                kind: .ready,
                title: "Removed \(size(cleanup.removedBytes)) of older app files",
                message: "\(cleanup.retainedEpochs.formatted()) kept for safety."
            ) {
                Button("Done") { store.command("updateStatus") }.disabled(store.busy)
            }
            .accessibilityIdentifier("update-cleanup")
        }
    }

    private var progress: some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            ProgressView().controlSize(.small)
            Text(store.updateBytes > 0
                ? "Downloaded \(ByteCountFormatter.string(fromByteCount: store.updateBytes, countStyle: .file))"
                : "Working…")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            Spacer()
            Button("Cancel") { store.command("cancel") }
        }
    }

    private func run(_ command: String, token: String?) {
        Task {
            await store.performUpdateCommand(command, params: token.map { ["confirmationId": .string($0)] } ?? [:])
        }
    }
}
