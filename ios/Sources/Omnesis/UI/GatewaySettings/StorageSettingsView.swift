// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the gateway's data takes on disk, the limit on it, and the ways to make it smaller.
@available(iOS 17.0, *)
struct StorageSettingsView: View {
    @Environment(AppStore.self) private var store
    @State private var resource: GatewaySettingsResource<StorageSnapshot>
    @State private var limit = ""
    @State private var limitProblem = false
    @FocusState private var editingLimit: Bool

    init(resource: GatewaySettingsResource<StorageSnapshot>? = nil) {
        _resource = State(initialValue: resource ?? .init())
        _limit = State(initialValue: StorageSnapshot.limitText(resource?.value?.policy?.maxBytes))
    }

    var body: some View {
        GatewaySettingsScaffold(
            title: "Storage",
            context: "load storage",
            resource: resource,
            interval: { $0?.pending == true ? .milliseconds(2500) : .seconds(30) },
            read: { try await $0.storage() },
            content: sections
        )
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: resource.value?.policy?.maxBytes) { _, bytes in
            if !editingLimit { limit = StorageSnapshot.limitText(bytes) }
        }
    }

    @ViewBuilder
    private func sections(_ value: StorageSnapshot) -> some View {
        StoragePressureSection(pressure: value.pressure)
        diskSection(value)
        limitSection(value)
        sourcesSection(value)
        filesSection(value)
        cleanupSection(value)
    }

    private func diskSection(_ value: StorageSnapshot) -> some View {
        Section {
            LabeledContent("Omnesis files", value: gatewayBytes(value.physical?.totalBytes ?? value.pressure.usageBytes))
            ForEach(Array((value.pressure.volumes ?? []).enumerated()), id: \.offset) { _, volume in
                VStack(alignment: .leading, spacing: 6) {
                    LabeledContent("Gateway disk", value: String(localized:
                        "\(gatewayBytes(volume.availableBytes)) available of \(gatewayBytes(volume.totalBytes))"))
                    ProgressView(value: volume.usedShare).tint(value.pressure.state == "normal" ? Theme.accent : Theme.warning)
                }
            }
            Button {
                Task {
                    guard let admin = store.admin else { return }
                    await resource.perform("measure") { try await admin.measureStorage() }
                }
            } label: {
                HStack {
                    Text(value.accounting?.refreshing == true
                        ? String(localized: "Measuring storage…")
                        : String(localized: "Measure again"))
                    if value.accounting?.refreshing == true {
                        Spacer()
                        ProgressView()
                    }
                }
            }
            .disabled(resource.busy != nil || value.accounting?.refreshing == true)
            if let error = value.accounting?.error { GatewaySettingsNote(text: error, tint: Theme.danger) }
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func limitSection(_ value: StorageSnapshot) -> some View {
        Section {
            HStack {
                TextField("No custom limit", text: $limit)
                    .keyboardType(.decimalPad)
                    .focused($editingLimit)
                Text(verbatim: "GiB").foregroundStyle(Theme.textSecondary)
                Button("Save") { saveLimit() }
                    .buttonStyle(.borderless)
                    .disabled(resource.busy != nil || limit == StorageSnapshot.limitText(value.policy?.maxBytes))
            }
            if limitProblem {
                GatewaySettingsNote(
                    text: String(localized: "Enter a positive storage limit, or clear the field to use disk protection."),
                    tint: Theme.danger
                )
            }
        } header: {
            Text(String(localized: "Omnesis storage limit"))
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if value.policy?.maxBytes != nil { Text(String(localized: "Sync pauses when Omnesis reaches this limit.")) }
                if let percent = value.policy?.maxDiskUsedPercent {
                    Text(String(localized: """
                    Disk protection is always on: sync pauses at \((percent / 100).formatted(.percent)) disk \
                    usage.
                    """))
                }
            }
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func sourcesSection(_ value: StorageSnapshot) -> some View {
        let totals = value.sourceTotals()
        let largest = max(1, totals.map(\.bytes).max() ?? 1)
        return Section {
            if totals.isEmpty { GatewaySettingsNote(text: String(localized: "No source documents are stored.")) }
            ForEach(totals) { total in
                NavigationLink {
                    StorageSourceView(sourceId: total.id, resource: resource)
                } label: {
                    HStack(spacing: 12) {
                        SourceIconView(sourceId: total.id, store: store, size: 26)
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(store.storageName(total.id)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                                Spacer()
                                Text(gatewayBytes(total.bytes)).foregroundStyle(Theme.textSecondary).monospacedDigit()
                            }
                            // Two accounts of one source share a name.
                            Text(verbatim: total.id)
                                .font(.caption)
                                .foregroundStyle(Theme.textSecondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            ProgressView(value: Double(total.bytes) / Double(largest)).tint(Theme.accent)
                            if let days = value.retentionDays(total.id) {
                                Text(String(localized: "Keeps \(days.formatted()) days"))
                                    .font(.caption).foregroundStyle(Theme.textSecondary)
                            }
                            if value.visibleTrims(total.id).contains(where: \.active) {
                                Text(String(localized: "Trimming…")).font(.caption).foregroundStyle(Theme.warning)
                            }
                        }
                    }
                }
            }
        } header: {
            Text(String(localized: "By source"))
        } footer: {
            Text(String(localized: """
            Totals estimate stored documents, vector payload, indexed text and each source’s share of the lexical \
            index. Shared database space, graph files and analytics are excluded. Measurements can lag recent \
            changes.
            """))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    @ViewBuilder
    private func filesSection(_ value: StorageSnapshot) -> some View {
        if let stores = value.physical?.stores, !stores.isEmpty {
            Section("On disk") {
                ForEach(stores, id: \.id) { LabeledContent($0.label ?? $0.id, value: gatewayBytes($0.bytes)) }
            }
            .listRowBackground(Theme.bgSecondary)
        }
    }

    private func cleanupSection(_ value: StorageSnapshot) -> some View {
        Section {
            ForEach(value.visibleCleanups()) { job in
                StorageCleanupRow(job: job, busy: resource.busy != nil) { cancel(job) }
            }
            NavigationLink("Clean up old files") { StorageCleanupView(resource: resource) }
        } header: {
            Text(String(localized: "Clean up"))
        } footer: {
            Text(String(localized: "This is a one-off cleanup. Existing retention settings stay the same."))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func saveLimit() {
        let cleared = limit.trimmingCharacters(in: .whitespaces).isEmpty
        let bytes = cleared ? nil : StorageSnapshot.limitBytes(limit)
        limitProblem = !cleared && bytes == nil
        guard !limitProblem, let admin = store.admin else { return }
        editingLimit = false
        Task {
            await resource.perform("limit") { try await admin.setStorageLimit(bytes) }
        }
    }

    private func cancel(_ job: StorageSnapshot.CleanupJob) {
        guard let admin = store.admin else { return }
        Task {
            await resource.perform("cancel") {
                _ = try await admin.cancelStorageCleanup(id: job.id)
                return try await admin.storage()
            }
        }
    }
}

@available(iOS 17.0, *)
extension AppStore {
    /// A source's name, as the gateway describes it.
    func storageName(_ sourceId: String) -> String {
        sourceLabel(forSourceId: sourceId) ?? sourceDisplayName(forType: sourceTypeOf(sourceId))
    }
}

extension StorageSnapshot.Volume {
    var usedShare: Double {
        totalBytes > 0 ? min(1, max(0, 1 - Double(availableBytes) / Double(totalBytes))) : 0
    }
}

/// Why sync is paused, or about to be.
@available(iOS 17.0, *)
private struct StoragePressureSection: View {
    let pressure: StorageSnapshot.Pressure

    var body: some View {
        if pressure.state != "normal" {
            Section {
                Label {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(title).font(.body.weight(.semibold))
                        ForEach(pressure.reasons ?? [], id: \.self) { reason in
                            if let text = sentence(reason) { Text(text).font(.footnote) }
                        }
                        if pressure.state == "blocked" {
                            Text(String(localized:
                                """
                                Sync and other work that uses more space are paused. Free disk space or raise \
                                your gateway limit to resume.
                                """))
                                .font(.footnote)
                        }
                    }
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(pressure.state == "blocked" ? Theme.danger : Theme.warning)
                }
            }
            .listRowBackground(Theme.bgSecondary)
        }
    }

    private var title: String {
        switch pressure.state {
        case "blocked": String(localized: "Storage protection is active")
        case "warning": String(localized: "Storage is getting low")
        default: String(localized: "Storage measurement is unavailable")
        }
    }

    private func sentence(_ reason: String) -> String? {
        switch reason {
        case "quota": String(localized: "Omnesis reached your storage limit.")
        case "disk-used": String(localized: "A gateway disk is nearly full.")
        case "disk-reserve": String(localized: "Available space is below the safety reserve.")
        default: nil
        }
    }
}

/// One clean-up, running or just ended.
@available(iOS 17.0, *)
private struct StorageCleanupRow: View {
    let job: StorageSnapshot.CleanupJob
    let busy: Bool
    let cancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(StorageCleanupTarget.title(job.target)).font(.body.weight(.medium))
                Spacer()
                if job.active { ProgressView() }
            }
            Text(state).font(.footnote).foregroundStyle(job.state == "failed" ? Theme.danger : Theme.textSecondary)
            Text(counts).font(.footnote).foregroundStyle(Theme.textSecondary).monospacedDigit()
            if job.active {
                Button("Stop cleanup", role: .destructive, action: cancel)
                    .buttonStyle(.borderless)
                    .disabled(busy || job.cancelRequested == true)
            }
        }
    }

    private var state: String {
        if job.active, job.cancelRequested == true {
            return String(localized: "Stopping after the current cleanup finishes. Already removed items stay removed.")
        }
        if job.state == "failed", job.active { return String(localized: "Cleanup paused; retrying automatically") }
        return switch job.state {
        case "queued": String(localized: "Waiting to start")
        case "running": String(localized: "Cleaning up…")
        case "completed": String(localized: "Cleanup finished")
        case "cancelled": String(localized: "Cleanup cancelled. Already removed items stay removed.")
        case "failed": job.error ?? String(localized: "Cleanup failed")
        default: job.state
        }
    }

    private var counts: String {
        let removed = (job.removed ?? 0).formatted()
        let kept = (job.protected ?? 0).formatted()
        let freed = gatewayBytes(job.removedBytesEstimate ?? 0)
        return String(localized: "\(removed) removed (\(freed)), \(kept) protected, \((job.scanned ?? 0).formatted()) checked")
    }
}

extension StorageCleanupTarget {
    static func title(_ target: String) -> String {
        switch StorageCleanupTarget(rawValue: target) {
        case .backups: String(localized: "Backups")
        case .conversations: String(localized: "Chat history")
        case .brainTranscripts: String(localized: "Brain run logs")
        case nil: target
        }
    }

    var explanation: String {
        switch self {
        case .backups: String(localized:
                "Remove completed backups before the selected date. Backups that are running or incomplete are always kept.")
        case .conversations: String(localized:
                """
                Remove chat history whose last activity was before the selected date. Pinned, permanent and \
                active conversations are kept.
                """)
        case .brainTranscripts: String(localized:
                """
                Remove saved logs for Brain runs that finished before the selected date. Running and unfinished \
                runs are kept. Knowledge and tasks are kept.
                """)
        }
    }
}
#endif
