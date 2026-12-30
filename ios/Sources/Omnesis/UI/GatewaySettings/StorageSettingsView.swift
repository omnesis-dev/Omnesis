// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the gateway's data takes on disk, the limit on it, and the ways to make it smaller.
@available(iOS 17.0, *)
struct StorageSettingsView: View {
    @Environment(AppStore.self) private var store
    @State private var resource: GatewaySettingsResource<StorageSnapshot>

    init(resource: GatewaySettingsResource<StorageSnapshot>? = nil) {
        _resource = State(initialValue: resource ?? .init())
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
    }

    @ViewBuilder
    private func sections(_ value: StorageSnapshot) -> some View {
        Section { StorageUsedHeader(value: value) }
        StoragePressureSection(pressure: value.pressure)
        limitSection(value)
        sourcesSection(value)
        Section {
            NavigationLink { StorageMeasurementView(resource: resource) } label: {
                GroupedRow(
                    title: String(localized: "Storage details"),
                    caption: String(localized: "What each part takes, and how it is measured")
                )
            }
        }
        .groupedRows()
        cleanupSection(value)
    }

    private func limitSection(_ value: StorageSnapshot) -> some View {
        Section {
            NavigationLink { StorageLimitView(resource: resource) } label: {
                GroupedRow(
                    title: String(localized: "Storage limit"),
                    value: value.policy?.maxBytes.map { gatewayBytes($0) } ?? String(localized: "None")
                )
            }
            let disks = value.pressure.volumes ?? []
            ForEach(Array(disks.enumerated()), id: \.offset) { index, volume in
                GroupedRow(
                    title: disks.count > 1
                        ? String(localized: "Gateway disk \((index + 1).formatted())")
                        : String(localized: "Gateway disk"),
                    caption: String(localized: "\(gatewayBytes(volume.availableBytes)) free of \(gatewayBytes(volume.totalBytes))")
                )
            }
        } footer: {
            if let percent = value.policy?.maxDiskUsedPercent {
                Text(String(localized: "Sync also pauses when the disk is \((percent / 100).formatted(.percent)) full."))
            }
        }
        .groupedRows()
    }

    private func sourcesSection(_ value: StorageSnapshot) -> some View {
        let totals = value.sourceTotals()
        return Section {
            if totals.isEmpty { GatewaySettingsNote(text: String(localized: "No source documents are stored.")) }
            ForEach(totals) { total in
                NavigationLink {
                    StorageSourceView(sourceId: total.id, resource: resource)
                } label: {
                    Label {
                        GroupedRow(
                            title: store.storageName(total.id),
                            caption: note(total, of: totals, value),
                            value: gatewayBytes(total.bytes)
                        )
                    } icon: {
                        SourceIconView(sourceId: total.id, store: store, size: 24)
                    }
                }
            }
        } header: {
            Text(String(localized: "By source"))
        }
        .groupedRows()
    }

    /// The account when two sources share a name, and what is done with the source's history.
    private func note(_ total: StorageSourceTotal, of totals: [StorageSourceTotal], _ value: StorageSnapshot) -> String? {
        let name = store.storageName(total.id)
        let shared = totals.count { store.storageName($0.id) == name } > 1
        let notes = [
            shared ? storageAccount(total.id) : nil,
            value.visibleTrims(total.id).contains(where: \.active) ? String(localized: "Trimming…") : nil,
            value.retentionDays(total.id).map { String(localized: "Keeps \($0.formatted()) days") },
        ].compactMap(\.self)
        return notes.isEmpty ? nil : notes.joined(separator: " · ")
    }

    private func cleanupSection(_ value: StorageSnapshot) -> some View {
        Section {
            ForEach(value.visibleCleanups()) { job in
                StorageCleanupRow(job: job, busy: resource.busy != nil) { cancel(job) }
            }
            NavigationLink { StorageCleanupView(resource: resource) } label: {
                GroupedRow(title: String(localized: "Clean up old files"))
            }
        } header: {
            Text(String(localized: "Clean up"))
        } footer: {
            Text(String(localized: "This is a one-off cleanup. Existing retention settings stay the same."))
        }
        .groupedRows()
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

/// The account in a source's id, unless it only says that the source is on one computer.
func storageAccount(_ sourceId: String) -> String? {
    guard let colon = sourceId.firstIndex(of: ":") else { return nil }
    let account = String(sourceId[sourceId.index(after: colon)...])
    return account.isEmpty || account == "local" ? nil : account
}

/// What Omnesis takes, large, and how much of the owner's limit that is.
@available(iOS 17.0, *)
private struct StorageUsedHeader: View {
    let value: StorageSnapshot

    var body: some View {
        let used = value.physical?.totalBytes ?? value.pressure.usageBytes
        let limit = value.policy?.maxBytes.flatMap { $0 > 0 ? $0 : nil }
        PageHeader(title: "", detail: explanation(limit)) {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.sm) { amount(used, limit) }
                    VStack(alignment: .leading, spacing: 2) { amount(used, limit) }
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                if let used, let limit {
                    ProgressView(value: min(1, Double(used) / Double(limit)))
                        .tint(value.pressure.state == "normal" ? Theme.accent : Theme.warning)
                }
            }
        }
    }

    @ViewBuilder
    private func amount(_ used: Int64?, _ limit: Int64?) -> some View {
        Text(gatewayBytes(used)).font(.largeTitle.weight(.semibold)).foregroundStyle(Theme.textPrimary)
        if let limit {
            Text(String(localized: "of \(gatewayBytes(limit))")).font(.body).foregroundStyle(Theme.textSecondary)
        }
    }

    private func explanation(_ limit: Int64?) -> String? {
        if value.pressure.state == "blocked" { return nil }
        return limit == nil ? String(localized: "No limit of your own is set.") : String(localized: "Sync pauses at the limit.")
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
                        ForEach(pressure.advice, id: \.self) { Text(sentence($0)).font(.footnote) }
                    }
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(pressure.state == "blocked" ? Theme.danger : Theme.warning)
                }
            }
            .groupedRows()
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

    private func sentence(_ advice: StorageAdvice) -> String {
        switch advice {
        case .limit:
            String(localized: "Raise the storage limit, or delete downloaded models or old backups, to resume.")
        case .freeDisk(let bytes, let disk?):
            String(localized:
                """
                Free about \(gatewayBytes(bytes)) on gateway disk \(disk.formatted()) to resume. \
                Raising the storage limit does not help.
                """)
        case .freeDisk(let bytes, nil):
            String(localized:
                """
                Free about \(gatewayBytes(bytes)) on the gateway's disk to resume. \
                Raising the storage limit does not help.
                """)
        case .resumesItself:
            String(localized:
                """
                Sync and other work that uses more space are paused. They resume on their own once this \
                is resolved.
                """)
        case .freeSpaceOrRaiseLimit:
            String(localized:
                """
                Sync and other work that uses more space are paused. Free disk space or raise \
                your gateway limit to resume.
                """)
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
                Text(StorageCleanupTarget.title(job.target)).foregroundStyle(Theme.textPrimary)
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
