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

/// Sources keeps suggesting only connections the library does not already have.
/// An offline device still counts. A source retained after unpairing also counts.
struct DesktopSourceSuggestions {
    static let assistants: [DesktopAssistantKind] = [.claude, .chatgpt, .grok, .muse, .antigravity, .openclaw, .hermes]

    let phone: Bool
    let browser: DesktopDescriptor?
    let safari: Bool
    let assistant: Bool
    var count: Int { [phone, browser != nil, safari, assistant].filter { $0 }.count }

    init(devices: [DesktopDevice], sources: [DesktopSource], descriptors: [DesktopDescriptor],
         capture: DesktopSafariCaptureProgress, assistant: Bool) {
        let browser = DesktopAddSourceCatalog.browserCapture(descriptors)
        let kinds = Set(devices.filter { $0.revokedAt == nil }.map(\.kind))
        let phones = Set(["ios", "android"])
        let phoneIDs = Set(devices.filter { phones.contains($0.kind) }.map(\.id))
        phone = kinds.isDisjoint(with: phones) && !sources.contains { source in
            phoneIDs.contains(source.deviceId) || !phoneIDs.isDisjoint(with: source.members ?? []) ||
                source.archivedDevices?.contains(where: { phones.contains($0.kind) }) == true
        }
        self.browser = kinds.contains("browser") || sources.contains { $0.type == browser?.id } ? nil : browser
        safari = capture.available && capture.extensionState != .unknown && !capture.isOn && !capture.skipped
        self.assistant = assistant
    }
}

/// The Sources page: a table of every source with its state, count, how much is searchable, its last
/// collection, newest item and computer, as the browser shows it. Problems come first, each with the
/// one action that fixes it. The page keeps itself current while visible.
struct DesktopSourcesView: View {
    let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.desktopLibraryNavigator) private var navigator
    @State private var showCollecting = false
    @State private var showingSafari = false
    @State private var connectingPhone = false
    @State private var suggestionWidth: CGFloat = 0
    @State private var browsingRecent: DesktopSource?
    @State private var importing: DesktopSource?
    @State private var detaching: DesktopSourceMember?
    @State private var repairing: DesktopSourceRepair?
    @State private var reconnecting: DesktopDeviceRow?
    @State private var opened: DesktopSource?
    @State private var openedDeviceId: String?
    @State private var health: DesktopSourceHealthMonitor
    @State private var live: DesktopSourcesLive
    @State private var healthRevision = 0
    @State private var sawSources = false
    @State private var resyncing: DesktopSource?
    /// A computer that has something to ask before it can collect a source too.
    @State private var joining: DesktopSourceJoin?
    @State private var removing: DesktopSource?
    @State private var actionFailure: DesktopSourceActionFailure?
    /// One action per source at a time: its row shows it working, then done, and repeat clicks are ignored.
    @StateObject private var running = DesktopActionRunner(confirmation: .seconds(3))
    /// Which action each source's runner is carrying out, for the words its row shows.
    @State private var runningAction: [String: DesktopSourceAction] = [:]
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
                account: store.sourceAccount(source),
                identity: store.sourceIdentity(source.id, sourceType: source.type),
                status: DesktopSourceStatus.make(source: source, health: health.statuses[source.id], devices: store.devices),
                health: health.statuses[source.id]
            )
            // A stable order, so a live table never jumps; what needs the person is in the cards above it.
        }.sorted { $0.sortKey.localizedStandardCompare($1.sortKey) == .orderedAscending }
    }

    private var hasSources: Bool {
        !store.sources.isEmpty || !store.sourceRemovals.isEmpty
    }

    var body: some View {
        @Bindable var store = store
        DesktopPage(title: "Sources") {
            if hasSources, store.api != nil, !usesLibraryOnly {
                Button { store.sourceCatalog = DesktopSourceCatalogSelection() } label: { Label("Add a Source", systemImage: "plus") }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .keyboardShortcut("n", modifiers: [.command, .shift])
                    .accessibilityLabel("Add a Source").accessibilityIdentifier("add-source")
            }
        } content: {
            content
        }
        .desktopPage(item: $store.sourceCatalog, key: "source-catalog") { selection in
            DesktopAddSourcePage(selection: selection, health: health, live: live).environment(store)
        }
        .desktopPage(isPresented: $showCollecting) { DesktopCollectingView().environment(store) }
        .desktopPage(isPresented: $connectingPhone) { DesktopAddDeviceView(phones: true).environment(store) }
        .desktopPage(isPresented: $showingSafari) {
            DesktopSafariCaptureGuide(capture: store.safariCapture) { showingSafari = false }
        }
        .desktopPage(item: $store.startingSource, key: "starting-source") { descriptor in
            if let api = store.api {
                SourceSetupView(flow: store.sourceDraft(descriptor, api: api)).environment(store).id(ObjectIdentifier(api))
            }
        }
        .desktopPage(item: $browsingRecent) { source in
            DesktopSourceRecentPage(source: source, name: name(source)).environment(store)
        }
        .desktopPage(item: $importing) { source in
            if let api = store.api, let descriptor = store.descriptors.first(where: { $0.id == source.type }),
               let spec = descriptor.historyImport {
                DesktopHistoryImportPage(source: source, descriptor: descriptor, spec: spec, api: api).environment(store)
            }
        }
        .desktopPage(item: $opened, onDismiss: { openedDeviceId = nil }) { source in
            DesktopSourceDetailDestination(source: source, focusDeviceId: openedDeviceId, health: health, live: live)
                .environment(store)
        }
        .desktopPage(item: $reconnecting, onDismiss: { healthRevision += 1 }) { device in
            DesktopReconnectDeviceView(device: device).environment(store)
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
        .desktopPage(item: $joining, onDismiss: { healthRevision += 1 }) { join in
            if let api = store.api {
                SourceSetupView(flow: DesktopSourceFlow(descriptor: join.descriptor, api: api, hostId: join.host.id)).environment(store)
            }
        }
        .asksToReadAgain($resyncing, name: name) { source, choice in perform(.resync(choice), on: source) }
        .confirmationDialog(
            "Stop collecting \(detaching.map { name($0.source) } ?? "this source") on \(detaching.map { computer($0.deviceId) } ?? "this computer")?",
            isPresented: Binding(get: { detaching != nil }, set: { if !$0 { detaching = nil } }),
            presenting: detaching
        ) { member in
            Button("Stop Collecting", role: .destructive) { perform(.detach(member.deviceId), on: member.source) }
            Button("Cancel", role: .cancel) {}
        } message: { member in
            Text(member.source.multiDeviceMode == "partitioned"
                ? "What this computer contributed is deleted. The other computers keep collecting. Your originals are not touched."
                : "What it already collected stays in your library. The other computers keep collecting.")
        }
        .confirmationDialog(
            "Remove \(removing.map(name) ?? "this source")?",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            presenting: removing
        ) { source in
            Button("Remove", role: .destructive) { perform(.remove, on: source) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text(
                "Omnesis stops collecting it and deletes what it collected, on every computer. Your original accounts and files are not touched."
            )
        }
        .onChange(of: store.api.map(ObjectIdentifier.init)) {
            if navigator?.path.isEmpty == false { navigator?.path.removeAll() }
            opened = nil
            repairing = nil
            joining = nil
            store.startingSource = nil
            browsingRecent = nil
            importing = nil
        }
        .onChange(of: store.sources.isEmpty, initial: true) { if !store.sources.isEmpty { sawSources = true } }
        .onChange(of: scenePhase) { if scenePhase == .active { healthRevision += 1 } }
        .task(id: store.sourceSettingsFocus) { await openFocusedSource() }
        .task { if observe { await store.safariCapture.observe() } }
        .task(id: store.approvals.canConnectFirstAssistant) {
            guard observe, !usesLibraryOnly, store.approvals.canConnectFirstAssistant, let context = store.apiContext else { return }
            await DesktopAssistantMarks.shared.load(context)
        }
        .task(id: DesktopSourcesRequest(api: store.api.map(ObjectIdentifier.init), revision: healthRevision)) {
            guard observe else { return }
            await health.observe(api: store.api)
        }
        .task(id: DesktopSourcesRequest(api: store.api.map(ObjectIdentifier.init), revision: healthRevision)) {
            guard observe else { return }
            await observeCounts()
        }
    }

    /// This Mac only uses a library kept elsewhere: it shows the library's sources but adds none.
    private var usesLibraryOnly: Bool {
        store.state.usesLibraryOnly
    }

    private var outOfReach: some View {
        DesktopStatusCard(
            kind: .off,
            title: "Can’t reach your library right now",
            message: "Omnesis keeps trying and updates this page when it’s back."
        )
    }

    /// Before the library has said once which sources there are.
    @ViewBuilder private var loading: some View {
        if health.failure != nil || store.sourceMetadataFailure != nil { outOfReach } else { DesktopLoadingRows() }
    }

    @ViewBuilder private var content: some View {
        if usesLibraryOnly { usingOnly }
        if store.sources.isEmpty, store.sourceRemovals.isEmpty, usesLibraryOnly {
            if store.api != nil, !store.sourcesLoaded, !sawSources { loading }
        } else if store.sources.isEmpty, store.sourceRemovals.isEmpty {
            if store.api != nil, !store.sourcesLoaded, !sawSources {
                loading
            } else {
                emptyState
            }
        } else {
            summary
            if let actionFailure {
                DesktopStatusCard(kind: .failed, title: actionFailure.title, message: actionFailure.message) {
                    Button("Close") { self.actionFailure = nil }.accessibilityIdentifier("source-failure-close")
                    Button("Try Again") { perform(actionFailure.action, on: actionFailure.source) }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                }
            }
            if health.failure != nil {
                outOfReach
            }
            if !usesLibraryOnly {
                ForEach(DesktopSourceProblemGroup.groups(rows)) { group in problemCard(group) }
            }
            if !store.sources.isEmpty {
                DesktopSourcesTable(lines: rows.map(line), open: { open($0) }) { source in
                    if usesLibraryOnly {
                        Button("Recent Items", systemImage: "clock") { browsingRecent = source }
                    } else {
                        actions(for: source)
                    }
                }
            }
            if !store.sourceRemovals.isEmpty { removals }
        }
        if store.api != nil, store.sourcesLoaded, !usesLibraryOnly {
            suggestions
        }
    }

    // MARK: - Summary and problems

    private var usingOnly: some View {
        DesktopStatusCard(
            kind: .off,
            title: "This Mac only uses your library",
            message: store.sources.isEmpty
                ? "Sources are added on the computers that collect for your library."
                : store.sources.allSatisfy { DesktopSourceActionPolicy(source: $0, devices: store.devices).historical }
                ? "No computer collects these sources any more. What they collected stays searchable."
                : "Your other computers collect these sources. This Mac adds nothing of its own."
        ) {
            Button("Collect from This Mac") { showCollecting = true }
                .buttonStyle(DesktopButtonStyle(primary: true))
                .accessibilityIdentifier("sources-start-collecting")
        }
        .accessibilityIdentifier("sources-uses-library-only")
    }

    private var summary: some View {
        let all = rows
        let status = DesktopSourceStatus.summary(all.map(\.status), reachable: health.failure == nil, pictures: live.counts.pictures)
        let documents = live.counts.documents ?? 0
        let facts = [all.count == 1 ? "1 source" : "\(all.count) sources"] + (documents > 0 ? [DesktopSourceText.count(
            documents,
            unitName: "documents"
        )] : [])
        return HStack(spacing: DesktopDesignTokens.Space.medium) {
            DesktopStatusBadge(kind: status.kind, label: status.label)
            Text(facts.joined(separator: " · ")).font(DesktopDesignTokens.Typography.secondary)
                .foregroundStyle(DesktopTheme.secondary)
        }
        .padding(.top, -DesktopDesignTokens.Space.small)
        .accessibilityElement(children: .combine).accessibilityIdentifier("sources-summary")
    }

    @ViewBuilder private func problemCard(_ group: DesktopSourceProblemGroup) -> some View {
        let row = group.first
        let name = row.name
        let art = AnyView(DesktopIdentityIcon(art: row.art, size: 28))
        let problem = group.problem
        let retryable = retryable(group)
        switch row.status?.problem {
        case .reconnect(let device):
            DesktopSourceReconnectCard(
                device: computer(device), name: group.name, icon: art, identifier: "source-fix-\(row.source.id)"
            ) {
                store.reconnect(device) { reconnecting = $0 }
            }.accessibilityIdentifier("source-problem-\(row.source.id)")
        case .access(let device) where collects(device):
            let computer = DesktopSourceText.computer(device, devices: store.devices, localId: store.api?.connection.collectorDeviceId)
            DesktopStatusCard(
                kind: .attention,
                title: "Omnesis needs permission to read \(name)",
                message: computer == "This Mac"
                    ? "Allow it in System Settings. Collection resumes by itself."
                    : "Allow it on \(computer). Collection resumes by itself.",
                icon: art
            ) {
                Button("Give Access") { reviewAccess(row.source, device: device) }.buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("source-fix-\(row.source.id)")
            }
        case .signIn(let device):
            signInCard(group, on: device, expiring: false)
        case .expiring(let device):
            signInCard(group, on: device, expiring: true)
        case .access, .failed:
            DesktopSourceProblemCard(
                problem: problem,
                device: deviceName(problem?.deviceId),
                name: group.others.isEmpty ? name : "\(group.others.count + 1) sources",
                icon: AnyView(DesktopIdentityIcon(art: row.art, size: 20)),
                attention: row.status?.kind == .attention,
                overview: true,
                tryNow: retryable.isEmpty ? nil : { retryable.forEach { perform(.sync, on: $0) } },
                trying: retryable.contains { running.isWorking($0.id) }
            ) {
                ForEach([row] + group.others) { item in
                    Button("Details — \(item.sortKey)") { open(item.source) }
                        .accessibilityIdentifier("source-details-\(item.id)")
                }
            }
            .accessibilityIdentifier("source-problem-\(row.source.id)")
        case nil:
            EmptyView()
        }
    }

    private func signInCard(_ group: DesktopSourceProblemGroup, on device: String, expiring: Bool) -> some View {
        let row = group.first
        let shared = ([row] + group.others).contains {
            DesktopSourceActionPolicy(source: $0.source, devices: store.devices).members.count > 1
        }
        return DesktopSourceSignInCard(
            name: group.name, account: group.others.isEmpty ? row.account : nil,
            computer: shared ? DesktopSourceText.inSentence(computer(device)) : nil, expiring: expiring,
            icon: AnyView(DesktopIdentityIcon(art: row.art, size: 28)), identifier: "source-reauth-\(row.source.id)-\(device)"
        ) {
            repairing = DesktopSourceRepair(source: row.source, deviceId: device)
        }
    }

    /// The sources of `group` that can be collected again at once. A phone sends its items when it can.
    private func retryable(_ group: DesktopSourceProblemGroup) -> [DesktopSource] {
        guard collects(group.problem?.deviceId) else { return [] }
        return ([group.first] + group.others).map(\.source).filter {
            DesktopSourceMenu(source: $0, devices: store.devices, descriptor: nil).canCollectNow
        }
    }

    /// Whether the Mac's access flow can fix `device`: a collector, not a phone that fixes its own.
    private func collects(_ device: String?) -> Bool {
        guard let device else { return true }
        return store.devices.first(where: { $0.id == device })?.collects ?? true
    }

    private func deviceName(_ id: String?) -> String? {
        id.map { DesktopSourceText.computer($0, devices: store.devices, localId: store.api?.connection.collectorDeviceId) }
    }

    // MARK: - Rows

    private func line(_ row: DesktopSourceRow) -> DesktopSourcesTableLine {
        var state = row.status.map { (kind: $0.kind, label: $0.label) }
        let id = row.source.id
        if let action = runningAction[id] {
            switch running.phase(id) {
            case .working: state = (.working, action.workingLabel)
            case .done: state = (.ready, action.doneLabel)
            case .idle, .failed: break
            }
        }
        let members = DesktopSourceActionPolicy(source: row.source, devices: store.devices).members
        let collectedBy = members.count > 1 ? "\(members.count) computers" : computer(members.first)
        let reports = row.health?.collectionReports ?? []
        let progress = reports.compactMap { report -> String? in
            guard row.source.enabled, row.status?.kind != .off, let label = report.collectionProgress else { return nil }
            if reports.count > 1, let id = report.deviceId { return computer(id) + " · " + label }
            return label
        }
        return DesktopSourcesTableLine(
            row: row,
            progress: progress,
            state: state,
            count: live.counts.items[id].map { DesktopSourceText.count($0, unitName: row.unitName) },
            indexed: live.counts.indexed[id].map { "\($0)%" },
            lastSync: (row.health?.lastSyncDate ?? row.source.lastSyncedAt.flatMap(DesktopSourceText.date))
                .map { DesktopSourceText.relative($0) },
            lastActivity: live.counts.latestActivity[id].map { DesktopSourceText.relative($0) },
            collectedBy: collectedBy
        )
    }

    private func computer(_ id: String?) -> String {
        guard id != nil else { return "No computer" }
        return DesktopSourceText.computer(id, devices: store.devices, localId: store.api?.connection.collectorDeviceId)
    }

    /// The browser's row actions, in its order: recent items, collect, pause, the computers, settings
    /// when the source has any, reading again, importing history and removing. An action the source's
    /// current setup can't carry out is left out rather than shown disabled; while one of its actions
    /// runs, the others wait.
    @ViewBuilder private func actions(for source: DesktopSource) -> some View {
        let descriptor = store.descriptors.first(where: { $0.id == source.type })
        let menu = DesktopSourceMenu(source: source, devices: store.devices, descriptor: descriptor)
        let busy = running.isWorking(source.id)
        Button("Recent Items", systemImage: "clock") { browsingRecent = source }
        if menu.canCollectNow {
            Button(busy && runningAction[source.id] == .sync ? "Collecting…" : "Collect Now", systemImage: "arrow.clockwise") {
                perform(.sync, on: source)
            }.disabled(busy)
        }
        if menu.canPause {
            Button("Pause", systemImage: "pause") { perform(.pause, on: source) }.disabled(busy)
        } else if menu.canResume {
            Button("Resume", systemImage: "play") { perform(.resume, on: source) }.disabled(busy)
        }
        if !menu.joinCandidates.isEmpty {
            Menu("Collect on Another Computer", systemImage: "plus.rectangle.on.rectangle") {
                ForEach(menu.joinCandidates, id: \.self) { id in
                    if let descriptor, let host = descriptor.devices?.first(where: { $0.id == id }), descriptor.asksToJoin {
                        Button(computer(id) + "…") { joining = DesktopSourceJoin(source: source, descriptor: descriptor, host: host) }
                    } else {
                        Button(computer(id)) { perform(.join(id), on: source) }
                    }
                }
            }.disabled(busy)
        }
        if let descriptor, let next = menu.nextSetup(among: store.sources) {
            Button(next.title, systemImage: "plus") { store.startingSource = descriptor }
        }
        if !menu.detachable.isEmpty {
            Menu("Stop Collecting On", systemImage: "minus.rectangle") {
                ForEach(menu.detachable, id: \.self) { id in
                    Button(computer(id)) { detaching = DesktopSourceMember(source: source, deviceId: id) }
                }
            }.disabled(busy)
        }
        Divider()
        // A source with no setting to show (a gateway that does not say has some) opens from its row alone.
        if source.hasSettings != false {
            Button("Settings…", systemImage: "slider.horizontal.3") { open(source) }
        }
        if menu.canReadAgain {
            Button("Read Everything Again…", systemImage: "arrow.triangle.2.circlepath") { resyncing = source }.disabled(busy)
        }
        if let spec = menu.historyImport {
            Button("\(spec.label)…", systemImage: "square.and.arrow.down") { importing = source }
        }
        Divider()
        Button("Remove…", systemImage: "trash", role: .destructive) { removing = source }.disabled(busy)
    }

    // MARK: - Removals, suggestions and empty state

    private var removals: some View {
        DesktopSection(title: "Being removed") {
            DesktopRowList(items: store.sourceRemovals) { removal in
                let identity = store.sourceIdentity(removal.id, sourceType: removal.type)
                DesktopListRow(
                    title: identity.name,
                    detail: "Deleting what Omnesis collected. Your originals stay where they are.",
                    art: identity.art,
                    status: (.working, "Removing")
                )
            }
        }
    }

    private static let suggestionMinimum: CGFloat = 220

    /// Only the full set needs balanced rows. Smaller sets use the grid's adaptive columns.
    static func suggestionColumns(for width: CGFloat, count: Int) -> Int? {
        guard count == 4 else { return nil }
        return DesktopTileLayout.columns(for: width, minimum: suggestionMinimum)
    }

    @ViewBuilder private var suggestions: some View {
        let options = DesktopSourceSuggestions(
            devices: store.devices, sources: store.sources, descriptors: store.descriptors,
            capture: store.safariCapture.progress, assistant: store.approvals.canConnectFirstAssistant
        )
        if options.count > 0 {
            let columns = Self.suggestionColumns(for: suggestionWidth, count: options.count)
            DesktopSection(title: "More connections") {
                DesktopTileGrid(minimum: Self.suggestionMinimum, uniformText: true, columnCount: columns) {
                    if options.phone {
                        DesktopIconTile(
                            title: "Connect your phone",
                            detail: "Add your health data, photos and notes from your phone.",
                            art: DesktopIdentityArt(color: "#FFFFFF", background: "#3A7BE0", symbol: "iphone"),
                            badgedIcon: true
                        ) { connectingPhone = true }
                            .accessibilityIdentifier("sources-phone")
                    }
                    if let capture = options.browser {
                        DesktopIconTile(
                            title: "Browser extension",
                            detail: "Keep the web pages you read so you can find them again.",
                            art: capture.art,
                            badgedIcon: true
                        ) { store.startingSource = capture }
                            .accessibilityIdentifier("sources-browser-extension")
                    }
                    // A copy of Omnesis that cannot add an extension to Safari offers no Safari tile.
                    if options.safari {
                        DesktopSafariCaptureTile(capture: store.safariCapture) { showingSafari = true }
                    }
                    if options.assistant {
                        let logos = DesktopSourceSuggestions.assistants.map { DesktopAssistantMarks.shared.art($0.mark) }
                        DesktopIconTile(
                            title: "Connect an assistant",
                            detail: "Let Claude, ChatGPT and others ask Omnesis.",
                            art: DesktopIdentityArt(symbol: "sparkles"),
                            logoStrip: logos.filter { $0.image != nil }
                        ) { store.destination = .assistants }
                    }
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { suggestionWidth = $0 }
            }.padding(.top, DesktopDesignTokens.Space.regular)
        }
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopEmptyState(
                symbol: "square.stack.3d.up",
                title: "Bring your information together",
                message: "Connect your mail, messages, notes and files. Your originals stay where they are."
            ) {
                if store.api != nil {
                    Button("Add a Source") { store.sourceCatalog = DesktopSourceCatalogSelection() }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("add-source-empty")
                }
            }
            let popular = DesktopAddSourceCatalog.suggestions(store.descriptors)
            if store.findingSources, store.api != nil {
                DesktopFindingSources().accessibilityIdentifier("sources-finding")
            } else if !popular.isEmpty, store.api != nil {
                DesktopSection(title: "Pick one to start") {
                    DesktopTileGrid {
                        ForEach(popular) { descriptor in
                            DesktopIconTile(title: descriptor.name, detail: descriptor.provider?.name, art: descriptor.art) {
                                store.startingSource = descriptor
                            }
                            .accessibilityIdentifier("sources-start-\(descriptor.id)")
                        }
                    }
                }
            }
        }
    }

    // MARK: - Behaviour

    private func name(_ source: DesktopSource) -> String {
        store.sourceIdentity(source.id, sourceType: source.type).name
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

    /// Runs one row action through the source's runner: its row shows it working, then done, and a
    /// failure becomes the card above the table.
    private func perform(_ action: DesktopSourceAction, on source: DesktopSource) {
        guard let context else { return }
        actionFailure = nil
        let sourceName = name(source)
        runningAction[source.id] = action
        running.run(source.id) {
            do {
                try context.check()
                try await Self.carryOut(action, on: source, in: context)
                await store.refresh(reportFailure: false)
                healthRevision += 1
            } catch {
                guard context.isCurrent, !(error is CancellationError) else { throw CancellationError() }
                actionFailure = DesktopSourceActionFailure(
                    source: source,
                    action: action,
                    title: action.failureTitle(sourceName),
                    message: DesktopSourceText.plain(
                        error,
                        fallback: "Omnesis couldn’t finish this. Check that the computer collecting it is on."
                    )
                )
                throw error
            }
        }
    }

    @MainActor static func carryOut(_ action: DesktopSourceAction, on source: DesktopSource, in scope: DesktopAPIContext) async throws {
        switch action {
        case .sync: try await scope.mutateSourceCollection(source.id, sync: true)
        case .pause: try await scope.mutateSourceCollection(source.id, sync: false, enabled: false)
        case .resume: try await scope.mutateSourceCollection(source.id, sync: false, enabled: true)
        case .join(let device):
            try await scope.mutate("POST", "admin/sources/\(pathPart(source.id))/members", body: ["deviceId": device])
        case .detach(let device):
            try await scope.mutate("DELETE", "admin/sources/\(pathPart(source.id))/members/\(pathPart(device))")
        case .resync(let choice):
            try await scope.perform { try await choice.start(sourceId: source.id, admin: $0.admin) }
        case .remove:
            let flow = DesktopSourceSettingsFlow(source: source, descriptor: nil, api: scope.api)
            await flow.load()
            await flow.removeSource()
            if let error = flow.error, !flow.removalRequested { throw DesktopAPIError.message(error) }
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

    /// Opens a source's page, or what it collected lately on a Mac that only uses the library. In the library
    /// it is opened by value, so a document its page opens stacks above it; on its own, without a library
    /// stack, the page is pushed by a flag.
    private func open(_ source: DesktopSource, focusing deviceId: String? = nil) {
        guard !usesLibraryOnly else {
            browsingRecent = source
            return
        }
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
    let account: String?
    let identity: DesktopSourceIdentity
    let status: DesktopSourceStatus?
    let health: DesktopSourceHealth?
    var id: String {
        source.id
    }

    var name: String {
        identity.name
    }

    var art: DesktopIdentityArt {
        identity.art
    }

    /// The device's own noun for one item, then the provider's.
    var unitName: String? {
        health?.unitName ?? identity.unitName
    }

    var sortKey: String {
        name + " " + (account ?? "")
    }
}

enum DesktopSourceAction: Equatable {
    case sync, pause, resume, remove
    case resync(DesktopSourceResync)
    case join(String), detach(String)

    func failureTitle(_ name: String) -> String {
        switch self {
        case .sync: "Couldn’t collect \(name) now"
        case .pause: "Couldn’t pause \(name)"
        case .resume: "Couldn’t resume \(name)"
        case .remove: "Couldn’t remove \(name)"
        case .resync: "Couldn’t read \(name) again"
        case .join: "Couldn’t add a computer to \(name)"
        case .detach: "Couldn’t stop collecting \(name) there"
        }
    }

    /// What the source's state says while the action runs.
    var workingLabel: String {
        switch self {
        case .sync: "Collecting…"
        case .pause: "Pausing…"
        case .resume: "Resuming…"
        case .remove: "Removing…"
        case .resync(let choice): choice.deletes ? "Starting over…" : "Starting…"
        case .join: "Adding computer…"
        case .detach: "Stopping…"
        }
    }

    /// What it says for a moment once the library has the request.
    var doneLabel: String {
        switch self {
        case .sync: "Collection started"
        case .pause: "Paused"
        case .resume: "Resumed"
        case .remove: "Removing"
        case .resync: "Reading again"
        case .join: "Computer added"
        case .detach: "Stopped there"
        }
    }
}

/// The actions a source's current setup can carry out, as the portal's row menu decides them.
/// Anything not listed here is not offered: no disabled entries, no empty submenus.
struct DesktopSourceMenu {
    let source: DesktopSource
    let devices: [DesktopDevice]
    let descriptor: DesktopDescriptor?

    private var policy: DesktopSourceActionPolicy {
        DesktopSourceActionPolicy(source: source, devices: devices)
    }

    /// A device that pushes what it collects can't be asked to collect now or read again.
    var manual: Bool {
        source.pushBased != true && !policy.historical
    }

    var canCollectNow: Bool {
        manual && policy.canSync
    }

    var canPause: Bool {
        !policy.historical && source.enabled
    }

    var canResume: Bool {
        !policy.historical && !source.enabled && policy.canResume
    }

    /// Connected computers that can start collecting this source too: the gateway names them, and
    /// one it reports offline or no longer has is no destination.
    var joinCandidates: [String] {
        guard DesktopSourceMember.shared(source) else { return [] }
        return (source.joinCandidates ?? []).filter { id in
            devices.contains { $0.id == id && $0.revokedAt == nil && $0.needsPairing != true && $0.online != false }
        }.sorted()
    }

    /// The computers that can stop collecting it: only while another keeps collecting.
    var detachable: [String] {
        guard DesktopSourceMember.shared(source), policy.members.count > 1 else { return [] }
        return policy.members
    }

    /// What another setup of its type would add, or nil. A computer that can join it is offered by name.
    func nextSetup(among sources: [DesktopSource]) -> DesktopNextSetup? {
        policy.historical ? nil : descriptor.flatMap { DesktopNextSetup($0, sources: sources, joinable: joinCandidates) }
    }

    var canReadAgain: Bool {
        manual && !DesktopSourceResync.modes(source).isEmpty
    }

    var historyImport: DesktopDescriptor.HistoryImport? {
        policy.historical ? nil : descriptor?.historyImport
    }
}

/// One computer collecting a source that several computers can share.
struct DesktopSourceMember {
    let source: DesktopSource
    let deviceId: String

    /// Whether several computers can collect this source together.
    static func shared(_ source: DesktopSource) -> Bool {
        ["replicated", "partitioned", "handoff"].contains(source.multiDeviceMode ?? "")
    }
}

/// One more computer to collect a source on, asked on a page of its own.
struct DesktopSourceJoin: Identifiable {
    let source: DesktopSource
    let descriptor: DesktopDescriptor
    let host: DesktopDescriptor.Host
    var id: String { source.id + ":" + host.id }
}

struct DesktopSourceActionFailure {
    let source: DesktopSource
    let action: DesktopSourceAction
    let title: String
    let message: String
}

private struct DesktopSourcesRequest: Equatable {
    let api: ObjectIdentifier?
    let revision: Int
}
