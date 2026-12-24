// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import Charts
import SwiftUI

/// The start of a day in UTC, which is how the gateway reads a cutoff.
private func utcDay(_ date: Date) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar.startOfDay(for: date)
}

private func utcText(_ date: Date) -> String {
    var style = Date.FormatStyle(date: .abbreviated, time: .omitted)
    style.timeZone = .gmt
    return date.formatted(style)
}

@available(iOS 17.0, *)
private struct CutoffPicker: View {
    @Binding var before: Date

    var body: some View {
        DatePicker("Remove before (UTC)", selection: $before, in: ...Date.now, displayedComponents: .date)
            .environment(\.timeZone, .gmt)
    }
}

/// One source's history, how long it is kept, and removing its older part.
@available(iOS 17.0, *)
struct StorageSourceView: View {
    let sourceId: String
    let resource: GatewaySettingsResource<StorageSnapshot>
    @Environment(AppStore.self) private var store
    @State private var days = ""
    @State private var daysProblem = false
    @State private var before = utcDay(Date.now.addingTimeInterval(-365 * 86400))
    @State private var confirmingDays: Int?
    @State private var confirmingTrim = false

    var body: some View {
        Form {
            if let value = resource.value, let total = value.sourceTotals().first(where: { $0.id == sourceId }) {
                if let failure = resource.failure { GatewaySettingsFailureRow(error: failure) }
                history(total)
                retention(value)
                trim(value, total)
            } else {
                GatewaySettingsNote(text: String(localized: "No source documents are stored."))
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bgPrimary)
        .navigationTitle(store.storageName(sourceId))
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { days = resource.value?.retentionDays(sourceId).map(String.init) ?? "" }
        .task {
            // The list this screen came from stops reading while it is covered.
            while !Task.isCancelled, !resource.frozen {
                try? await Task.sleep(for: resource.value?.pending == true ? .milliseconds(2500) : .seconds(30))
                guard !Task.isCancelled, let admin = store.admin else { return }
                await resource.load { try await admin.storage() }
            }
        }
        .confirmationDialog(
            "Set rolling retention",
            isPresented: Binding(get: { confirmingDays != nil }, set: { if !$0 { confirmingDays = nil } }),
            titleVisibility: .visible,
            presenting: confirmingDays
        ) { days in
            Button("Save rolling retention", role: .destructive) { saveRetention(days) }
        } message: { days in
            Text(String(localized: """
            Omnesis removes documents older than \(days.formatted()) days now, and keeps doing so as they age. \
            Originals stay in the connected source.
            """))
        }
        .confirmationDialog("Trim stored history", isPresented: $confirmingTrim, titleVisibility: .visible) {
            Button("Trim", role: .destructive) { startTrim() }
        } message: {
            Text(String(localized: """
            Every eligible document before \(utcText(before)) is removed from Omnesis. Originals stay in the \
            connected source.
            """))
        }
    }

    private func history(_ total: StorageSourceTotal) -> some View {
        Section {
            Text(verbatim: total.id).font(.footnote).foregroundStyle(Theme.textSecondary).textSelection(.enabled)
            LabeledContent("Estimated total", value: gatewayBytes(total.bytes))
            if total.months.isEmpty {
                GatewaySettingsNote(text: String(localized: "No dated storage to plot."))
            } else {
                Chart(total.months) { month in
                    BarMark(x: .value("Month", month.date, unit: .month), y: .value("Size", month.bytes))
                        .foregroundStyle(month.date < before ? Theme.warning : Theme.accent)
                }
                .chartYAxis {
                    AxisMarks { mark in
                        AxisGridLine()
                        AxisValueLabel { if let bytes = mark.as(Int64.self) { Text(gatewayBytes(bytes)) } }
                    }
                }
                .frame(height: 180)
                .accessibilityLabel("Storage by source date")
            }
        } footer: {
            Text(String(localized: "Current storage grouped by source date. The orange part is before the date chosen below."))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func retention(_ value: StorageSnapshot) -> some View {
        let current = value.retentionDays(sourceId)
        return Section {
            HStack {
                Text(String(localized: "Days to keep"))
                TextField("Keep all dates", text: $days).keyboardType(.numberPad).multilineTextAlignment(.trailing)
            }
            if daysProblem {
                GatewaySettingsNote(
                    text: String(localized: "Enter a number of days from 1 to \(StorageSnapshot.maxRetentionDays.formatted())."),
                    tint: Theme.danger
                )
            }
            Button("Save rolling retention") { reviewRetention() }
                .disabled(resource.busy != nil || days == (current.map(String.init) ?? ""))
        } header: {
            Text(String(localized: "Rolling retention"))
        } footer: {
            Text(String(localized: """
            Omnesis will automatically remove older documents now and as they age. Clear the field to turn this \
            off.
            """))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func trim(_ value: StorageSnapshot, _ total: StorageSourceTotal) -> some View {
        let jobs = value.visibleTrims(sourceId)
        return Section {
            CutoffPicker(before: Binding(get: { before }, set: { before = utcDay($0) }))
            LabeledContent("Estimated size", value: gatewayBytes(total.estimate(before: before)))
            Button("Trim", role: .destructive) { confirmingTrim = true }
                .disabled(resource.busy != nil || jobs.contains(where: \.active))
            ForEach(jobs) { job in
                HStack {
                    Text(state(job)).foregroundStyle(job.state == "failed" ? Theme.danger : Theme.textSecondary)
                    Spacer()
                    if job.active || job.cleanupPending == true { ProgressView() }
                }
                .font(.footnote)
            }
        } header: {
            Text(String(localized: "Trim stored history"))
        } footer: {
            Text(String(localized: "The estimate covers complete months before this date. Some documents are protected and stay."))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func state(_ job: StorageSnapshot.TrimJob) -> String {
        let count = (job.deleted ?? 0).formatted()
        return switch job.state {
        case "queued": String(localized: "Waiting to start")
        case "running": String(localized: "Trimming… \(count) documents removed")
        case "completed": String(localized: "Trimmed. \(count) documents removed")
        case "failed": job.error ?? String(localized: "The trim failed")
        default: job.state
        }
    }

    private func reviewRetention() {
        let text = days.trimmingCharacters(in: .whitespaces)
        daysProblem = false
        if text.isEmpty { return saveRetention(nil) }
        guard let count = Int(text), (1 ... StorageSnapshot.maxRetentionDays).contains(count) else {
            daysProblem = true
            return
        }
        confirmingDays = count
    }

    private func saveRetention(_ count: Int?) {
        guard let admin = store.admin else { return }
        Task {
            await resource.perform("retention") { try await admin.setStorageRetention(sourceId: sourceId, maxAgeDays: count) }
        }
    }

    private func startTrim() {
        guard let admin = store.admin else { return }
        let before = before
        Task {
            await resource.perform("trim") {
                try await admin.trimStorage(sourceId: sourceId, before: before)
                return try await admin.storage()
            }
        }
    }
}

extension StorageSourceTotal.Month {
    /// The first day of the month.
    var date: Date {
        (try? Date("\(month)-01T00:00:00Z", strategy: .iso8601)) ?? .distantPast
    }
}

/// Removes old backups, chats or Brain run logs once.
@available(iOS 17.0, *)
struct StorageCleanupView: View {
    let resource: GatewaySettingsResource<StorageSnapshot>
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var target = StorageCleanupTarget.backups
    @State private var before = utcDay(Date.now.addingTimeInterval(-90 * 86400))
    @State private var keepNewest = true
    @State private var confirming = false

    var body: some View {
        Form {
            if let failure = resource.failure { GatewaySettingsFailureRow(error: failure) }
            Section {
                Picker("What to remove", selection: $target) {
                    ForEach(targets) { Text(StorageCleanupTarget.title($0.rawValue)).tag($0) }
                }
                CutoffPicker(before: Binding(get: { before }, set: { before = utcDay($0) }))
                if target == .backups {
                    Toggle("Keep the newest completed backup.", isOn: $keepNewest).tint(Theme.accent)
                    if !keepNewest {
                        GatewaySettingsNote(
                            text: String(localized:
                                """
                                This can remove every completed backup before the cutoff, including your newest \
                                backup. You may have no backup left to restore.
                                """),
                            symbol: "exclamationmark.triangle.fill",
                            tint: Theme.danger
                        )
                    }
                }
            } footer: {
                Text(target.explanation)
            }
            .listRowBackground(Theme.bgSecondary)
            Section {
                Button("Clean up", role: .destructive) { confirming = true }
                    .disabled(resource.busy != nil || alreadyRunning)
                if alreadyRunning {
                    GatewaySettingsNote(text: String(localized: "A cleanup is already active for this category"))
                }
            }
            .listRowBackground(Theme.bgSecondary)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bgPrimary)
        .navigationTitle("Clean up")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            "\(StorageCleanupTarget.title(target.rawValue)): remove everything before \(utcText(before))?",
            isPresented: $confirming,
            titleVisibility: .visible
        ) {
            Button("Remove permanently", role: .destructive) { start() }
        } message: {
            Text(target == .backups && !keepNewest
                ? """
                This can remove every completed backup before the cutoff, including your newest backup. You may \
                have no backup left to restore.
                """
                : "Deletion is permanent. Removed file bytes do not guarantee an immediate increase in free disk space.")
        }
    }

    private var targets: [StorageCleanupTarget] {
        resource.value?.cleanupTargets ?? [.backups]
    }

    private var alreadyRunning: Bool {
        (resource.value?.cleanupJobs ?? []).contains { $0.target == target.rawValue && $0.active }
    }

    private func start() {
        guard let admin = store.admin else { return }
        let (target, before, keepNewest) = (target, before, keepNewest)
        Task {
            let started = await resource.perform("cleanup") {
                try await admin.startStorageCleanup(target: target, before: before, keepNewest: keepNewest)
                return try await admin.storage()
            }
            if started { dismiss() }
        }
    }
}
#endif
