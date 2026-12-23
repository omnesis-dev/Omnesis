// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Cross-device source list — full parity with the portal's Sources
/// page. The hero card mirrors `OverviewBar` (indexing %, doc/chunk
/// counts, db size, embedding model). Per-source rows show count,
/// indexing %, sync state, last sync, and last activity (with title
/// of the most recent doc when available). Drill into
/// `SourceDetailView` for actions + debug.
///
/// Data flow:
///   - Initial load: `/admin/sources` + `/admin/sync/status` +
///     `/status` + `/index/stats` on appear.
///   - Live updates: WS `sync.status` events drive
///     `syncStatusesBySource` in place.
///   - Pull-to-refresh re-fetches everything.
@available(iOS 17.0, *)
struct SourcesView: View {
    @Environment(AppStore.self) private var store
    @Binding var menuOpen: Bool
    @State private var isAdding = false
    @State private var signingInAgain: SignInAgainGroup?

    init(menuOpen: Binding<Bool>) {
        self._menuOpen = menuOpen
    }

    var body: some View {
        NavigationStack {
            content
                .background(Theme.bgPrimary.ignoresSafeArea())
                .navigationTitle("Sources")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        MenuToolbarButton(isOpen: $menuOpen)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { isAdding = true } label: { Image(systemName: "plus") }
                            .accessibilityLabel(AddSourceCopy.title)
                    }
                }
                .navigationDestination(isPresented: $isAdding) {
                    AddSourceCatalogueView { isAdding = false }
                }
                .signInAgainSheet($signingInAgain)
                .refreshable {
                    await store.refreshSources()
                    await store.refreshGatewayStats()
                }
                .task {
                    if store.sources.isEmpty, store.internalSources.isEmpty { await store.refreshSources() }
                    await store.refreshGatewayStats()
                }
        }
        .omnesisColorScheme()
    }

    @ViewBuilder
    private var content: some View {
        if store.sources.isEmpty, store.internalSources.isEmpty, store.pendingSourceRemovals.isEmpty, !store.sourcesLoading {
            // Two empty paths: a load error gets the full-screen
            // connection-error surface (with shared Retry / Open
            // settings affordances); an empty-with-no-error renders
            // the "No sources yet" pitch.
            if let err = store.sourcesError {
                GatewayErrorView(
                    context: "load sources",
                    error: err,
                    onRetry: {
                        Task {
                            await store.refreshSources()
                            await store.refreshGatewayStats()
                        }
                    }
                )
            } else {
                emptyState
            }
        } else {
            ScrollView {
                LazyVStack(spacing: Theme.Spacing.md) {
                    OverviewCard(store: store)
                        .padding(.horizontal, Theme.Spacing.lg)
                        .padding(.top, Theme.Spacing.sm)

                    let attention = store.sourceAttention
                    if !attention.isEmpty {
                        SourceAttentionSection(attention: attention, store: store, signingIn: $signingInAgain)
                            .padding(.horizontal, Theme.Spacing.lg)
                    }

                    ForEach(store.pendingSourceRemovals) { removal in
                        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                            Label("Removing " + store.sourceDisplayName(forType: removal.type), systemImage: "trash")
                                .font(.headline)
                            Text(removal.accountId).font(.caption).foregroundStyle(Theme.textSecondary)
                            Text("Gateway cleanup is still pending. Re-add this source after cleanup finishes. Pull to refresh its status.")
                                .font(.footnote).foregroundStyle(Theme.textSecondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(Theme.Spacing.md)
                        .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.medium))
                        .padding(.horizontal, Theme.Spacing.lg)
                    }

                    // A source whose pushes the gateway is refusing still
                    // renders a healthy row below (its last sync completed —
                    // the upload is what failed), so the warning has to live
                    // above the list rather than inside a row.
                    if !PushHealth.isHealthy(
                        blockedSourceIds: store.blockedSourceIds,
                        oldestBufferedAge: store.oldestBufferedAge,
                        quarantinedBatches: store.undeliveredBatches.setAside
                    ) {
                        PushHealthBanner(
                            blockedSourceIds: store.blockedSourceIds,
                            bufferedBatches: store.bufferedBatches,
                            oldestBufferedAge: store.oldestBufferedAge,
                            undelivered: store.undeliveredBatches,
                            labelForSourceId: pushHealthLabel(for:),
                            retryPhase: store.pushRetryPhase,
                            onRetry: { Task { await store.retryPushDelivery() } },
                            onDiscardUndelivered: { Task { await store.discardQuarantined() } }
                        )
                        .padding(.horizontal, Theme.Spacing.lg)
                    }

                    if let err = store.sourcesError {
                        // Cached rows are visible — surface a refresh
                        // failure inline instead of replacing the list
                        // with a full-screen error.
                        Label(
                            inlineRefreshErrorText(err),
                            systemImage: "exclamationmark.triangle.fill"
                        )
                        .font(.footnote)
                        .foregroundStyle(Theme.warning)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, Theme.Spacing.lg)
                    }

                    if store.sourcesLoading, store.sources.isEmpty, store.internalSources.isEmpty {
                        LoadingSkeleton(style: .list).padding(.horizontal, Theme.Spacing.lg)
                    } else {
                        sourcesList.padding(.horizontal, Theme.Spacing.lg)
                    }

                    Color.clear.frame(height: Theme.Spacing.lg)
                }
            }
        }
    }

    /// Resolve a source id to a display name for the push-health banner:
    /// the gateway's descriptor label when known, else the shared type→name
    /// map. A source blocked from its very first push has no sync-state row
    /// yet, so the descriptor label is usually absent exactly here — without
    /// the fallback the banner would show a raw `<type>:<account>` id.
    private func pushHealthLabel(for sourceId: String) -> String {
        if let label = store.sourceLabel(forSourceId: sourceId) { return label }
        return store.sourceDisplayName(forType: sourceTypeOf(sourceId))
    }

    /// Short one-liner for the inline refresh-failure banner. Routes through the same classifier
    /// the full-screen view uses so the vocabulary stays consistent across surfaces.
    private func inlineRefreshErrorText(_ error: Error) -> String {
        switch GatewayErrorView.classify(error) {
        case .offline: "This phone is offline — showing cached sources."
        case .gatewayUnreachable: "Couldn't reach the gateway — showing cached sources."
        case .certificate: "Couldn't verify the gateway certificate — showing cached sources."
        case .unauthorized: "Authentication failed — re-pair from Settings."
        case .forbidden: "This device lacks the scope needed to refresh sources."
        case .agentNotConfigured: "Agent isn't configured — showing cached sources."
        case .server(let status, _): "Gateway returned \(status) while refreshing."
        case .unknown(let message): message
        case .voice(let failure): failure.errorDescription ?? failure.title
        case .stepUp(let refusal): refusal.message
        }
    }

    private var sourcesList: some View {
        // Sort by display label, falling back to accountId so multi-account
        // sources (Chrome Bookmarks × N, Notion workspaces × N) stay grouped
        // and order deterministically. Matches the portal's row order.
        // Gateway-internal sources join through view-layer records so the
        // shared row renders them without nullable surgery.
        let internalRecords = store.internalSources.map { store.internalSourceRecord(for: $0.id) }
        let sorted = (store.sources + internalRecords).sorted { lhs, rhs in
            // Sort by the displayed label (meta feed first), not the raw
            // type id — internal ids have no humanName case and would
            // otherwise sort (and leak) as raw ids. Matches portal/Android.
            let lhsLabel = store.sourceLabel(forSourceId: lhs.id) ?? store.sourceDisplayName(forType: lhs.type)
            let rhsLabel = store.sourceLabel(forSourceId: rhs.id) ?? store.sourceDisplayName(forType: rhs.type)
            if lhsLabel != rhsLabel {
                return lhsLabel.localizedCaseInsensitiveCompare(rhsLabel) == .orderedAscending
            }
            return lhs.accountId.localizedCaseInsensitiveCompare(rhs.accountId) == .orderedAscending
        }
        return VStack(spacing: 0) {
            ForEach(Array(sorted.enumerated()), id: \.element.id) { index, source in
                NavigationLink {
                    SourceDetailView(sourceId: source.id)
                } label: {
                    SourceRowView(source: source, store: store)
                }
                .buttonStyle(.plain)
                if index < sorted.count - 1 {
                    Divider()
                        .background(Theme.borderLight)
                        .padding(.leading, 44)
                }
            }
        }
    }

    private var emptyState: some View {
        VStack(spacing: 12) {
            Image(systemName: "square.grid.2x2")
                .font(.system(size: 48))
                .foregroundStyle(Theme.textMuted)
            Text("No sources yet")
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
            Text(AddSourceCopy.emptyBody)
                .font(.footnote)
                .multilineTextAlignment(.center)
                .foregroundStyle(Theme.textSecondary)
            Button(AddSourceCopy.title) { isAdding = true }
                .tint(Theme.accent)
                .buttonStyle(.borderedProminent)
            Button("Refresh") {
                Task {
                    await store.refreshSources()
                    await store.refreshGatewayStats()
                }
            }
            .tint(Theme.accent)
            .buttonStyle(.bordered)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding()
    }
}

// MARK: - Overview hero card

@available(iOS 17.0, *)
private struct OverviewCard: View {
    let store: AppStore

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            indexingPill

            statsGrid

            if let model = store.indexStats?.model?.name, !model.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { embeddingModelLabel
                        embeddingModelName(model).fixedSize()
                    }
                    VStack(alignment: .leading, spacing: 2) { embeddingModelLabel
                        embeddingModelName(model)
                    }
                }
            }
        }
    }

    private var embeddingModelLabel: some View {
        Text("EMBEDDING MODEL")
            .scaledFont(size: 10, weight: .semibold)
            .tracking(0.5)
            .foregroundStyle(Theme.textMuted)
            .fixedSize()
    }

    private func embeddingModelName(_ model: String) -> some View {
        Text(model)
            .scaledFont(size: 11, design: .monospaced)
            .foregroundStyle(Theme.textSecondary)
    }

    /// Top status pill: "INDEXING 99%" / "UP TO DATE" / "INDEXER OFF".
    /// Mirrors portal's `OverviewBar`.
    @ViewBuilder
    private var indexingPill: some View {
        // A document is "done" once the indexer has reached a terminal state
        // for it: indexed, or terminally errored (an un-embeddable/unreachable
        // doc). Folding the errored docs into completion lets the pill reach
        // 100% / UP TO DATE once the indexer has caught up, instead of stalling
        // a hair under it forever on the handful it can never embed.
        let indexed = store.indexStats?.totalIndexed ?? 0
        let errored = store.indexStats?.totalIndexErrors ?? 0
        let done = indexed + errored
        let corpusTotal = store.statusSnapshot?.documents.total ?? 0
        let denom = max(corpusTotal, 1)
        let pct = Int(Double(done) / Double(denom) * 100)
        let cappedPct = min(max(pct, 0), 100)
        let state = store.indexStats?.state ?? "running"
        let isOff = !(store.indexStats?.enabled ?? false) || state == "disabled"
        let isUpToDate = done >= corpusTotal && done > 0

        HStack(spacing: 8) {
            if isOff {
                statusDot(color: Theme.textMuted)
                Text("INDEXER OFF")
                    .scaledFont(size: 12, weight: .semibold)
                    .tracking(0.5)
                    .foregroundStyle(Theme.textMuted)
            } else if isUpToDate {
                statusDot(color: Theme.success)
                Text("UP TO DATE")
                    .scaledFont(size: 12, weight: .semibold)
                    .tracking(0.5)
                    .foregroundStyle(Theme.success)
            } else {
                statusDot(color: Theme.warning)
                Text("INDEXING")
                    .scaledFont(size: 12, weight: .semibold)
                    .tracking(0.5)
                    .foregroundStyle(Theme.warning)
                Text("\(cappedPct)%")
                    .scaledFont(size: 12, weight: .bold)
                    .foregroundStyle(Theme.warning)
            }
            Spacer()
        }
    }

    private func statusDot(color: Color) -> some View {
        Circle()
            .fill(color)
            .frame(width: 8, height: 8)
            .shadow(color: color.opacity(0.6), radius: 4)
    }

    /// One row of figures while they fit; two columns once larger text makes
    /// them too wide, so no figure or label ever breaks mid-word.
    private var statsGrid: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Theme.Spacing.lg) { statItems }
            LazyVGrid(
                columns: [GridItem(.flexible(), alignment: .leading), GridItem(.flexible(), alignment: .leading)],
                alignment: .leading,
                spacing: Theme.Spacing.sm
            ) { statItems }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var statItems: some View {
        stat(value: "\(store.sources.count + store.internalSources.count)", label: "sources")
        stat(value: formatCount(store.statusSnapshot?.documents.total ?? 0), label: "docs")
        stat(value: formatCount(store.indexStats?.totalChunks ?? 0), label: "chunks")
        if let bytes = store.statusSnapshot?.onDiskBytes, bytes > 0 {
            stat(value: formatBytes(bytes), label: "on disk")
        }
    }

    private func stat(value: String, label: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(value)
                .scaledFont(size: 16, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .monospacedDigit()
                .fixedSize()
            Text(label)
                .scaledFont(size: 10)
                .foregroundStyle(Theme.textMuted)
                .tracking(0.3)
                .fixedSize()
        }
    }

    private func formatCount(_ n: Int) -> String {
        if n >= 1_000_000 { return String(format: "%.1fM", Double(n) / 1_000_000) }
        if n >= 1000 { return String(format: "%.1fk", Double(n) / 1000) }
        return "\(n)"
    }

    private func formatBytes(_ n: Int64) -> String {
        let f = ByteCountFormatter()
        f.countStyle = .file
        f.allowedUnits = [.useKB, .useMB, .useGB]
        return f.string(fromByteCount: n)
    }
}

// MARK: - One source row

@available(iOS 17.0, *)
private struct SourceRowView: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let source: SourceRecord
    let store: AppStore
    @State private var noticesPresentation: SourceNoticesPresentation?

    var body: some View {
        let status = store.syncStatusesBySource[source.id]
        let activity = store.statusSnapshot?.latestActivityBySource?[source.id]
        let docCount = store.statusSnapshot?.documents.bySource[source.id] ?? 0
        let pctIndexed = store.indexStats?.bySource?[source.id]?.percentIndexed
        let hostName = store.sourceRowHostLabel(for: source, status: status)
        let noticeSections = source.archived ? [] : (status.map { store.noticeSections(for: $0, source: source) } ?? [])

        HStack(alignment: .top, spacing: Theme.Spacing.sm) {
            SourceIconView(sourceId: source.id, store: store, size: 28)
                .padding(.top, 2)

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(store.sourceLabel(forSourceId: source.id) ?? store.sourceDisplayName(forType: source.type))
                        .scaledFont(size: 14, weight: .semibold)
                        .foregroundStyle(Theme.textPrimary)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    statePill(status: status, paused: !source.enabled, archived: source.archived)
                }

                Text(source.accountId)
                    .scaledFont(size: 11, design: .monospaced)
                    .foregroundStyle(Theme.textMuted)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)

                metadataRow(
                    docCount: docCount,
                    pctIndexed: pctIndexed,
                    hostName: hostName,
                    noticeSections: noticeSections
                )

                if let progress = status?.runningProgress {
                    SyncProgressLine(
                        progress: progress,
                        unitName: status?.unitName,
                        fontSize: 10,
                        color: Theme.textMuted
                    )
                }

                if let activity, let title = activityTitle(activity) {
                    HStack(spacing: 6) {
                        Image(systemName: "doc.text")
                            .font(.system(size: 9))
                            .foregroundStyle(Theme.textMuted)
                        Text(title)
                            .scaledFont(size: 11)
                            .foregroundStyle(Theme.textSecondary)
                            .lineLimit(1)
                        Text("·")
                            .foregroundStyle(Theme.textMuted)
                        Text(formatTimeAgo(activity.latestActivityAt) ?? "")
                            .scaledFont(size: 11)
                            .foregroundStyle(Theme.textMuted)
                    }
                }
            }
        }
        .padding(.horizontal, Theme.Spacing.md)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .sourceNoticesAccessibilityAction(sections: noticeSections, presentation: $noticesPresentation)
    }

    /// Counts, index progress and host, with one notice icon standing for
    /// every device's notices — the row has no room for one per device; the
    /// detail screen places them beside each device. Above the default text
    /// size, when they don't fit on one line, each takes its own line.
    @ViewBuilder
    private func metadataRow(
        docCount: Int,
        pctIndexed: Double?,
        hostName: String?,
        noticeSections: [SourceNoticeSection]
    )
        -> some View {
        let items = { (stacked: Bool) in
            metadataItems(
                docCount: docCount,
                pctIndexed: pctIndexed,
                hostName: hostName,
                noticeSections: noticeSections,
                stacked: stacked
            )
        }
        if dynamicTypeSize > .large {
            ViewThatFits(in: .horizontal) {
                items(false)
                items(true)
            }
        } else {
            items(false)
        }
    }

    private func metadataItems(
        docCount: Int,
        pctIndexed: Double?,
        hostName: String?,
        noticeSections: [SourceNoticeSection],
        stacked: Bool
    )
        -> some View {
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            if docCount > 0 {
                Text("\(docCount)")
                    .font(.scaledSystem(size: 11, weight: .semibold, at: dynamicTypeSize))
                    .foregroundStyle(Theme.textSecondary)
                    .monospacedDigit()
                    + Text(" \(store.sourceUnitName(forSourceType: source.type) ?? unitName(for: source))")
                    .font(.scaledSystem(size: 11, at: dynamicTypeSize))
                    .foregroundStyle(Theme.textMuted)
            }
            if let pct = pctIndexed {
                let isFull = pct >= 100
                let color: Color = isFull ? Theme.success : Theme.warning
                HStack(spacing: 3) {
                    Circle().fill(color).frame(width: 5, height: 5)
                    Text("\(Int(pct))% indexed")
                        .scaledFont(size: 11)
                        .foregroundStyle(color)
                        .monospacedDigit()
                }
            }
            if let hostName, !hostName.isEmpty {
                if !stacked {
                    Text("·")
                        .foregroundStyle(Theme.textMuted)
                }
                Text(hostName)
                    .scaledFont(size: 11)
                    .foregroundStyle(Theme.textMuted)
                    .lineLimit(1)
            }
            SourceNoticeSummaryIcon(sections: noticeSections, presentation: $noticesPresentation)
        }
    }

    @ViewBuilder
    private func statePill(status: SourceSyncStatus?, paused: Bool, archived: Bool = false) -> some View {
        let raw = archived ? "historical" : paused ? "paused" : (status?.state ?? "idle")
        let label = pillLabel(state: raw)
        OmnesisPill(text: label, colors: Theme.pillColor(forState: raw, paused: paused && !archived))
    }

    private func pillLabel(state: String) -> String {
        switch state {
        case "syncing": "syncing"
        case "synced", "completed": "synced"
        case "error": "error"
        case "needs-auth": "auth"
        case "auth-expiring": "expiring"
        case "stale": "stale"
        case "rate-limited": "limited"
        case "paused": "paused"
        case "idle": "idle"
        case "disabled": "disabled"
        default: state
        }
    }

    private func activityTitle(_ a: StatusSnapshot.LatestActivity) -> String? {
        if a.kind == "document" {
            let title = a.title ?? ""
            return title.isEmpty ? "(untitled)" : title
        }
        if a.kind == "analytics" {
            return a.tableDisplayName ?? a.tableName
        }
        return nil
    }

    private func unitName(for source: SourceRecord) -> String {
        switch source.type {
        case "gmail", "outlook-email": "emails"
        case "google-calendar": "events"
        case "apple-notes", "obsidian", "notion-pages": "notes"
        case "apple-reminders", "things": "tasks"
        case "apple-contacts", "google-contacts": "contacts"
        case "browser-history": "visits"
        case "chrome-bookmarks": "bookmarks"
        case "google-drive": "files"
        case "apple-imessage", "whatsapp-messages": "messages"
        case "strava-activities": "activities"
        case "screen-time": "sessions"
        case "notion-databases": "rows"
        default: "docs"
        }
    }
}

// MARK: - Per-source detail view

@available(iOS 17.0, *)
struct SourceDetailView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let sourceId: String
    @State private var showRemoveConfirm = false
    @State private var showResyncConfirm = false
    @State private var showDebugSheet = false
    @State private var actionError: String?
    @State private var actionInFlight = false
    /// Where the last sync or resync went, or what a move did.
    @State private var actionNote: String?
    @State private var hostChange: HostChange?
    @State private var importing = false
    @State private var admin: SourceAdminModel

    /// `admin` fills what the devices and the source's type declare without a
    /// request; previews and snapshots pass it.
    init(sourceId: String, admin: SourceAdminModel? = nil) {
        self.sourceId = sourceId
        _admin = State(initialValue: admin ?? SourceAdminModel())
    }

    var body: some View {
        ScrollView {
            if let source = store.sources.first(where: { $0.id == sourceId })
                ?? (store.isInternalSource(sourceId) ? store.internalSourceRecord(for: sourceId) : nil) {
                VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    SourceDetailHeader(source: source)
                    statusCard(source: source)
                    actionsCard(source: source)

                    if !store.isInternalSource(source.id), !source.archived {
                        Text(
                            "Pause stops ingestion for the whole source and keeps its data and cursors. "
                                + "Remove purges the entire source for all devices."
                        )
                        .font(.footnote).foregroundStyle(Theme.textSecondary)
                    }
                    if let actionNote {
                        Text(actionNote)
                            .font(.footnote)
                            .foregroundStyle(Theme.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    aboutCard(source: source)

                    if let err = actionError {
                        Label(err, systemImage: "exclamationmark.triangle.fill")
                            .font(.footnote)
                            .foregroundStyle(Theme.danger)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(Theme.Spacing.lg)
            } else {
                Text("Source no longer exists")
                    .foregroundStyle(Theme.textMuted)
                    .padding()
            }
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(sourceTitle())
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showRemoveConfirm) {
            SourceDepartureConfirmation(sourceName: sourceTitle(), wholeSource: true) {
                Task {
                    await run { try await store.removeSource(sourceId: sourceId) }
                    if actionError == nil { dismiss() }
                }
            }
        }
        .sourceResyncConfirmation(
            isPresented: $showResyncConfirm,
            prompt: SourceResyncPrompt(
                offer: resyncOffer,
                sourceName: sourceTitle(),
                brainNote: sourceResyncBrainNote(status: store.statusSnapshot),
                members: ResyncMembers(devices: adminOptions?.members ?? [], modes: adminOptions?.memberModes ?? [])
            )
        ) { mode, deviceId in
            Task {
                await run {
                    let answer = try await store.resync(sourceId: sourceId, mode: mode, deviceId: deviceId)
                    actionNote = answer.map { sourceActionNote($0, names: deviceNames) }
                }
            }
        }
        .sheet(item: $hostChange) { change in
            if let adminOptions {
                HostChangeSheet(change: change, sourceName: sourceTitle(), sourceId: sourceId, options: adminOptions) { device in
                    Task { await run { try await changeHost(change, to: device) } }
                }
            }
        }
        .sheet(isPresented: $importing) {
            if let spec = adminOptions?.historyImport {
                historyImportSheet(spec)
            }
        }
        .task(id: sourceId) {
            guard let client = store.admin, !store.isInternalSource(sourceId) else { return }
            await admin.load(sourceType: sourceType, client: client)
        }
        .sheet(isPresented: $showDebugSheet) {
            SourceDebugSheet(sourceId: sourceId)
        }
        .omnesisColorScheme()
    }

    private func statusCard(source: SourceRecord) -> some View {
        let status = store.syncStatusesBySource[source.id]
        let raw = source.archived ? "historical" : !source.enabled ? "paused" : (status?.state ?? "idle")
        return VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            HStack(spacing: 8) {
                Text("STATUS")
                    .scaledFont(size: 12, weight: .semibold)
                    .tracking(0.5)
                    .foregroundStyle(Theme.textSecondary)
                Rectangle()
                    .fill(Theme.border)
                    .frame(height: 1)
                    .frame(maxWidth: .infinity)
                OmnesisPill(
                    text: sourceStateLabel(raw),
                    colors: Theme.pillColor(forState: raw, paused: !source.enabled && !source.archived)
                )
            }
            .padding(.top, Theme.Spacing.md)
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                if let status {
                    if let ago = formatTimeAgo(status.lastSyncAt) {
                        SourceFactRow("Last sync", value: ago)
                    }
                    if let unit = status.unitName {
                        SourceFactRow("Unit", value: unit)
                    }
                    if let progress = status.runningProgress {
                        SyncProgressLine(
                            progress: progress,
                            unitName: status.unitName,
                            fontSize: 11,
                            color: Theme.textMuted
                        )
                    }
                }
                if let pct = store.indexStats?.bySource?[source.id]?.percentIndexed {
                    HStack {
                        Text("Indexed")
                            .scaledFont(size: 12)
                            .foregroundStyle(Theme.textSecondary)
                        Spacer()
                        Text("\(Int(pct))%")
                            .scaledFont(size: 12, weight: .semibold)
                            .foregroundStyle(pct >= 100 ? Theme.success : Theme.warning)
                            .monospacedDigit()
                    }
                }
            }
        }
    }

    private func actionsCard(source: SourceRecord) -> some View {
        // Gateway-internal sources have no sync engine, registration or host device to act on —
        // Recent items is the whole card. Document deletion lives on that page.
        VStack(spacing: 0) {
            if !store.isInternalSource(source.id) {
                if !source.archived {
                    if adminOptions?.canSync != false {
                        actionButton(
                            label: actionInFlight ? "Working…" : "Sync now",
                            systemImage: "arrow.triangle.2.circlepath",
                            color: source.enabled ? Theme.accent : Theme.textMuted
                        ) {
                            Task {
                                await run {
                                    let outcome = try await store.triggerSync(sourceId: source.id)
                                    actionNote = sourceActionNote(.sync(outcome), names: deviceNames)
                                }
                            }
                        }
                        .disabled(!source.enabled)
                        Divider().background(Theme.borderLight)
                    }
                    actionButton(
                        label: source.enabled ? "Pause sync — keep data" : "Resume sync",
                        systemImage: source.enabled ? "pause.circle" : "play.circle",
                        color: Theme.textPrimary
                    ) {
                        Task {
                            await run {
                                try await store.setEnabled(sourceId: source.id, enabled: !source.enabled)
                            }
                        }
                    }
                    Divider().background(Theme.borderLight)
                    SignInAgainRow(source: source)
                }
                if let adminOptions {
                    adminRows(adminOptions)
                }
                SourceSettingsLink(source: source)
                actionButton(
                    label: "Debug",
                    systemImage: "ant",
                    color: Theme.textPrimary
                ) {
                    showDebugSheet = true
                }
                Divider().background(Theme.borderLight)
                if !source.archived, resyncOffer != .unavailable {
                    actionButton(
                        label: "Resync",
                        systemImage: "arrow.counterclockwise.circle",
                        color: resyncOffer == .wipeOnly ? Theme.danger : Theme.textPrimary
                    ) {
                        showResyncConfirm = true
                    }
                    Divider().background(Theme.borderLight)
                }
                if adminOptions?.historyImport != nil { importRow }
                actionButton(
                    label: "Remove entire source",
                    systemImage: "trash",
                    color: Theme.danger
                ) {
                    showRemoveConfirm = true
                }
                Divider().background(Theme.borderLight)
            }
            NavigationLink {
                SourceRecentDocumentsView(sourceId: source.id)
            } label: {
                SourceNavigationRow("Recent items", systemImage: "doc.text.magnifyingglass", color: Theme.accent)
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder
    private var importRow: some View {
        actionButton(label: SourceAdminCopy.importMenu, systemImage: "clock.arrow.circlepath", color: Theme.textPrimary) {
            admin.historyImport.reset()
            importing = true
        }
        Divider().background(Theme.borderLight)
    }

    /// The source's devices and page capture, where its type has them.
    @ViewBuilder
    private func adminRows(_ options: SourceAdminOptions) -> some View {
        ForEach(options.hostChanges) { change in
            let row: (label: String, symbol: String) = switch change {
            case .join: (SourceAdminCopy.joinMenu, "plus.circle")
            case .detach: (SourceAdminCopy.detachMenu, "minus.circle")
            case .move: (SourceAdminCopy.moveMenu, "arrow.left.arrow.right")
            }
            actionButton(label: row.label, systemImage: row.symbol, color: Theme.textPrimary) { hostChange = change }
            Divider().background(Theme.borderLight)
        }
        if options.capturesPages {
            NavigationLink {
                WebCaptureSettingsScreen(sourceId: sourceId)
            } label: {
                SourceNavigationRow(SourceAdminCopy.captureMenu, systemImage: "globe", color: Theme.textPrimary)
            }
            .buttonStyle(.plain)
            Divider().background(Theme.borderLight)
        }
    }

    private var adminOptions: SourceAdminOptions? {
        guard !store.isInternalSource(sourceId), let source = store.sources.first(where: { $0.id == sourceId }) else {
            return nil
        }
        return SourceAdminOptions(
            source: source,
            descriptor: admin.descriptor,
            devices: admin.devices,
            thisDeviceId: store.pairing?.deviceId
        )
    }

    private var sourceType: String {
        store.sources.first { $0.id == sourceId }?.type ?? sourceTypeFromId(sourceId)
    }

    private var deviceNames: [String: String] {
        store.deviceNamesById.merging(admin.deviceNames) { _, latest in latest }
    }

    private func changeHost(_ change: HostChange, to device: DeviceChoice) async throws {
        guard let client = store.admin else { throw GatewayClient.Error.invalidResponse }
        actionNote = try await admin.change(change, sourceId: sourceId, device: device, client: client)
        await store.refreshSources()
        await admin.load(sourceType: sourceType, client: client)
    }

    private func historyImportSheet(_ spec: HistoryImportSpec) -> some View {
        HistoryImportSheet(
            spec: spec,
            device: adminOptions?.members.first?.name ?? SourceAdminCopy.theDevice,
            phase: admin.historyImport.phase,
            onStart: { values in
                guard let client = store.admin else { return }
                admin.historyImport.start(values, gateway: .init(sourceId: sourceId, client: client))
            },
            onCancelImport: {
                guard let client = store.admin else { return }
                Task { await admin.historyImport.cancel(gateway: .init(sourceId: sourceId, client: client)) }
            }
        )
    }

    private func actionButton(
        label: String,
        systemImage: String,
        color: Color,
        action: @escaping () -> Void
    )
        -> some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.sm) {
                Image(systemName: systemImage)
                    .font(.system(size: 14))
                    .foregroundStyle(color)
                    .frame(width: 20)
                Text(label)
                    .scaledFont(size: 14)
                    .foregroundStyle(color)
                Spacer()
                if !actionInFlight {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.textMuted)
                }
            }
            .padding(.horizontal, Theme.Spacing.md)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(actionInFlight)
    }

    private func aboutCard(source: SourceRecord) -> some View {
        FlatSection("About") {
            VStack(alignment: .leading, spacing: 8) {
                SourceFactRow("Type", value: source.type, mono: true)
                SourceFactRow("Account", value: source.accountId, mono: true)
                hostDevicesRow(source)
                SourceFactRow("Source ID", value: source.id, mono: true)
            }
        }
    }

    /// Every host and its notices. A status member missing from the registration
    /// still gets its line, so no device’s notices go unshown.
    private func hostDevicesRow(_ source: SourceRecord) -> some View {
        let entries = store.hostNoticeEntries(for: source)
        return HStack(alignment: .top) {
            Text(source.archived ? "Historical data from" : store.isInternalSource(source.id) ? "Host" : entries
                .count == 1 ? "Host device" : "Host devices")
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textSecondary)
            Spacer(minLength: 12)
            VStack(alignment: .trailing, spacing: 4) {
                ForEach(entries) { entry in
                    HStack(spacing: 4) {
                        SourceNoticeIcons(notices: entry.notices, deviceName: entry.name)
                        Text(entry.name)
                            .scaledFont(size: 12, design: entry.isResolved ? nil : .monospaced)
                            .foregroundStyle(Theme.textPrimary)
                            .multilineTextAlignment(.trailing)
                            .lineLimit(2)
                    }
                    if source.hostDeviceIds.count > 1, source.hosts(entry.id) {
                        memberStateLine(source, deviceId: entry.id)
                    }
                }
            }
        }
    }

    private func memberStateLine(_ source: SourceRecord, deviceId: String) -> some View {
        let state = SourceMemberState(
            source: source,
            status: store.syncStatusesBySource[source.id],
            device: admin.devices.first { $0.id == deviceId },
            deviceId: deviceId
        )
        return Text(state.label(ago: formatTimeAgo))
            .scaledFont(size: 11)
            .foregroundStyle(state.needsAttention ? Theme.danger : state == .syncing ? Theme.accent : Theme.textSecondary)
    }

    /// What Resync can do for this source on the paired gateway.
    private var resyncOffer: SourceResyncOffer {
        SourceResyncOffer(resyncModes: store.sources.first { $0.id == sourceId }?.resyncModes)
    }

    private func sourceTitle() -> String {
        if let label = store.sourceLabel(forSourceId: sourceId) {
            return label
        }
        guard let source = store.sources.first(where: { $0.id == sourceId }) else {
            return sourceId
        }
        return store.sourceDisplayName(forType: source.type)
    }

    private func run(_ action: @escaping () async throws -> Void) async {
        actionInFlight = true
        actionNote = nil
        defer { actionInFlight = false }
        do {
            try await action()
            actionError = nil
        } catch let e {
            actionError = gatewayActionError(e)
        }
    }
}

// MARK: - Debug sheet

/// Bottom sheet that fetches `/admin/sources/:id/debug` and renders the
/// raw JSON response. The collector returns whatever per-source debug
/// info it has — pretty-printing is sufficient for an iOS surface
/// (anyone who needs to slice it goes to the portal).
@available(iOS 17.0, *)
struct SourceDebugSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let sourceId: String
    @State private var output: String?
    @State private var coverage: SourceCoverageState?
    @State private var error: String?
    @State private var loading = true

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    if let coverage {
                        SourceCoverageView(state: coverage)
                    }
                    if loading {
                        LoadingSkeleton(style: .detail, count: 8, label: "Fetching debug info…")
                    } else if let error {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(Theme.danger)
                    } else if let output {
                        Text(output)
                            .scaledFont(size: 11, design: .monospaced)
                            .foregroundStyle(Theme.textPrimary)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(Theme.Spacing.lg)
            }
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle("Debug")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button("Done") { dismiss() }
                        .tint(Theme.accent)
                }
            }
            .task { await load() }
        }
        .omnesisColorScheme()
    }

    private func load() async {
        guard !store.isInternalSource(sourceId) else {
            error = "Internal sources have nothing to debug."
            loading = false
            return
        }
        guard let admin = store.admin else {
            error = "Not paired"
            loading = false
            return
        }
        loading = true
        do {
            coverage = try await .read(admin.sourceWatermark(sourceId: sourceId))
        } catch {
            coverage = .unavailable(gatewayActionError(error))
        }
        do {
            let value = try await admin.sourceDebug(sourceId: sourceId)
            output = prettyPrint(value)
        } catch let e {
            error = gatewayActionError(e)
        }
        loading = false
    }

    /// Recursive pretty-printer for JSONValue. Two-space indent.
    private func prettyPrint(_ v: JSONValue, indent: Int = 0) -> String {
        let pad = String(repeating: "  ", count: indent)
        switch v {
        case .null: return "null"
        case .bool(let b): return b ? "true" : "false"
        case .int(let i): return "\(i)"
        case .double(let d): return "\(d)"
        case .string(let s): return "\"\(s)\""
        case .array(let arr):
            if arr.isEmpty { return "[]" }
            let inner = arr.map { prettyPrint($0, indent: indent + 1) }
            return "[\n" + inner.map { pad + "  " + $0 }.joined(separator: ",\n") + "\n" + pad + "]"
        case .object(let obj):
            if obj.isEmpty { return "{}" }
            let keys = obj.keys.sorted()
            let inner = keys.map { key in
                "\"\(key)\": " + prettyPrint(obj[key] ?? .null, indent: indent + 1)
            }
            return "{\n" + inner.map { pad + "  " + $0 }.joined(separator: ",\n") + "\n" + pad + "}"
        }
    }
}

/// Format an ISO timestamp as a compact relative phrase. Returns nil
/// if the input is missing or unparseable so callers can omit the row.
func timeAgo(_ iso: String?) -> String? {
    formatTimeAgo(iso)
}

/// Turn a source type id into a user-facing label.
func humanName(for type: String) -> String {
    switch type {
    case "gmail": "Gmail"
    case "google-calendar": "Google Calendar"
    case "google-drive": "Google Drive"
    case "google-contacts": "Google Contacts"
    case "apple-notes": "Apple Notes"
    case "apple-reminders": "Apple Reminders"
    case "apple-imessage", "apple-messages": "Apple iMessage"
    case "apple-contacts": "Apple Contacts"
    case "apple-health": "Apple Health"
    case "whatsapp-messages": "WhatsApp"
    case "obsidian": "Obsidian"
    case "chrome-bookmarks": "Chrome Bookmarks"
    case "browser-history": "Browser History"
    case "things": "Things 3"
    case "notion-pages": "Notion Pages"
    case "notion-databases": "Notion Databases"
    case "outlook-email": "Outlook"
    case "strava-activities": "Strava"
    case "screen-time": "Screen Time"
    default: type
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Sources — whole-source cleanup pending") {
    SourcesView(menuOpen: .constant(false))
        .environment(AppStore.preview(pendingSourceRemovals: [PreviewMocks.pendingSourceRemoval]))
}

@available(iOS 17.0, *)
#Preview("Sources — populated") {
    @Previewable @State var menuOpen = false
    return SourcesView(menuOpen: $menuOpen)
        .environment(AppStore.preview(
            sources: PreviewMocks.sources,
            statusesBySource: PreviewMocks.syncStatuses,
            deviceNames: PreviewMocks.deviceNames,
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats
        ))
}

@available(iOS 17.0, *)
#Preview("Sources — empty") {
    @Previewable @State var menuOpen = false
    return SourcesView(menuOpen: $menuOpen)
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Sources — first-load error") {
    @Previewable @State var menuOpen = false
    return SourcesView(menuOpen: $menuOpen)
        .environment(AppStore.preview(sourcesError: URLError(.cannotConnectToHost)))
}

@available(iOS 17.0, *)
#Preview("Sources — inline refresh banner") {
    @Previewable @State var menuOpen = false
    return SourcesView(menuOpen: $menuOpen)
        .environment(AppStore.preview(
            sources: PreviewMocks.sources,
            statusesBySource: PreviewMocks.syncStatuses,
            deviceNames: PreviewMocks.deviceNames,
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            sourcesError: URLError(.notConnectedToInternet)
        ))
}

@available(iOS 17.0, *)
#Preview("Source detail — synced") {
    NavigationStack {
        SourceDetailView(sourceId: PreviewMocks.sourceAppleNotes.id)
            .environment(AppStore.preview(
                sources: PreviewMocks.sources,
                statusesBySource: PreviewMocks.syncStatuses,
                deviceNames: PreviewMocks.deviceNames,
                indexStats: PreviewMocks.indexStats
            ))
    }
}

@available(iOS 17.0, *)
#Preview("Source detail — multiple hosts, pause keeps data, removal affects every host") {
    NavigationStack {
        SourceDetailView(sourceId: PreviewMocks.sourceAppleHealth.id)
            .environment(AppStore.preview(
                sources: PreviewMocks.sources,
                statusesBySource: PreviewMocks.syncStatuses,
                deviceNames: PreviewMocks.deviceNames,
                indexStats: PreviewMocks.indexStats
            ))
    }
}

@available(iOS 17.0, *)
#Preview("Source detail — syncing") {
    NavigationStack {
        SourceDetailView(sourceId: PreviewMocks.sourceGmail.id)
            .environment(AppStore.preview(
                sources: PreviewMocks.sources,
                statusesBySource: PreviewMocks.syncStatuses,
                deviceNames: PreviewMocks.deviceNames,
                indexStats: PreviewMocks.indexStats
            ))
    }
}

@available(iOS 17.0, *)
#Preview("Source detail — notices beside each member device") {
    NavigationStack {
        SourceDetailView(sourceId: PreviewMocks.sourceSharedVault.id)
            .environment(AppStore.preview(
                sources: PreviewMocks.sources,
                statusesBySource: PreviewMocks.syncStatuses,
                deviceNames: PreviewMocks.deviceNames,
                indexStats: PreviewMocks.indexStats
            ))
    }
}

@available(iOS 17.0, *)
#Preview("Source detail — error") {
    NavigationStack {
        SourceDetailView(sourceId: PreviewMocks.sourceWhatsApp.id)
            .environment(AppStore.preview(
                sources: PreviewMocks.sources,
                statusesBySource: PreviewMocks.syncStatuses,
                deviceNames: PreviewMocks.deviceNames,
                indexStats: PreviewMocks.indexStats
            ))
    }
}
#endif
#endif
