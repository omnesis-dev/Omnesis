// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Item counts the Sources page and the source pages it opens share while visible.
@MainActor @Observable
final class DesktopSourcesLive {
    var counts: DesktopSourceCounts
    init(counts: DesktopSourceCounts = .empty) {
        self.counts = counts
    }
}

/// The Sources page: every source with its icon, count, last collection and state. Problems come
/// first, each with the one action that fixes it. The page keeps itself current while visible.
struct DesktopSourcesView: View {
    let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.desktopLibraryNavigator) private var navigator
    @State private var showAdd = false
    @State private var repairing: DesktopSourceRepair?
    @State private var opened: DesktopSource?
    @State private var openedDeviceId: String?
    @State private var health: DesktopSourceHealthMonitor
    @State private var live: DesktopSourcesLive
    @State private var healthRevision = 0
    @State private var sawSources = false
    @State private var resyncing: DesktopSource?
    @State private var removing: DesktopSource?
    @State private var actionFailure: DesktopSourceActionFailure?
    private let observe: Bool

    init(
        initialHealth: DesktopSourceHealthMonitor? = nil,
        initialCounts: DesktopSourceCounts = .empty,
        observeHealth: Bool = true,
        context: DesktopAPIContext? = nil
    ) {
        self.context = context
        _health = State(initialValue: initialHealth ?? DesktopSourceHealthMonitor())
        _live = State(initialValue: DesktopSourcesLive(counts: initialCounts))
        observe = observeHealth
    }

    private var rows: [DesktopSourceRow] {
        store.sources.map { source in
            DesktopSourceRow(
                source: source,
                descriptor: store.descriptors.first(where: { $0.id == source.type }),
                status: DesktopSourceStatus.make(source: source, health: health.statuses[source.id], devices: store.devices),
                health: health.statuses[source.id]
            )
        }.sorted { lhs, rhs in
            if lhs.status?.needsPerson == true, rhs.status?.needsPerson != true { return true }
            if rhs.status?.needsPerson == true, lhs.status?.needsPerson != true { return false }
            return lhs.sortKey.localizedStandardCompare(rhs.sortKey) == .orderedAscending
        }
    }

    var body: some View {
        DesktopPage(title: "Sources") {
            if !store.sources.isEmpty || store.api != nil {
                Button { showAdd = true } label: { Label("Add a source", systemImage: "plus") }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .keyboardShortcut("n", modifiers: [.command, .shift])
                    .accessibilityLabel("Add a source").accessibilityIdentifier("add-source")
            }
        } content: {
            content
        }
        .desktopPage(isPresented: $showAdd) { DesktopAddSourcePage().environment(store) }
        .desktopPage(item: $opened, onDismiss: { openedDeviceId = nil }) { source in
            DesktopSourceDetailDestination(source: source, focusDeviceId: openedDeviceId, health: health, live: live)
                .environment(store)
        }
        .desktopPage(item: $repairing) { repair in
            if let api = store.api, let descriptor = store.descriptors.first(where: { $0.id == repair.source.type }) {
                SourceSetupView(flow: DesktopSourceFlow(
                    descriptor: descriptor,
                    api: api,
                    accountId: repair.source.accountId,
                    hostId: repair.deviceId,
                    repairSourceId: repair.source.id
                )).environment(store)
            }
        }
        .confirmationDialog(
            "Read \(resyncing.map(name) ?? "this source") again?",
            isPresented: Binding(get: { resyncing != nil }, set: { if !$0 { resyncing = nil } }),
            presenting: resyncing
        ) { source in
            DesktopSourceResyncButtons(source: source, name: name(source)) { mode in perform(.resync(mode), on: source) }
        } message: { source in
            Text(DesktopSourceResyncButtons.message(source: source, name: name(source)))
        }
        .confirmationDialog(
            "Remove \(removing.map(name) ?? "this source")?",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            presenting: removing
        ) { source in
            Button("Remove", role: .destructive) { perform(.remove, on: source) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Omnesis stops collecting it and deletes what it collected. Your original accounts and files are not touched.")
        }
        .onChange(of: store.api.map(ObjectIdentifier.init)) {
            navigator?.path.removeAll()
            opened = nil
            repairing = nil
            showAdd = false
        }
        .onChange(of: store.sources.isEmpty, initial: true) { if !store.sources.isEmpty { sawSources = true } }
        .onChange(of: scenePhase) { if scenePhase == .active { healthRevision += 1 } }
        .task(id: store.sourceSettingsFocus) { await openFocusedSource() }
        .task(id: DesktopSourcesRequest(api: store.api.map(ObjectIdentifier.init), revision: healthRevision)) {
            guard observe else { return }
            await health.observe(api: store.api)
        }
        .task(id: DesktopSourcesRequest(api: store.api.map(ObjectIdentifier.init), revision: healthRevision)) {
            guard observe else { return }
            await observeCounts()
        }
    }

    @ViewBuilder private var content: some View {
        if store.sources.isEmpty, store.sourceRemovals.isEmpty {
            if store.api != nil, !store.sourcesLoaded, !sawSources {
                DesktopLoadingRows()
            } else {
                emptyState
            }
        } else {
            summary
            if let actionFailure {
                DesktopStatusCard(kind: .failed, title: actionFailure.title, message: actionFailure.message) {
                    Button("Try again") { perform(actionFailure.action, on: actionFailure.source) }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                }
            }
            if health.failure != nil {
                DesktopStatusCard(
                    kind: .off,
                    title: "Can’t reach your library right now",
                    message: "Omnesis keeps trying and updates this page when it’s back."
                )
            }
            ForEach(rows.filter { $0.status?.needsPerson == true }) { row in problemCard(row) }
            DesktopRowList(items: rows) { row in sourceRow(row) }
            if !store.sourceRemovals.isEmpty { removals }
            suggestions
        }
    }

    // MARK: - Summary and problems

    private var summary: some View {
        let all = rows
        let needing = all.filter { $0.status?.needsPerson == true }.count
        let collecting = all.contains { $0.status?.kind == .working }
        let total = all.reduce(0) { $0 + (live.counts.items[$1.source.id] ?? 0) }
        let kind: DesktopStatusKind = needing > 0 ? .attention : collecting ? .working : .ready
        let label = needing > 0
            ? (needing == 1 ? "1 source needs you" : "\(needing) sources need you")
            : collecting ? "Collecting" : "All up to date"
        let facts = [all.count == 1 ? "1 source" : "\(all.count) sources"] + (total > 0 ? [DesktopSourceText.count(total, unitName: "items")] : [])
        return HStack(spacing: DesktopDesignTokens.Space.medium) {
            DesktopStatusBadge(kind: kind, label: label)
            Text(facts.joined(separator: " · ")).font(DesktopDesignTokens.Typography.secondary)
                .foregroundStyle(DesktopTheme.secondary)
        }
        .padding(.top, -DesktopDesignTokens.Space.small)
        .accessibilityElement(children: .combine).accessibilityIdentifier("sources-summary")
    }

    @ViewBuilder private func problemCard(_ row: DesktopSourceRow) -> some View {
        let name = row.name
        let art = AnyView(DesktopIdentityIcon(art: row.art, size: 28))
        switch row.status?.problem {
        case .access(let device):
            let computer = DesktopSourceText.computer(device, devices: store.devices, localId: store.api?.connection.collectorDeviceId)
            DesktopStatusCard(
                kind: .attention,
                title: "Omnesis needs permission to read \(name)",
                message: computer == "This Mac"
                    ? "Allow it in System Settings. Collection resumes by itself."
                    : "Allow it on \(computer). Collection resumes by itself.",
                icon: art
            ) {
                Button("Give access") { reviewAccess(row.source, device: device) }.buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("source-fix-\(row.source.id)")
            }
        case .signIn(let device):
            DesktopStatusCard(
                kind: .attention,
                title: "Sign in to \(name) again",
                message: "Omnesis can’t collect \(row.account ?? name) until you do.",
                icon: art
            ) {
                Button("Sign in again") { repairing = DesktopSourceRepair(source: row.source, deviceId: device) }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("source-reauth-\(row.source.id)-\(device)")
            }
        case .failed:
            // Omnesis retries a background failure itself, so the card offers the details, not a retry.
            DesktopStatusCard(
                kind: .failed,
                title: "\(name) stopped collecting",
                message: row.health?.displayNotices.first.map(\.title) ?? "Omnesis will keep trying on its own.",
                icon: art
            ) {
                Button("Details") { open(row.source) }.accessibilityIdentifier("source-details-\(row.source.id)")
            }
        case nil:
            EmptyView()
        }
    }

    // MARK: - Rows

    private func sourceRow(_ row: DesktopSourceRow) -> some View {
        var label = row.status?.label
        if let progress = row.status?.progress, row.status?.kind == .working {
            label = "Collecting \(Int((progress * 100).rounded()))%"
        }
        return DesktopListRow(
            title: row.name,
            detail: detail(row),
            art: row.art,
            status: row.status.map { ($0.kind, label ?? $0.label) },
            action: { open(row.source) }
        ) {
            Menu {
                actions(for: row.source)
            } label: {
                Image(systemName: "ellipsis.circle").font(.system(size: 15)).foregroundStyle(DesktopTheme.secondary)
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .accessibilityIdentifier("source-actions-\(row.source.id)")
        }
        .contextMenu { actions(for: row.source) }
        // The row is one combined accessibility element, so its actions are offered as named actions on it.
        .accessibilityActions { actions(for: row.source) }
        // The row holds its own menu, so it is a container that needs its name and state said for it.
        .accessibilityLabel([row.name, label ?? row.status?.label].compactMap { $0 }.joined(separator: ", "))
        .accessibilityIdentifier("source-row-\(row.source.id)")
    }

    private func detail(_ row: DesktopSourceRow) -> String {
        var parts: [String] = []
        if let account = row.account { parts.append(account) }
        if let count = live.counts.items[row.source.id] { parts.append(DesktopSourceText.count(count, unitName: row.descriptor?.unitName)) }
        if let date = row.health?.lastSyncDate ?? live.counts.latestActivity[row.source.id] {
            parts.append("updated " + DesktopSourceText.relative(date))
        }
        let local = store.api?.connection.collectorDeviceId
        let members = DesktopSourceActionPolicy(source: row.source, devices: store.devices).members
        if members.count > 1 {
            parts.append("on \(members.count) computers")
        } else if let only = members.first, only != local {
            parts.append("on " + DesktopSourceText.computer(only, devices: store.devices, localId: local))
        }
        return parts.isEmpty ? (row.descriptor?.description ?? "") : parts.joined(separator: " · ")
    }

    @ViewBuilder private func actions(for source: DesktopSource) -> some View {
        let policy = DesktopSourceActionPolicy(source: source, devices: store.devices)
        Button("Collect now", systemImage: "arrow.clockwise") { perform(.sync, on: source) }.disabled(!policy.canSync)
        if source.enabled {
            Button("Pause", systemImage: "pause") { perform(.pause, on: source) }
        } else {
            Button("Resume", systemImage: "play") { perform(.resume, on: source) }.disabled(!policy.canResume)
        }
        if !DesktopSourceResyncButtons.modes(source).isEmpty {
            Button("Read everything again…", systemImage: "arrow.triangle.2.circlepath") { resyncing = source }
                .disabled(policy.historical)
        }
        Divider()
        Button("Open", systemImage: "info.circle") { open(source) }
        Button("Remove…", systemImage: "trash", role: .destructive) { removing = source }
    }

    // MARK: - Removals, suggestions and empty state

    private var removals: some View {
        DesktopSection(title: "Being removed") {
            DesktopRowList(items: store.sourceRemovals) { removal in
                let descriptor = store.descriptors.first(where: { $0.id == removal.type })
                DesktopListRow(
                    title: descriptor?.name ?? "Source",
                    detail: "Deleting what Omnesis collected. Your originals stay where they are.",
                    art: descriptor?.art,
                    status: (.working, "Removing")
                )
            }
        }
    }

    private var suggestions: some View {
        DesktopSection(title: "More ways to collect") {
            DesktopTileGrid(minimum: 220) {
                DesktopIconTile(
                    title: "Connect your phone",
                    detail: "Add your health data, photos and notes from your phone.",
                    art: DesktopIdentityArt(color: "#FFFFFF", background: "#3A7BE0", symbol: "iphone")
                ) { store.destination = .devices }
                DesktopIconTile(
                    title: "Browser extension",
                    detail: "Keep the web pages you read so you can find them again.",
                    art: DesktopIdentityArt(color: "#FFFFFF", background: "#2E9E7B", symbol: "globe")
                ) { if let url = URL(string: "https://omnesis.dev/docs/setup#browser-extension") { store.openBrowser(url) } }
                DesktopIconTile(
                    title: "Connect an assistant",
                    detail: "Let Claude, ChatGPT and others ask Omnesis.",
                    art: DesktopIdentityArt(color: "#FFFFFF", background: "#7A5AD8", symbol: "sparkles")
                ) { store.destination = .assistants }
            }
        }.padding(.top, DesktopDesignTokens.Space.regular)
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopEmptyState(
                symbol: "square.stack.3d.up",
                title: "Bring your information together",
                message: "Connect your mail, messages, notes and files. Your originals stay where they are."
            ) {
                if store.api != nil {
                    Button("Add a source") { showAdd = true }.buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("add-source-empty")
                }
            }
            let popular = DesktopAddSourceCatalog.choices(store.descriptors).filter { $0.experimental != true }.prefix(8)
            if !popular.isEmpty, store.api != nil {
                DesktopSection(title: "Pick one to start") {
                    DesktopTileGrid {
                        ForEach(Array(popular)) { descriptor in
                            DesktopIconTile(title: descriptor.name, art: descriptor.art) { showAdd = true }
                        }
                    }
                }
            }
        }
    }

    // MARK: - Behaviour

    private func name(_ source: DesktopSource) -> String {
        store.descriptors.first(where: { $0.id == source.type })?.name ?? "this source"
    }

    private func reviewAccess(_ source: DesktopSource, device: String?) {
        let policy = DesktopSourceActionPolicy(source: source, devices: store.devices)
        guard let target = device ?? (policy.members.count == 1 ? policy.members.first : nil), policy.canRepair(target) else {
            open(source)
            return
        }
        store.accessFocus = DesktopAccessTarget(
            descriptorId: source.type, deviceId: target, sourceId: source.id, accountId: source.accountId, params: [:]
        )
        store.presentAccess = true
    }

    private func perform(_ action: DesktopSourceAction, on source: DesktopSource) {
        actionFailure = nil
        let sourceName = name(source)
        context?.run { scope in
            do {
                switch action {
                case .sync: try await scope.mutateSourceCollection(source.id, sync: true)
                case .pause: try await scope.mutateSourceCollection(source.id, sync: false, enabled: false)
                case .resume: try await scope.mutateSourceCollection(source.id, sync: false, enabled: true)
                case .resync(let mode):
                    try await scope.perform { try await $0.admin.resyncSource(sourceId: source.id, mode: mode) }
                case .remove:
                    guard let descriptor = store.descriptors.first(where: { $0.id == source.type }) else { return }
                    let flow = DesktopSourceSettingsFlow(source: source, descriptor: descriptor, api: scope.api)
                    await flow.load()
                    await flow.removeSource()
                    if let error = flow.error, !flow.removalRequested { throw DesktopAPIError.message(error) }
                }
                await store.refresh(reportFailure: false)
                healthRevision += 1
            } catch {
                guard scope.isCurrent, !(error is CancellationError) else { return }
                actionFailure = DesktopSourceActionFailure(
                    source: source,
                    action: action,
                    title: action.failureTitle(sourceName),
                    message: DesktopSourceText.plain(error, fallback: "Omnesis couldn’t finish this. Check that the computer collecting it is on.")
                )
            }
        }
    }

    private func observeCounts() async {
        guard let api = store.api else { return }
        while !Task.isCancelled {
            if let counts = try? await api.sourceCounts(sources: store.sources, descriptors: store.descriptors),
               !Task.isCancelled, store.api === api { live.counts = counts }
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
        }
    }

    private func openFocusedSource() async {
        guard let focus = store.sourceSettingsFocus else { return }
        if !store.sourcesLoaded { await store.refreshPrerequisiteMetadata() }
        guard !Task.isCancelled, store.sourceSettingsFocus == focus else { return }
        store.sourceSettingsFocus = nil
        guard let source = store.sources.first(where: {
            $0.id == focus.sourceId && $0.type == focus.descriptorId && $0.accountId == focus.accountId
        }) else { return }
        open(source, focusing: focus.deviceId)
    }

    /// Opens a source's page. In the library it is opened by value, so a document its page opens
    /// stacks above it; on its own, without a library stack, the page is pushed by a flag.
    private func open(_ source: DesktopSource, focusing deviceId: String? = nil) {
        guard let navigator else {
            openedDeviceId = deviceId
            opened = source
            return
        }
        let (store, health, live) = (store, health, live)
        navigator.open(.place(DesktopPlacePage(id: "source:" + source.id) {
            AnyView(DesktopSourceDetailDestination(source: source, focusDeviceId: deviceId, health: health, live: live)
                .environment(store))
        }))
    }
}

/// One row's resolved presentation.
struct DesktopSourceRow: Identifiable {
    let source: DesktopSource
    let descriptor: DesktopDescriptor?
    let status: DesktopSourceStatus?
    let health: DesktopSourceHealth?
    var id: String {
        source.id
    }

    var name: String {
        descriptor?.name ?? "Source"
    }

    var account: String? {
        DesktopSourceText.account(source, descriptor: descriptor)
    }

    var art: DesktopIdentityArt {
        descriptor?.art ?? DesktopIdentityArt()
    }

    var sortKey: String {
        name + " " + (account ?? "")
    }
}

enum DesktopSourceAction: Equatable {
    case sync, pause, resume, remove
    case resync(SourceResyncMode)

    func failureTitle(_ name: String) -> String {
        switch self {
        case .sync: "Couldn’t collect \(name) now"
        case .pause: "Couldn’t pause \(name)"
        case .resume: "Couldn’t resume \(name)"
        case .remove: "Couldn’t remove \(name)"
        case .resync: "Couldn’t read \(name) again"
        }
    }
}

struct DesktopSourceActionFailure {
    let source: DesktopSource
    let action: DesktopSourceAction
    let title: String
    let message: String
}

/// The two ways to read a source again, offered only as the gateway lists them.
struct DesktopSourceResyncButtons: View {
    let source: DesktopSource
    let name: String
    let choose: (SourceResyncMode) -> Void

    static func modes(_ source: DesktopSource) -> [SourceResyncMode] {
        SourceResyncMode.allCases.filter { (source.resyncModes ?? []).contains($0.rawValue) }
    }

    static func message(source: DesktopSource, name: String) -> String {
        modes(source).contains(.fromScratch)
            ? "Updating keeps everything and search keeps working. Starting over deletes what Omnesis collected from \(name), then imports it again."
            : "Omnesis reads \(name) again and updates what it already has. Nothing is deleted."
    }

    var body: some View {
        let modes = Self.modes(source)
        if modes.contains(.inPlace) { Button("Update what’s here") { choose(.inPlace) } }
        if modes.contains(.fromScratch) { Button("Delete and start over", role: .destructive) { choose(.fromScratch) } }
        Button("Cancel", role: .cancel) {}
    }
}

private struct DesktopSourcesRequest: Equatable {
    let api: ObjectIdentifier?
    let revision: Int
}
