// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A source's icon, name and account, and how it is doing.
@available(iOS 17.0, *)
struct SourceDetailHeader: View {
    @Environment(AppStore.self) private var store
    let source: SourceRecord

    var body: some View {
        let status = store.syncStatusesBySource[source.id]
        let raw = source.archived ? "historical" : !source.enabled ? "paused" : (status?.state ?? "idle")
        let isLost = !store.sourceAttention.devicesToReconnect(for: source.id).isEmpty
        let color = isLost ? Theme.warning
            : Theme.pillColor(forState: raw, paused: !source.enabled && !source.archived).foreground
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            HStack(spacing: Theme.Spacing.md) {
                SourceIconView(sourceId: source.id, store: store, size: 48)
                VStack(alignment: .leading, spacing: 2) {
                    Text(store.sourceLabel(forSourceId: source.id) ?? store.sourceDisplayName(forType: source.type))
                        .font(.title2.weight(.semibold))
                        .foregroundStyle(Theme.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    if source.accountId != "local" {
                        Text(source.accountId).font(.subheadline).foregroundStyle(Theme.textSecondary)
                    }
                }
            }
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                StatusLine(
                    text: isLost ? AddSourceCopy.needsReconnecting : SourceDetailCopy.status(raw, ago: formatTimeAgo(status?.lastSyncAt)),
                    color: color
                )
                if let progress = status?.runningProgress {
                    SyncProgressLine(progress: progress, unitName: status?.unitName, color: Theme.textSecondary)
                }
                if let percent = store.indexStats?.bySource?[source.id]?.percentIndexed, percent < 100 {
                    Text(SourceDetailCopy.searchable(Int(percent))).font(.subheadline).foregroundStyle(Theme.textSecondary)
                }
            }
        }
        .pageHeaderRow()
    }
}

/// What keeps a source from working, and the way to fix it, first on its page.
@available(iOS 17.0, *)
struct SourceProblemSection: View {
    @Environment(AppStore.self) private var store
    let source: SourceRecord
    /// Set when the fix is to sign in again.
    var onSignIn: (() -> Void)?
    let onReconnect: (DeviceRecord) -> Void
    @State private var presentation: SourceNoticesPresentation?

    var body: some View {
        let lost = store.sourceAttention.devicesToReconnect(for: source.id)
        ForEach(lost) { reconnect($0) }
        // What a lost device last said is out of date, and pairing it again comes before any of it.
        let sections = (store.syncStatusesBySource[source.id].map { store.noticeSections(for: $0, source: source) } ?? [])
            .filter { section in !lost.contains { $0.id == section.id } }
        let all = sections.flatMap { section in section.notices.map { (section: section, notice: $0) } }
        if let worst = all.map(\.notice.severity).max(), let first = all.first(where: { $0.notice.severity == worst }) {
            let waiting = first.notice.actions.isEmpty ? nil : first.section.waiting
            Section {
                // An answer is about one device, so that device is always named.
                problem(
                    first.notice.title,
                    device: sections.count > 1 || !lost.isEmpty || waiting != nil ? first.section.deviceName : nil,
                    detail: first.notice.detail,
                    severity: first.notice.severity
                )
                .listRowSeparator(onSignIn == nil && waiting == nil ? .automatic : .hidden, edges: .bottom)
                if let onSignIn {
                    Button(AddSourceCopy.signInAgain, action: onSignIn)
                        .buttonStyle(GroupedConfirmButtonStyle())
                        .listRowSeparator(.hidden, edges: .top)
                }
                if let waiting {
                    SourceWaitingButtons(notice: first.notice, target: waiting)
                        .listRowSeparator(.hidden, edges: .top)
                }
                if all.count > 1 || (waiting == nil && first.notice.steps?.isEmpty == false) {
                    GroupedActionRow(
                        title: all.count > 1 ? SourceDetailCopy.showNotices(all.count) : SourceDetailCopy.showSteps
                    ) { presentation = SourceNoticesPresentation(sections: sections) }
                        // On the section it would belong to each of its rows, and
                        // rows presenting the same sheet close it as it opens.
                        .sheet(item: $presentation) { SourceNoticesSheet(sections: $0.sections) }
                }
            }
        }
    }

    private func reconnect(_ device: DeviceRecord) -> some View {
        Section {
            problem(
                AddSourceCopy.reconnect(device.name),
                detail: AddSourceCopy.reconnectBody(store.sourceNames([source.id]).joined()),
                severity: .warning
            )
            .listRowSeparator(.hidden, edges: .bottom)
            Button(AddSourceCopy.reconnectDevice) { onReconnect(device) }
                .buttonStyle(GroupedConfirmButtonStyle())
                .listRowSeparator(.hidden, edges: .top)
                .accessibilityIdentifier("source.reconnect")
        }
    }

    private func problem(
        _ title: String, device: String? = nil, detail: String?, severity: SourceNotice.Severity
    )
        -> some View {
        Label {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline).foregroundStyle(Theme.textPrimary)
                if let device { Text(SourceDetailCopy.onDevice(device)).font(.footnote).foregroundStyle(Theme.textSecondary) }
                if let detail, !detail.isEmpty {
                    Text(detail).font(.subheadline).foregroundStyle(Theme.textSecondary).lineLimit(6)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: severity.symbolName).foregroundStyle(severity.color)
        }
        .accessibilityElement(children: .combine)
        .hairlineFromEdge()
    }
}

/// One device that reads a source, what it is doing, and its notices.
@available(iOS 17.0, *)
struct SourceHostRow: View {
    @Environment(AppStore.self) private var store
    let source: SourceRecord
    let entry: SourceHostEntry
    let device: DeviceRecord?

    var body: some View {
        HStack(spacing: Theme.Spacing.sm) {
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name).foregroundStyle(Theme.textPrimary)
                if let state {
                    Text(state.label(ago: formatTimeAgo))
                        .font(.footnote)
                        .foregroundStyle(state.needsAttention ? Theme.danger : state == .syncing ? Theme.accent : Theme.textSecondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: Theme.Spacing.sm)
            SourceNoticeIcons(
                notices: entry.notices,
                deviceName: entry.name,
                waiting: store.waitingTarget(source: source, deviceId: entry.id)
            )
        }
    }

    /// A device's own state is only told apart from the source's when several read it.
    private var state: SourceMemberState? {
        guard source.hostDeviceIds.count > 1, source.hosts(entry.id) else { return nil }
        return SourceMemberState(
            source: source, status: store.syncStatusesBySource[source.id], device: device, deviceId: entry.id
        )
    }
}
#endif
