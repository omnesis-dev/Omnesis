// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The coverage of one source, once it was asked for.
enum SourceCoverageState {
    /// Nil before a sync recorded any.
    case read(SourceWatermark?)
    case unavailable(String)
}

/// The technical facts about a source: what it is called inside Omnesis, where it runs, and how far its data reaches.
@available(iOS 17.0, *)
struct SourceAboutView: View {
    @Environment(AppStore.self) private var store
    let source: SourceRecord
    @State private var coverage: SourceCoverageState?

    /// `coverage` shows a known reach without a request; previews and snapshots pass it.
    init(source: SourceRecord, coverage: SourceCoverageState? = nil) {
        self.source = source
        _coverage = State(initialValue: coverage)
    }

    var body: some View {
        Form {
            Section {
                if let ago = formatTimeAgo(store.syncStatusesBySource[source.id]?.lastSyncAt) {
                    GroupedRow(title: SourceDetailCopy.lastSync, value: ago)
                }
                if let percent = store.indexStats?.bySource?[source.id]?.percentIndexed {
                    GroupedRow(title: SourceDetailCopy.indexed, value: "\(Int(percent))%")
                }
                GroupedRow(
                    title: source.archived ? SourceDetailCopy.dataFrom : SourceDetailCopy.runsOn,
                    value: store.hostNoticeEntries(for: source).map(\.name).joined(separator: ", ")
                )
                if source.accountId != "local" {
                    GroupedRow(title: SourceDetailCopy.account, value: source.accountId)
                }
                GroupedRow(title: SourceDetailCopy.type, value: source.type)
                GroupedRow(title: SourceDetailCopy.sourceId, value: source.id)
            }
            .textSelection(.enabled)
            .groupedRows()
            if let status = store.syncStatusesBySource[source.id], status.saysHowCurrent {
                SourceCurrencySection(status: status).groupedRows()
            } else if let coverage {
                SourceCoverageSection(state: coverage).groupedRows()
            }
        }
        .groupedPage()
        .navigationTitle(SourceDetailCopy.about)
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard coverage == nil, !store.isInternalSource(source.id), let admin = store.admin,
                  store.syncStatusesBySource[source.id]?.saysHowCurrent != true else { return }
            do {
                coverage = try await .read(admin.sourceWatermark(sourceId: source.id))
            } catch is CancellationError {
                return
            } catch {
                coverage = .unavailable(gatewayActionError(error))
            }
        }
    }
}

/// Through when the source is known to be complete, or when it was last looked at, for each device that reads it.
@available(iOS 17.0, *)
private struct SourceCurrencySection: View {
    @Environment(AppStore.self) private var store
    let status: SourceSyncStatus

    var body: some View {
        Section {
            let parts = status.currencyByDevice
            ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                let facts = SourceCurrencyFacts(part.currency)
                VStack(alignment: .leading, spacing: 4) {
                    if parts.count > 1 {
                        Text(store.deviceDisplayName(part.deviceId).name)
                            .font(.subheadline)
                            .foregroundStyle(Theme.textSecondary)
                    }
                    ForEach(facts.dates, id: \.self) { Text($0).foregroundStyle(Theme.textPrimary) }
                    if let note = facts.note {
                        Text(note).font(.subheadline).foregroundStyle(Theme.textSecondary)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
            }
        } header: {
            Text(SourceAdminCopy.coverageTitle)
        }
        .textCase(nil)
    }
}

/// How far the source's data is known to reach, on a gateway that does not say how current it is.
@available(iOS 17.0, *)
private struct SourceCoverageSection: View {
    let state: SourceCoverageState

    var body: some View {
        Section {
            switch state {
            case .unavailable(let reason): Text(SourceAdminCopy.coverageUnavailable(reason)).foregroundStyle(Theme.textSecondary)
            case .read(nil): Text(SourceAdminCopy.coverageNone).foregroundStyle(Theme.textSecondary)
            case .read(let mark?):
                row(SourceAdminCopy.coverageThrough, mark.semanticTimeThrough)
                row(SourceAdminCopy.coverageObserved, mark.observedAt)
                row(SourceAdminCopy.coverageUpdated, mark.committedAt)
            }
        } header: {
            Text(SourceAdminCopy.coverageTitle)
        } footer: {
            if case .read(let mark?) = state {
                Text([mark.guaranteeText, mark.detail].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " "))
            }
        }
        .textCase(nil)
    }

    @ViewBuilder
    private func row(_ label: String, _ time: String?) -> some View {
        if let time { GroupedRow(title: label, value: formatTimeAgo(time) ?? time) }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("About a source") {
    NavigationStack {
        SourceAboutView(source: PreviewMocks.sourceGmail, coverage: .read(nil))
    }
    .environment(AppStore.preview(sources: PreviewMocks.sources, statusesBySource: PreviewMocks.syncStatuses))
}
#endif
#endif
