// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI
import UniformTypeIdentifiers

/// Settings › Backups: when the library was last backed up, one button to back up now, the saved
/// backups and exports, and the pages for exporting, recovery copies and restoring.
struct DesktopBackupsView: View {
    let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @State private var artifacts: [DesktopArtifact] = []
    @State private var backupStatus: GenerationStatus?
    @State private var exportStatus: GenerationStatus?
    @State private var loaded = false
    @State private var creating = false
    @State private var generation = UUID()
    @State private var latestRead = UUID()
    @State private var readProblem: String?
    @State private var problem: String?
    @State private var saving: DesktopArtifact?
    @State private var downloadID: UUID?
    @State private var download: Task<Void, Never>?
    @State private var downloadedBytes: Int64 = 0
    @State private var savedURL: URL?
    @State private var readableConsent: DesktopArtifact?
    @State private var saveReadableExport = false
    @State private var page: Page?
    private let downloader = DesktopArtifactDownloader()

    enum Page: String, Identifiable {
        case export, recoveryCopies, restore, moveGuide
        var id: String {
            rawValue
        }
    }

    /// `initialArtifacts` shows saved files before the first read; previews and renders use it.
    init(context: DesktopAPIContext? = nil, initialArtifacts: [DesktopArtifact]? = nil) {
        self.context = context
        _artifacts = State(initialValue: initialArtifacts ?? [])
        _loaded = State(initialValue: initialArtifacts != nil)
    }

    private var running: Bool {
        backupStatus?.running == true || exportStatus?.running == true
    }

    private struct Poll: Equatable {
        let context: UInt64?
        let generation: UUID
        let page: Page?
    }

    private var poll: Poll { Poll(context: context?.id, generation: generation, page: page) }
    private var interval: Duration { running ? .seconds(2) : .seconds(60) }

    private var emptyFilesTitle: String {
        if readProblem != nil { return "Saved files unavailable" }
        if running { return "Preparing your file…" }
        return loaded ? "Nothing saved yet" : "Loading…"
    }

    /// Without an open library there is nothing to read; restoring and the copies on this Mac still work.
    private var closed: Bool {
        context == nil && !loaded && !store.state.canOpenLibrary
    }

    var body: some View {
        DesktopSettingsPane {
            if closed {
                DesktopClosedLibraryCard(message: "Your saved backups show here once your library opens.")
            } else {
                library
            }
            more
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
        }
        .desktopSettingsKeepsCurrent(every: { interval }, id: poll) {
            if page == nil { await refresh() }
        }
        .desktopPage(item: $page) { destination($0) }
        .confirmationDialog(
            saveReadableExport ? "Save a readable copy?" : "Save a copy that isn’t fully encrypted?",
            isPresented: Binding(get: { readableConsent != nil }, set: { if !$0 { readableConsent = nil } })
        ) {
            if let artifact = readableConsent {
                Button("Choose Where to Save") {
                    readableConsent = nil
                    chooseDestination(artifact, readableExport: saveReadableExport)
                }
            }
        } message: {
            Text(saveReadableExport
                ? "Anyone with the saved file can read your information without a recovery code. Save it somewhere safe. Your library stays encrypted."
                : "Parts of this file aren’t encrypted, so anyone with it may read them. Save it somewhere safe.")
        }
        .onDisappear { download?.cancel() }
    }

    @ViewBuilder private var library: some View {
        statusCard
        DesktopSection(title: "Saved backups and exports", footnote: savedFootnote) {
            if artifacts.isEmpty {
                DesktopRowGroup {
                    DesktopSettingsRow(title: emptyFilesTitle, symbol: "tray")
                }
            } else {
                DesktopRowGroup {
                    ForEach(Array(artifacts.enumerated()), id: \.element.id) { index, artifact in
                        if index > 0 { DesktopRowSeparator() }
                        artifactRow(artifact)
                    }
                }
            }
            if let saving { downloadProgress(saving) }
            if let savedURL {
                HStack {
                    DesktopInlineNotice(tone: .success, text: "Copy saved on this Mac.")
                    Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([savedURL]) }
                        .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                }
            }
        }
    }

    private var more: some View {
        DesktopSection(title: "More") {
            DesktopRowGroup {
                if !closed {
                    DesktopSettingsRow(
                        title: "Export your information",
                        detail: "Save your library as readable files to use elsewhere.",
                        symbol: "square.and.arrow.up",
                        open: { page = .export }
                    )
                    DesktopRowSeparator()
                }
                DesktopSettingsRow(
                    title: "Recovery copies",
                    detail: "Copies Omnesis keeps on this Mac before updates and restores.",
                    symbol: "clock.arrow.circlepath",
                    open: { page = .recoveryCopies }
                )
                if store.state.mode == "home" {
                    DesktopRowSeparator()
                    DesktopSettingsRow(
                        title: "Move a library to another Mac",
                        detail: "How to transfer a backup and reconnect your devices.",
                        symbol: "laptopcomputer.and.arrow.down",
                        open: { page = .moveGuide }
                    )
                    DesktopRowSeparator()
                    DesktopSettingsRow(
                        title: "Restore from a backup",
                        detail: "Replace this library with one you saved earlier.",
                        symbol: "arrow.uturn.backward.circle",
                        open: { page = .restore }
                    )
                }
            }
        }
    }

    private var savedFootnote: String? {
        store.state.mode == "home" ? "These stay on this Mac until you save a copy elsewhere."
            : "These are kept on \(store.state.homeName ?? "your library computer"). Save a copy to keep one on this Mac."
    }

    // MARK: Status

    private var libraryComputer: String {
        store.state.mode == "joined" ? store.state.homeName ?? "your library computer" : "this Mac"
    }

    @ViewBuilder
    private var statusCard: some View {
        let latest = artifacts.filter { $0.kind == "backup" }.max { ($0.createdDate ?? .distantPast) < ($1.createdDate ?? .distantPast) }
        if let readProblem {
            DesktopStatusCard(kind: .attention, title: "Backup status is unavailable", message: readProblem)
                .accessibilityIdentifier("backup-status")
        } else if backupStatus?.running == true {
            DesktopStatusCard(kind: .working, title: "Backing up your library…", message: "You can keep using Omnesis.")
                .accessibilityIdentifier("backup-status")
        } else if let result = backupStatus?.lastResult, !result.ok {
            DesktopStatusCard(kind: .failed, title: "The last backup didn’t finish", message: "Check the free space on your library’s computer, then try again.") {
                backUpButton("Try Again")
            }
            .accessibilityIdentifier("backup-status")
        } else if let latest, !latest.valid {
            DesktopStatusCard(kind: .attention, title: "Omnesis couldn’t check the latest backup", message: "Make another backup before relying on this copy.") {
                backUpButton("Back Up Now")
            }
            .accessibilityIdentifier("backup-status")
        } else if let latest {
            DesktopStatusCard(
                kind: latest.requiresReadableContentConsent || latest.createdDate == nil ? .attention : .ready,
                title: Self.backupTitle(latest.createdDate),
                message: Self.fileDetails(latest)
            ) { backUpButton("Back Up Now") }
                .accessibilityIdentifier("backup-status")
        } else if loaded {
            DesktopStatusCard(kind: .attention, title: "No backup yet", message: "Back up so you can restore your library if \(libraryComputer) fails.") {
                backUpButton("Back Up Now")
            }
            .accessibilityIdentifier("backup-status")
        } else {
            DesktopStatusCard(kind: .working, title: "Checking your backups…") { backUpButton("Back Up Now") }
                .accessibilityIdentifier("backup-status")
        }
    }

    static func backupTitle(_ date: Date?) -> String {
        guard let date else { return "Backup date unavailable" }
        // Clocks on a joined Mac and its library computer can disagree.
        if date > Date() { return "Backup dated \(date.formatted(date: .abbreviated, time: .shortened))" }
        return "Backed up \(date.formatted(.relative(presentation: .named)))"
    }

    private static func fileDetails(_ artifact: DesktopArtifact) -> String {
        let size = ByteCountFormatter.string(fromByteCount: artifact.bytes, countStyle: .file)
        if !artifact.encrypted { return "\(size) · Not fully encrypted" }
        return "\(size) · \(artifact.requiresReadableContentConsent ? "Encryption unverified" : "Encrypted")"
    }

    private func backUpButton(_ title: String) -> some View {
        DesktopActionButton(title: title, workingTitle: "Starting…", doneTitle: "Started", primary: true, identifier: "backup-create") {
            _ = try await create(kind: "backup", format: nil)
        }
        .disabled(store.api == nil || creating || saving != nil || running)
    }

    // MARK: Saved files

    private func artifactRow(_ artifact: DesktopArtifact) -> some View {
        let date = artifact.createdDate?.formatted(date: .abbreviated, time: .shortened) ?? "Date unknown"
        let name = artifact.kind == "backup" ? "Backup" : "Export" + (artifact.format.map { " · \($0.uppercased())" } ?? "")
        return DesktopSettingsRow(
            title: "\(name) · \(date)",
            detail: Self.fileDetails(artifact)
                + (artifact.valid ? "" : " · Omnesis can’t read this file’s details, so it can’t save a copy."),
            symbol: artifact.kind == "backup" ? "externaldrive" : "doc.text"
        ) {
            if artifact.valid { artifactMenu(artifact, name: "\(name) · \(date)") }
        }
    }

    private func artifactMenu(_ artifact: DesktopArtifact, name: String) -> some View {
        Menu {
            Button("Save a Copy…") {
                saveReadableExport = false
                if artifact.requiresReadableContentConsent { readableConsent = artifact } else { chooseDestination(artifact) }
            }
            if artifact.kind == "export", artifact.encrypted {
                Button("Save a Readable Copy…") {
                    saveReadableExport = true
                    readableConsent = artifact
                }
            }
        } label: { Text("Save Copy") }
            .menuStyle(.borderlessButton).fixedSize()
            .disabled(saving != nil)
            .accessibilityLabel("Save Copy of \(name)")
            .accessibilityIdentifier("backup-actions-" + artifact.id)
    }

    private func downloadProgress(_ artifact: DesktopArtifact) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            DesktopActivityIndicator().controlSize(.small)
            Text(downloadedBytes > 0
                ? "Saving a copy… \(ByteCountFormatter.string(fromByteCount: downloadedBytes, countStyle: .file))" : "Saving a copy…")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            Spacer()
            Button("Cancel") { download?.cancel() }
        }
    }

    // MARK: Pages

    @ViewBuilder
    private func destination(_ page: Page) -> some View {
        switch page {
        case .export:
            DesktopExportPage(
                running: exportStatus?.running == true,
                failed: exportStatus?.lastResult?.ok == false,
                completedID: exportStatus?.lastResult?.ok == true ? exportStatus?.lastResult?.exportId : nil
            ) { format in
                try await create(kind: "export", format: format)
            }
            // Navigation can suspend the presenting page's task while the export page is visible.
            .desktopSettingsKeepsCurrent(every: { interval }, id: poll) {
                if self.page == .export { await refresh() }
            }
        case .recoveryCopies:
            DesktopSettingsSubpage(
                title: "Recovery copies",
                subtitle: store.state.mode == "joined"
                    ? "These protect the setup of this Mac. Your library and its backups are on \(store.state.homeName ?? "your library computer")."
                    : "Omnesis keeps these on this Mac before updates and restores. They are separate from your backups."
            ) {
                DesktopRecoveryCopiesSection()
            }
        case .moveGuide:
            DesktopLibraryMoveGuide()
        case .restore:
            DesktopRestoreBackupView(flow: DesktopRestoreBackupFlow(of: store))
        }
    }

    // MARK: Requests

    private func refresh() async {
        guard let context, context.isCurrent, !creating, !Task.isCancelled else { return }
        let read = UUID()
        latestRead = read
        do {
            async let backup: GenerationStatus = context.request("GET", "admin/backup/status")
            async let exported: GenerationStatus = context.request("GET", "admin/export/status")
            let statuses = try await (backup, exported)
            guard latestRead == read else { return }
            // The gateway publishes the file before reporting completion. A concurrent list could
            // miss that file just as both statuses switch the next refresh to the idle interval.
            let catalog: Catalog = try await context.request("GET", "admin/artifacts")
            guard context.isCurrent, !Task.isCancelled, latestRead == read else { return }
            artifacts = catalog.items.sorted { ($0.createdDate ?? .distantPast) > ($1.createdDate ?? .distantPast) }
            backupStatus = statuses.0
            exportStatus = statuses.1
            loaded = true
            readProblem = nil
        } catch is CancellationError {} catch {
            guard context.isCurrent, !Task.isCancelled, latestRead == read else { return }
            readProblem = DesktopSettingsError.sentence(error, "Omnesis couldn’t read your backups. It will try again shortly.")
        }
    }

    private func create(kind: String, format: String?) async throws -> String? {
        guard let context, context.isCurrent, !creating else { throw CancellationError() }
        creating = true
        defer { creating = false }
        let receipt: Started
        do {
            receipt = try await context.request(
                "POST",
                kind == "backup" ? "admin/backup" : "admin/export",
                body: format.map { ["format": $0] } ?? [:]
            )
            try context.check()
            problem = nil
        } catch {
            throw DesktopSettingsError.failure(error, kind == "backup" ? "The backup didn’t start. Try again." : "The export didn’t start. Try again.")
        }
        // Retire pre-start reads and wake the visible page immediately, even during its minute-long idle wait.
        latestRead = UUID()
        let started = GenerationStatus(running: true, lastResult: nil)
        if kind == "backup" { backupStatus = started } else { exportStatus = started }
        generation = UUID()
        return receipt.exportId
    }

    private func chooseDestination(_ artifact: DesktopArtifact, readableExport: Bool = false) {
        guard let context, context.isCurrent, artifact.valid, saving == nil else { return }
        let name = readableExport ? artifact.suggestedFilename
            .replacingOccurrences(of: ".tar", with: "-readable.tar") : artifact.suggestedFilename
        guard let destination = DesktopFilePanel.save(name: name, type: UTType(filenameExtension: "tar") ?? .data),
              context.isCurrent else { return }
        let operationID = UUID()
        downloadID = operationID
        saving = artifact
        downloadedBytes = 0
        savedURL = nil
        problem = nil
        let receipt = DesktopArtifactSaveReceipt()
        download = context.run { scope in
            var failure: Error?
            do {
                try await scope.perform { api in try await downloader.save(
                    artifact,
                    api: api,
                    destination: destination,
                    readableExport: readableExport,
                    didCommit: { receipt.record($0) }
                ) { count in
                    Task { @MainActor in if scope.isCurrent, downloadID == operationID { downloadedBytes = count } }
                } }
            } catch { failure = error }
            guard downloadID == operationID else { return }
            if scope.isCurrent {
                if let copy = receipt.committedCopy {
                    savedURL = copy.destination
                    downloadedBytes = copy.bytes
                    problem = nil
                } else if failure is CancellationError {
                    problem = "Saving was canceled. No copy was saved."
                } else if let failure {
                    problem = DesktopStepUpMessage.readableCopy(failure)
                        ?? DesktopSettingsError.sentence(failure, DesktopSaveProblem.sentence(failure))
                }
            }
            saving = nil
            downloadID = nil
            download = nil
        }
    }

    private struct Catalog: Decodable { let items: [DesktopArtifact] }
    private struct Started: Decodable { let backupId: String?
        let exportId: String?
    }

    private struct GenerationStatus: Decodable {
        let running: Bool
        let lastResult: Result?
        struct Result: Decodable {
            let ok: Bool
            let exportId: String?
            let error: String?
        }
    }
}

/// Exporting the library as readable files: choose a format, then one button.
private struct DesktopExportPage: View {
    let running: Bool
    let failed: Bool
    let completedID: String?
    let start: (String) async throws -> String?
    @Environment(\.dismiss) private var dismiss
    @State private var requestedID: String?
    @State private var format = "json"

    var body: some View {
        DesktopSettingsSubpage(
            title: "Export your information",
            subtitle: "Creates files you can open in other apps. When it’s ready, save a copy from Backups."
        ) {
            if running {
                DesktopStatusCard(kind: .working, title: "Exporting…", message: "It appears under Saved backups and exports when ready.")
            } else if failed {
                DesktopStatusCard(kind: .failed, title: "The last export didn’t finish", message: "Check the free space on your library’s computer, then try again.")
            }
            if !running, let requestedID, requestedID == completedID {
                DesktopStatusCard(kind: .ready, title: "Your export is ready", message: "Save a copy from Backups.") {
                    Button("Show in Backups") { dismiss() }
                }
            }
            DesktopSection(title: "Format") {
                DesktopRadioGroup(title: "Format", selection: $format, choices: [
                    DesktopRadioChoice(value: "json", title: "Everything, as JSON"),
                    DesktopRadioChoice(value: "csv", title: "A list and numbers, as CSV"),
                ])
                .disabled(running)
                .onChange(of: format) { requestedID = nil }
                Text(format == "json" ? "Every document with its full content." : "A table of your documents and measurements, for spreadsheets.")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }
            DesktopActionButton(title: "Create Export", workingTitle: "Starting…", doneTitle: "Started", primary: true, alignment: .leading, identifier: "export-create") {
                requestedID = try await start(format)
            }
            .disabled(running)
        }
    }
}

/// Both Macs use the ordinary backup and verified restore flows. The guide has no authority
/// to stop a service, replace a store or retire the original library.
struct DesktopLibraryMoveGuide: View {
    private func step(title: String, detail: String, symbol: String) -> some View {
        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
            Image(systemName: symbol).foregroundStyle(DesktopTheme.accent).frame(width: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                Text(detail).foregroundStyle(DesktopTheme.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.vertical, DesktopDesignTokens.Space.small)
    }

    var body: some View {
        DesktopSettingsSubpage(
            title: "Move a library to another Mac",
            subtitle: "A backup copies your data. Each Mac keeps its own identity and connections."
        ) {
            DesktopSection(title: "On the original Mac") {
                DesktopRowGroup {
                    step(
                        title: "Save your recovery file and code",
                        detail: "Check Settings → General → Recovery key before making a backup. Keep the code separate from the file.",
                        symbol: "key"
                    )
                    DesktopRowSeparator()
                    step(
                        title: "Save an encrypted backup",
                        detail: "In Backups, choose Back Up Now. Wait for it to finish, then use Save Copy on the new encrypted backup. Transfer it and the recovery file securely.",
                        symbol: "externaldrive"
                    )
                    DesktopRowSeparator()
                    step(
                        title: "Stop Omnesis on this Mac",
                        detail: "Use Settings → General → Stop Omnesis on this Mac. Leave it stopped and keep the original library until you verify the new one.",
                        symbol: "stop.circle"
                    )
                }
            }
            DesktopSection(title: "On the new Mac") {
                DesktopRowGroup {
                    step(
                        title: "Set up an empty library on the new Mac",
                        detail: "In Settings → Backups, choose Restore from a backup. Unlock the backup and check the preview. Restoring replaces the destination library.",
                        symbol: "arrow.uturn.backward.circle"
                    )
                    DesktopRowSeparator()
                    step(
                        title: "Start and verify the restored library",
                        detail: "Check your documents and chats. Reconnect devices and assistants, review model choices, then check source locations and permissions before resuming collection.",
                        symbol: "checkmark.circle"
                    )
                }
            }
        }
    }
}
