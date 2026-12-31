// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// Settings › Storage: how much room the library has, its size limit, how long each source's
/// history is kept, and removing older history. The measurement stays current while shown.
struct DesktopStorageView: View {
    let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @State private var snapshot: DesktopStorageSnapshot?
    @State private var quota = ""
    @State private var noQuota = true
    @State private var draft: RetentionChange?
    @State private var retentionChange: RetentionChange?
    @State private var target = "backups"
    @State private var before = Calendar.current.date(byAdding: .month, value: -3, to: Date()) ?? Date()
    @State private var confirmingCleanup = false
    @State private var working = false
    @State private var readProblem: String?
    @State private var problem: String?
    @State private var notice: String?

    /// A source's history choice waiting for confirmation.
    struct RetentionChange: Identifiable, Equatable {
        let sourceId: String
        let name: String
        let days: Int?
        let previous: Int?
        let openedAt = Date()
        var id: String {
            sourceId
        }
    }

    static let retentionChoices: [Int?] = [nil, 30, 90, 180, 365]

    init(snapshot: DesktopStorageSnapshot? = nil, context: DesktopAPIContext? = nil) {
        self.context = context
        _snapshot = State(initialValue: snapshot)
        _noQuota = State(initialValue: snapshot?.policy.maxBytes == nil)
        _quota = State(initialValue: snapshot?.policy.maxBytes.map { Self.gibibytes($0) } ?? "")
    }

    var body: some View {
        DesktopRecordingReviewScope { notice in
            content(recordingReview: notice)
        }
    }

    private func content(recordingReview: DesktopRecordingReviewContent) -> some View {
        DesktopSettingsPane {
            recordingReview
            if store.state.mode == "joined" {
                Text(
                    "Disk space is measured on the computer hosting your library. Size limits and history settings apply to all connected devices."
                )
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
            usageCard
            DesktopSection(
                title: "Size limit",
                footnote: snapshot?.diskRule ?? "Omnesis always keeps some free space on the disk, with or without a limit."
            ) {
                DesktopRowGroup {
                    DesktopSettingsRow(
                        title: "Library size",
                        detail: noQuota ? "Uses free disk space as needed." : "Pauses collection at this size."
                    ) {
                        HStack(spacing: DesktopDesignTokens.Space.small) {
                            if !noQuota {
                                TextField("Library limit (GiB)", text: $quota)
                                    .desktopField().frame(width: 70).multilineTextAlignment(.trailing)
                                    .accessibilityLabel("Library limit (GiB)")
                                    .accessibilityIdentifier("storage-limit-size")
                                Text("GiB").font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                            }
                            Picker("Library size", selection: $noQuota) {
                                Text("No limit").tag(true)
                                Text("Limit").tag(false)
                            }
                            .pickerStyle(.segmented).labelsHidden().frame(width: 150)
                        }
                    }
                }
                if !noQuota, DesktopStorageSnapshot.quotaBytes(gibibytes: quota) == nil {
                    DesktopInlineNotice(tone: .error, text: "Enter a size in GiB, for example 50.")
                }
                DesktopActionButton(
                    title: "Save Limit",
                    workingTitle: "Saving…",
                    doneTitle: "Saved",
                    primary: quotaChanged,
                    alignment: .leading,
                    identifier: "storage-save-limit"
                ) {
                    try await saveQuota()
                }
                .disabled(working || snapshot == nil || !quotaChanged ||
                    (!noQuota && DesktopStorageSnapshot.quotaBytes(gibibytes: quota) == nil))
            }
            if let usage = snapshot?.usage { DesktopStorageUsage(usage: usage, name: store.sourceDistinctName) }
            sourceRetention
            cleanupSection
            if let notice { DesktopInlineNotice(tone: .success, text: notice) }
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
        }
        .desktopSettingsKeepsCurrent(
            every: { readProblem != nil || snapshot?.moving != false ? .seconds(3) : .seconds(60) },
            id: context?.id
        ) { if !working { await refresh() } }
        .onChange(of: context?.id) {
            draft = nil
            retentionChange = nil
        }
        .confirmationDialog(
            retentionChange?.days == nil ? "Keep all history from \(retentionChange?.name ?? "this source")?"
                : "Remove history older than \(retentionChange.map { Self.label(days: $0.days) } ?? "")?",
            isPresented: Binding(get: { retentionChange != nil }, set: { if !$0 { retentionChange = nil } }),
            presenting: retentionChange
        ) { change in
            Button(change.days == nil ? "Keep Everything" : "Remove Older History", role: change.days == nil ? nil : .destructive) {
                retentionChange = nil
                draft = nil
                context?.run { _ in await saveRetention(change) }
            }
            .accessibilityIdentifier("storage-confirm-retention")
        } message: { change in
            Text(change.days == nil
                ? "Omnesis stops removing history from \(change.name). History already removed doesn’t come back."
                :
                "Omnesis removes what it saved from \(change.name) older than \(Self.label(days: change.days)), now and from then on. The original app keeps its own copy. This can’t be undone.")
        }
        .confirmationDialog("Permanently remove older history?", isPresented: $confirmingCleanup) {
            Button("Remove Older History", role: .destructive) { context?.run { _ in await cleanup() } }
                .accessibilityIdentifier("storage-confirm-cleanup")
        } message: {
            Text("Removes \(targetName) from before \(before.formatted(date: .abbreviated, time: .omitted)). This can’t be undone.")
        }
    }

    // MARK: Usage

    @ViewBuilder
    private var usageCard: some View {
        if let readProblem {
            DesktopStatusCard(kind: .attention, title: "Storage details aren’t up to date", message: readProblem)
                .accessibilityIdentifier("storage-status")
        } else if let snapshot {
            let used = snapshot.pressure.usageBytes.map { DesktopStorageSnapshot.size($0) }
            let measured = snapshot.pressure.measuredAt.map {
                Date(timeIntervalSince1970: $0 / 1000).formatted(.relative(presentation: .named))
            }
            let limit = snapshot.policy.maxBytes.map { DesktopStorageSnapshot.size($0) }
            let usage = used.map { used in limit.map { "Using \(used) of your \($0) limit." } ?? "Using \(used)." }
            let disk = Self.diskLine(snapshot.pressure.volumes ?? [])
            let detail = [[used.map { "Using \($0)" }, measured.map { "measured \($0)" }].compactMap(\.self).joined(separator: " · "), disk]
                .compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: "\n")
            switch snapshot.pressure.state {
            case "normal":
                DesktopStatusCard(kind: .ready, title: "There’s room for new information", message: detail.isEmpty ? nil : detail)
                    .accessibilityIdentifier("storage-status")
            case "warning":
                DesktopStatusCard(
                    kind: .attention,
                    title: "Storage is running low",
                    message: [usage, disk, snapshot.pressure.nextStep].compactMap(\.self).joined(separator: " ")
                )
                .accessibilityIdentifier("storage-status")
            case "blocked":
                DesktopStatusCard(
                    kind: .failed,
                    title: "Collection is paused to protect storage",
                    message: [usage, disk, "Search still works.", snapshot.pressure.nextStep].compactMap(\.self).joined(separator: " ")
                )
                .accessibilityIdentifier("storage-status")
            default:
                DesktopStatusCard(kind: .working, title: "Measuring storage…", message: "This happens by itself in the background.")
                    .accessibilityIdentifier("storage-status")
            }
        } else {
            DesktopStatusCard(kind: .working, title: "Measuring storage…").accessibilityIdentifier("storage-status")
        }
    }

    private var quotaChanged: Bool {
        guard let snapshot else { return false }
        if noQuota { return snapshot.policy.maxBytes != nil }
        guard let bytes = DesktopStorageSnapshot.quotaBytes(gibibytes: quota) else { return true }
        return bytes != snapshot.policy.maxBytes
    }

    /// Free space on each disk the library uses, numbered only when there is more than one.
    static func diskLine(_ volumes: [DesktopStorageSnapshot.Pressure.Volume]) -> String? {
        let lines = volumes.enumerated().map { index, volume in
            let free = DesktopStorageSnapshot.size(volume.availableBytes)
            let total = DesktopStorageSnapshot.size(volume.totalBytes)
            return (volumes.count > 1 ? "Disk \(index + 1): " : "The disk has ") + "\(free) free of \(total)."
        }
        return lines.isEmpty ? nil : lines.joined(separator: " ")
    }

    // MARK: Source history

    @ViewBuilder
    private var sourceRetention: some View {
        if !store.sources.isEmpty {
            let sizes = snapshot?.sourceBytes()
            DesktopSection(
                title: "History from each source",
                footnote: "This changes only what Omnesis keeps. The original app or service is not touched."
            ) {
                DesktopRowGroup {
                    ForEach(Array(store.sources.enumerated()), id: \.element.id) { index, source in
                        if index > 0 { DesktopRowSeparator() }
                        retentionRow(source, sizes: sizes)
                        if let draft, draft.sourceId == source.id {
                            review(draft)
                        }
                    }
                }
            }
        }
    }

    private func retentionRow(_ source: DesktopSource, sizes: [String: Int64]?) -> some View {
        let identity = store.sourceIdentity(source.id, sourceType: source.type)
        let name = identity.name
        let account = store.sourceAccount(source)
        let current = snapshot?.retention.first { $0.sourceId == source.id }?.maxAgeDays
        let size = sizes.map { DesktopStorageSnapshot.size($0[source.id] ?? 0) }
        let removing = snapshot?.trims(sourceId: source.id) == true
        let detail = [account, removing ? "Removing older history…" : size].compactMap(\.self).joined(separator: " · ")
        let selected = draft?.sourceId == source.id ? draft?.days : current
        let choices = Self.retentionChoices.contains(current) ? Self.retentionChoices : Self.retentionChoices + [current]
        return HStack(spacing: DesktopDesignTokens.Space.medium) {
            DesktopIdentityIcon(art: identity.art, size: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                if !detail.isEmpty {
                    Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(1)
                }
            }
            Spacer()
            Picker("Keep history from \(name)", selection: Binding(
                get: { selected },
                set: { days in
                    let label = [name, account].compactMap { $0 }.joined(separator: " · ")
                    draft = days == current ? nil : RetentionChange(sourceId: source.id, name: label, days: days, previous: current)
                }
            )) {
                ForEach(choices, id: \.self) { days in Text(Self.label(days: days)).tag(days) }
            }
            .labelsHidden().frame(width: 150)
            .disabled(working || snapshot == nil)
            .accessibilityIdentifier("storage-retention-" + source.id)
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
    }

    private func review(_ change: RetentionChange) -> some View {
        let current = snapshot?.retention.first { $0.sourceId == change.sourceId }?.maxAgeDays
        return VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if current != change.previous {
                DesktopInlineNotice(tone: .error, text: "This history limit changed elsewhere. Cancel and choose again.")
            } else {
                DesktopRetentionPreview(
                    preview: readProblem == nil ? snapshot?.retentionPreview(
                        sourceId: change.sourceId,
                        days: change.days,
                        now: change.openedAt
                    ) : nil,
                    current: Self.label(days: current), days: change.days
                )
            }
            HStack {
                Spacer()
                Button("Cancel") { draft = nil }.buttonStyle(DesktopButtonStyle())
                Button("Review Change…") { retentionChange = change }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(working || current != change.previous || readProblem != nil)
                    .accessibilityIdentifier("storage-review-retention")
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium)
        .padding(.bottom, DesktopDesignTokens.Space.medium)
    }

    static func label(days: Int?) -> String {
        switch days {
        case nil: "Keep everything"
        case 30: "30 days"
        case 90: "3 months"
        case 180: "6 months"
        case 365: "1 year"
        case let value?: "\(value) days"
        }
    }

    // MARK: Cleanup

    private var targetName: String {
        switch target {
        case "backups": "backups (the newest one stays)"
        case "conversations": "conversations"
        default: "background notes"
        }
    }

    private var cleanupSection: some View {
        DesktopSection(title: "Remove older history") {
            DesktopRowGroup {
                DesktopSettingsRow(title: "What to remove") {
                    Picker("History", selection: $target) {
                        Text("Backups").tag("backups")
                        Text("Conversations").tag("conversations")
                        Text("Background notes").tag("brain-transcripts")
                    }
                    .labelsHidden().frame(width: 180)
                }
                DesktopRowSeparator()
                DesktopSettingsRow(title: "Older than") {
                    DatePicker("Before", selection: $before, in: ...Date(), displayedComponents: .date).labelsHidden()
                }
                ForEach(snapshot?.cleanupJobs ?? []) { job in
                    DesktopRowSeparator()
                    DesktopSettingsRow(
                        title: job.title,
                        detail: job.counts,
                        status: Self.status(job)
                    ) {
                        if job.active {
                            DesktopActionButton(title: "Stop", workingTitle: "Stopping…", identifier: "storage-stop-" + job.id) {
                                try await cancel(job.id)
                            }
                            .disabled(working)
                        }
                    }
                }
            }
            Button(working ? "Working…" : "Review Cleanup…", role: .destructive) { confirmingCleanup = true }
                .disabled(working || snapshot == nil)
                .accessibilityIdentifier("storage-review-cleanup")
        }
    }

    private static func status(_ job: DesktopStorageSnapshot.CleanupJob) -> (DesktopStatusKind, String) {
        if job.active { return (.working, "Running") }
        if job.finished { return (.ready, "Done") }
        return job.state == "cancelled" ? (.off, "Stopped") : (.attention, "Not finished")
    }

    // MARK: Requests

    private static func gibibytes(_ bytes: Int64) -> String {
        let value = Double(bytes) / 1_073_741_824
        return value.rounded() == value ? String(Int(value)) : String(format: "%.1f", value)
    }

    private func refresh() async {
        guard let context, context.isCurrent else { return }
        do {
            let result: DesktopStorageSnapshot = try await context.request("GET", "admin/storage")
            guard context.isCurrent else { return }
            if snapshot == nil || !quotaChanged {
                noQuota = result.policy.maxBytes == nil
                if let bytes = result.policy.maxBytes { quota = Self.gibibytes(bytes) }
            }
            snapshot = result
            readProblem = nil
        } catch is CancellationError {} catch {
            guard context.isCurrent else { return }
            readProblem = DesktopSettingsError.sentence(error, "Omnesis couldn’t measure storage. It will try again shortly.")
        }
    }

    private func saveQuota() async throws {
        guard let context, context.isCurrent else { return }
        let value: Any
        if noQuota { value = NSNull() }
        else {
            guard let bytes = DesktopStorageSnapshot.quotaBytes(gibibytes: quota) else { return }
            value = bytes
        }
        working = true
        notice = nil
        problem = nil
        defer { working = false }
        do {
            snapshot = try await context.request("PATCH", "admin/storage/policy", body: ["maxBytes": value])
            readProblem = nil
        } catch {
            throw DesktopSettingsError.failure(error, "Omnesis couldn’t save the limit. Try again.")
        }
    }

    private func saveRetention(_ change: RetentionChange) async {
        guard let context, context.isCurrent, !working else { return }
        guard let latest = snapshot, readProblem == nil, store.sources.contains(where: { $0.id == change.sourceId }),
              latest.retention.first(where: { $0.sourceId == change.sourceId })?.maxAgeDays == change.previous else {
            problem = "Storage settings changed. Check the current history limit and try again."
            return
        }
        working = true
        notice = nil
        problem = nil
        defer { working = false }
        do {
            snapshot = try await context.request(
                "PATCH", "admin/storage/retention",
                body: ["sourceId": change.sourceId, "maxAgeDays": change.days.map { $0 as Any } ?? NSNull()]
            )
            notice = change.days == nil ? "Omnesis keeps everything from \(change.name)." : "Omnesis keeps \(Self.label(days: change.days)) from \(change.name)."
            readProblem = nil
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t change how long \(change.name) history is kept. Try again.")
        }
    }

    private func cleanup() async {
        guard let context, context.isCurrent else { return }
        working = true
        notice = nil
        problem = nil
        do {
            var body: [String: Any] = ["target": target, "before": DesktopStorageSnapshot.cleanupCutoff(before)]
            if target == "backups" { body["keepNewest"] = true }
            let _: JobReply = try await context.request("POST", "admin/storage/cleanup/jobs", body: body)
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "The cleanup didn’t start. Try again.")
        }
        working = false
        await refresh()
    }

    private func cancel(_ id: String) async throws {
        guard let context, context.isCurrent else { return }
        working = true
        defer { working = false }
        do {
            let _: JobReply = try await context.request("POST", "admin/storage/cleanup/jobs/\(id)/cancel", body: [:])
        } catch {
            throw DesktopSettingsError.failure(error, "Omnesis couldn’t stop the cleanup. Try again.")
        }
        working = false
        await refresh()
    }

    private struct JobReply: Decodable { let job: DesktopStorageSnapshot.CleanupJob }
}
