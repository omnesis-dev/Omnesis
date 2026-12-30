// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI
import UniformTypeIdentifiers

/// Selection reads metadata only. The runtime owns encrypted ingestion and archive validation.
struct DesktopRestoreSelectionView: View {
    let selected: DesktopRestoreFileSelection?
    let onSelect: (DesktopRestoreFileSelection) -> Void
    @State private var reading = false
    @State private var error: String?
    @State private var selectionTask: Task<Void, Never>?
    @State private var generation = UUID()

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if let error { DesktopStatusCard(kind: .failed, title: error) }
            DesktopSection(footnote: "Omnesis reads the backup without changing it, and shows what it holds before anything is replaced.") {
                DesktopRowGroup {
                    DesktopSettingsRow(
                        title: selected.map { URL(fileURLWithPath: $0.path).lastPathComponent } ?? "Choose a saved backup",
                        detail: selected.map { ByteCountFormatter.string(fromByteCount: $0.bytes, countStyle: .file) },
                        symbol: "externaldrive"
                    ) {
                        Button("Choose File…") { chooseArchive() }.buttonStyle(DesktopButtonStyle(primary: true)).disabled(reading)
                            .accessibilityIdentifier("restore-choose")
                    }
                }
                .privacySensitive(selected != nil)
            }
            if reading {
                HStack {
                    DesktopActivityIndicator("Checking the file…")
                    Spacer()
                    Button("Cancel") { cancel() }
                }
            }
        }.onDisappear { cancel() }
    }

    private func cancel() {
        generation = UUID()
        selectionTask?.cancel()
        selectionTask = nil
        reading = false
    }

    private func chooseArchive() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = [UTType(filenameExtension: "tar") ?? .data]
        panel.message = "Choose the TAR archive saved from Omnesis Backups."
        guard panel.runModal() == .OK, let url = panel.url else { return }
        let id = UUID()
        generation = id
        reading = true
        error = nil
        selectionTask = Task {
            let task = Task.detached(priority: .userInitiated) {
                try Task.checkCancellation()
                return try DesktopRestoreFileSelection.read(url)
            }
            do {
                let value = try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
                try Task.checkCancellation()
                guard generation == id else { return }
                reading = false
                onSelect(value)
            } catch is CancellationError {
                if generation == id { reading = false }
            } catch {
                guard generation == id else { return }
                reading = false
                self.error = "This file could not be selected safely. Choose a regular backup archive that you own."
            }
        }
    }
}

struct DesktopRestoreRecoveryInput: View {
    @Binding var code: String
    @Binding var envelope: BridgeValue?
    /// Whether the backup brought the recovery file that its code opens.
    var includesFile = true
    @State private var filename: String?
    @State private var error: String?
    @State private var reading = false
    @State private var readTask: Task<Void, Never>?
    @State private var generation = UUID()

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if let error { DesktopStatusCard(kind: .failed, title: error) }
            Text("Enter the recovery code you saved for this backup. The key of this Mac stays the same.")
                .fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                Text("Backup recovery code").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                    .accessibilityIdentifier("restore-backup-code-label")
                SecureField("Backup recovery code", text: $code).desktopField().privacySensitive()
                    .accessibilityIdentifier("restore-backup-code")
            }
            if code.count > 512 {
                DesktopInlineNotice(tone: .error, text: "This recovery code is too long. Check the code saved with this backup.")
            }
            DesktopRowGroup {
                DesktopSettingsRow(
                    title: filename ?? "Recovery file",
                    detail: includesFile
                        ? "Only needed for a backup that doesn’t include it"
                        : "This backup doesn’t include one. Choose the file you saved.",
                    symbol: "key"
                ) {
                    if reading { DesktopActivityIndicator().controlSize(.small) }
                    Button(filename == nil ? "Choose File…" : "Change…") { chooseRecoveryFile() }.disabled(reading)
                        .accessibilityIdentifier("restore-choose-recovery")
                }
            }
            .padding(.top, DesktopDesignTokens.Space.small)
        }.onDisappear {
            generation = UUID()
            readTask?.cancel()
            code = ""
        }
    }

    private func chooseRecoveryFile() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = [.json]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        let id = UUID()
        generation = id
        reading = true
        error = nil
        readTask = Task {
            let task = Task.detached(priority: .userInitiated) { try DesktopRecoveryFile.read(url) }
            do {
                let value = try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
                try Task.checkCancellation()
                guard generation == id else { return }
                envelope = value
                filename = url.lastPathComponent
                reading = false
            } catch {
                guard generation == id else { return }
                reading = false
                self.error = "The selected recovery file could not be read. Choose its original JSON file and try again."
            }
        }
    }
}
