// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// Settings › Updates: one card that says where an update stands and offers its one next step, which
/// carries the update to its end. Opening the tab only reads local status.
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
                if let cleanup = update.codeCleanup { cleanupCard(cleanup) }
            } else if store.busy {
                DesktopStatusCard(kind: .working, title: "Looking for updates…").accessibilityIdentifier("update-status")
            } else {
                DesktopStatusCard(kind: .attention, title: "Update status unavailable") {
                    Button("Try Again") { refresh() }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                }.accessibilityIdentifier("update-status")
            }
            if store.busy, store.update != nil { DesktopUpdateProgressRow() }
            if store.state.canOpenLibrary, let update = store.update, DesktopUpdateSchedule.supportsChecks(update) {
                if let schedule = store.updateSchedule {
                    DesktopAutomaticUpdateSettings(schedule: schedule)
                }
                if update.phase != .available || store.updateSchedule != nil {
                    Button(store.checkingForUpdates ? "Checking…" : "Check for Updates") { store.command("updateCheck") }
                        .disabled(store.busy)
                        .accessibilityIdentifier("update-check")
                }
            }
            // The library shows bridge failures in its shared banner. Standalone setup has no banner.
            if !store.state.canOpenLibrary, let failure = store.failure { DesktopInlineNotice(tone: .error, text: failure) }
            if store.update?.recovery != .snapshot {
                Text("To keep a copy of your library, make a backup before updating. Once the new version starts, you can’t switch back.")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }
        }
        .onAppear { if loadStatus, !store.busy { refresh() } }
        .onChange(of: store.update, initial: true) {
            if let schedule = store.updateSchedule, let version = schedule.notice(store.update) { schedule.acknowledge(version) }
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

    private func refresh() {
        store.command("updateStatus")
    }

    // MARK: Main card

    @ViewBuilder
    private func card(_ update: DesktopUpdatePresentation) -> some View {
        let target = update.targetVersion.map { "Omnesis \($0)" } ?? "The new version"
        switch update.phase {
        case .idle, .resumed:
            let current = store.releaseChecked
            DesktopStatusCard(
                kind: .ready, title: "Omnesis \(update.currentVersion)",
                message: current && update.phase == .idle ? "Omnesis is up to date." : update.message
            )
                .accessibilityIdentifier("update-status")
        case .available:
            DesktopStatusCard(
                kind: .attention,
                title: "\(target) is available",
                message: "You have \(update.currentVersion). Omnesis will download and verify the new version, then restart."
            ) { primary(update) }
                .accessibilityIdentifier("update-status")
        case .verified, .applicationReplaced:
            DesktopStatusCard(
                kind: .attention,
                title: update.phase == .verified ? "\(target) is ready" : (update.heldTitle ?? target),
                message: update.heldDetail ?? update.message
            ) { primary(update) }
                .accessibilityIdentifier("update-status")
        case .applicationOlder:
            DesktopStatusCard(kind: .failed, title: "This Omnesis is older than your library", message: update.message)
                .accessibilityIdentifier("update-status")
        case .stopping, .backedUp:
            DesktopStatusCard(kind: .working, title: "Installing \(target)…", message: "Collection pauses while Omnesis switches versions.") {
                if !store.busy { goBackMenu(update) }
            }
                .accessibilityIdentifier("update-status")
        case .installerOpened where store.applyingUpdate || update.currentVersion == update.targetVersion:
            DesktopStatusCard(kind: .working, title: "Finishing the update")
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
                title: "Finishing the update",
                message: "You’re on \(update.targetVersion ?? update.currentVersion). Omnesis finishes once your library is ready."
            ) {
                primary(update)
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
                if update.canGoBack {
                    Button("Go back…") { confirmGoBack(update) }
                        .buttonStyle(DesktopButtonStyle(primary: true)).disabled(store.busy)
                        .accessibilityIdentifier("update-primary")
                }
            }
            .accessibilityIdentifier("update-status")
        }
    }

    @ViewBuilder
    private func primary(_ update: DesktopUpdatePresentation) -> some View {
        if let action = DesktopUpdateAction(update) { DesktopUpdateButton(action: action) }
    }

    /// The menu's one entry needs the runtime's confirmation, so without one there is no menu.
    @ViewBuilder
    private func goBackMenu(_ update: DesktopUpdatePresentation) -> some View {
        if update.canGoBack {
            Menu {
                Button("Go back to the previous version…") { confirmGoBack(update) }
            } label: { DesktopMoreIcon().font(.system(size: 16)) }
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
            explanation: update.recovery == .resume
                ? "The previous version will reopen your library. Your data stays in place."
                : "Omnesis restores the backup taken before this update and opens the previous version. Changes made since then are replaced.",
            token: update.confirmation
        )
    }

    // MARK: Other cards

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

    private func run(_ command: String, token: String?) {
        Task {
            await store.performUpdateCommand(command, params: token.map { ["confirmationId": .string($0)] } ?? [:])
        }
    }
}

struct DesktopAutomaticUpdateSettings: View {
    @Bindable var schedule: DesktopUpdateSchedule
    @Environment(DesktopStore.self) private var store

    private var status: String? {
        if schedule.failed { return "The last check failed. You can check again now." }
        guard let date = schedule.checked else { return nil }
        return "Last checked \(date.formatted(date: .abbreviated, time: .shortened))"
    }

    var body: some View {
        DesktopSection(title: "Automatic updates", footnote: status) {
            DesktopRowGroup {
                DesktopSettingsRow(title: "Check for updates automatically", detail: "Check GitHub daily while Omnesis runs in the background.") {
                    Toggle("Check for updates automatically", isOn: $schedule.checks)
                        .toggleStyle(.switch).labelsHidden()
                        .accessibilityIdentifier("update-check-automatically")
                }
                Divider()
                DesktopSettingsRow(
                    title: "Install updates automatically",
                    detail: "When you close all Omnesis windows, the app can pause collection and restart without making a backup."
                ) {
                    Toggle("Install updates automatically", isOn: $schedule.installs)
                        .toggleStyle(.switch).labelsHidden().disabled(!schedule.checks)
                        .accessibilityIdentifier("update-install-automatically")
                }
            }
        }
        .disabled(store.busy)
    }
}
