// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Every source, whichever device reads it. Above the list stand the
/// index's own figures and whatever waits for the person; each row says
/// how one source is doing and opens `SourceDetailView`.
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
            ForEach(sorted) { source in
                NavigationLink {
                    SourceDetailView(sourceId: source.id)
                } label: {
                    SourceRowView(source: source, store: store)
                }
                .buttonStyle(.plain)
                if source.id != sorted.last?.id || !store.pendingSourceRemovals.isEmpty { rowDivider }
            }
            ForEach(store.pendingSourceRemovals) { removal in
                RemovingSourceRow(removal: removal, store: store)
                if removal.id != store.pendingSourceRemovals.last?.id { rowDivider }
            }
        }
    }

    /// From where a row's text starts to where it ends.
    private var rowDivider: some View {
        Divider()
            .overlay(Theme.border)
            .padding(.leading, sourceRowIconSize + Theme.Spacing.md)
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

private let sourceRowIconSize: CGFloat = 32

/// One source in the list: its icon, its name, and under them whatever `content` says about it.
@available(iOS 17.0, *)
private struct SourceRowLayout<Content: View>: View {
    let sourceId: String
    let name: String
    let store: AppStore
    @ViewBuilder let content: Content

    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.md) {
            SourceIconView(sourceId: sourceId, store: store, size: sourceRowIconSize).padding(.top, 2)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.body.weight(.medium)).foregroundStyle(Theme.textPrimary)
                content
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .multilineTextAlignment(.leading)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// A source that is being removed, among the others until the last of its data is gone.
@available(iOS 17.0, *)
private struct RemovingSourceRow: View {
    let removal: PendingSourceRemoval
    let store: AppStore

    var body: some View {
        SourceRowLayout(sourceId: removal.id, name: store.sourceDisplayName(forType: removal.type), store: store) {
            StatusLine(text: SourceDetailCopy.removing, color: Theme.textSecondary)
            Text(SourceDetailCopy.removingHint).font(.footnote).foregroundStyle(Theme.textSecondary)
        }
        .opacity(0.75)
    }
}

@available(iOS 17.0, *)
private struct SourceRowView: View {
    let source: SourceRecord
    let store: AppStore

    var body: some View {
        let status = store.syncStatusesBySource[source.id]
        let state = source.archived ? "historical" : !source.enabled ? "paused" : (status?.state ?? "idle")
        let line = SourceRowStatus(
            state: state,
            ago: formatTimeAgo(status?.lastSyncAt),
            notices: status?.allDisplayNotices ?? [],
            percentIndexed: store.indexStats?.bySource?[source.id]?.percentIndexed
        )
        SourceRowLayout(
            sourceId: source.id,
            name: store.sourceLabel(forSourceId: source.id) ?? store.sourceDisplayName(forType: source.type),
            store: store
        ) {
            if source.accountId != "local", !store.isInternalSource(source.id) {
                Text(source.accountId).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            StatusLine(
                text: line.text,
                color: line.noticeSeverity?.color ?? Theme.pillColor(forState: state, paused: state == "paused").foreground
            )
            if let progress = status?.runningProgress {
                SyncProgressLine(progress: progress, unitName: status?.unitName, color: Theme.textSecondary)
                    .padding(.top, 4)
            }
        }
    }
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
#endif
#endif
