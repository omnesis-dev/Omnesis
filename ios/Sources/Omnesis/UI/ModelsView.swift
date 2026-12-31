// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

private struct ModelsPollingLifetime: Hashable {
    let active: Bool
    let client: ObjectIdentifier?
}

private struct ModelPendingLifetime: Hashable {
    let active: Bool
    let client: ObjectIdentifier?
    let supported: Bool
}

/// Settings → Models, with what the portal's Models tab does
/// (`packages/gateway/portal/js/views/models.js`). One row per capability says
/// which model serves it and whether it works, and opens what configures it:
/// `ModelPickerSheet` for ordinary roles, `DecisionModelSheet` for the Decision
/// model. Backends and provider keys have a page of their own, one row away.
///
/// Source of truth is `GET /admin/models` (+ `GET /admin/system-info` for the
/// fit badge); mutations ride `POST /admin/models/activate`, `PATCH
/// /admin/config` and the local-model lifecycle routes, like the portal, each
/// followed by a refresh and a line that says how the last one went.
@available(iOS 17.0, *)
struct ModelsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase

    @State private var overview: ModelsOverview?
    @State private var system: SystemInfo?
    @State private var loading = true
    @State private var loadError: Error?
    @State private var overviewRefreshGate = ModelOverviewRefreshGate()
    @State private var pictureWork: PictureWork?
    @State private var pendingFeed = ModelPendingFeed()
    @State private var modelStarting = ModelStarting()
    /// The capabilities whose model is loading, as of the last overview.
    @State private var starting: Set<String> = []

    /// Preview-only flag: when true, `.task` never reaches the gateway, so a
    /// seeded snapshot renders deterministically. Always false in production.
    private let isPreview: Bool
    private let initialPickerRole: String?

    init(initialPickerRole: String? = nil) {
        self.isPreview = false
        self.initialPickerRole = initialPickerRole
    }

    #if DEBUG
    /// Preview/snapshot seam: seed the overview + loading flag directly so
    /// snapshots render without a gateway.
    init(
        previewOverview: ModelsOverview?,
        previewLoading: Bool = false,
        previewSystem: SystemInfo? = nil,
        initialPickerRole: String? = nil
    ) {
        self._overview = State(initialValue: previewOverview)
        self._system = State(initialValue: previewSystem)
        self._loading = State(initialValue: previewLoading)
        self.isPreview = true
        self.initialPickerRole = initialPickerRole
    }
    #endif

    var body: some View {
        content
            .navigationTitle(String(localized: "Models"))
            .navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden(true)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    SettingsBackButton()
                }
            }
            .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .refreshable { await load() }
            .task(id: ModelsPollingLifetime(active: scenePhase == .active, client: store.admin.map(ObjectIdentifier.init))) {
                guard !isPreview, scenePhase == .active, store.admin != nil else { return }
                if pictureWork == nil { pictureWork = PictureWork { store.admin } }
                await overviewRefreshGate.refreshWhileVisible(
                    load: { await load() },
                    interval: { overview?.activeDownloads.isEmpty == false ? .seconds(1) : .seconds(15) },
                    refresh: { await refreshOverview() }
                )
            }
            .task(id: starting.isEmpty) {
                while !starting.isEmpty {
                    do { try await Task.sleep(for: .seconds(1)) } catch { return }
                    if scenePhase == .active { await refreshOverview() }
                }
            }
            .task(id: ModelPendingLifetime(
                active: scenePhase == .active,
                client: store.admin.map(ObjectIdentifier.init),
                supported: store.statusSnapshot?.capabilities.supportsModelPending == true
            )) {
                guard !isPreview, scenePhase == .active else { return }
                let client = store.admin
                await pendingFeed.follow(
                    source: client.map(ObjectIdentifier.init),
                    capabilities: store.statusSnapshot?.capabilities
                ) { try await client?.modelPending() ?? [] }
            }
            .task(id: pictureStates) { await pendingFeed.note(pictureStates) }
    }

    private var pictureStates: ModelPendingFeed.PictureStates {
        ModelPendingFeed.PictureStates(
            search: store.statusSnapshot?.imageSearch,
            descriptions: pictureWork?.descriptions ?? store.statusSnapshot?.imageCaptions
        )
    }

    @ViewBuilder
    private var content: some View {
        if loading, overview == nil, loadError == nil {
            LoadingSkeleton(style: .cards, label: String(localized: "Loading models…")).page
        } else if let loadError, overview == nil {
            ScrollView {
                GatewayErrorView(
                    context: "load models",
                    error: loadError,
                    onRetry: { Task { await load() } }
                )
                .frame(minHeight: GatewayErrorView.minScrollHeight)
                .padding(.horizontal, Theme.Spacing.lg)
            }
        } else if let overview {
            ModelsContent(
                overview: overview,
                system: system,
                imageSearch: store.statusSnapshot?.imageSearch,
                imageDescriptions: store.statusSnapshot?.imageCaptions,
                pictureWork: pictureWork,
                pending: pendingFeed.roles,
                starting: starting,
                onAssign: { try await assign(role: $0, option: $1, describesExisting: $2) },
                onClear: { role in try await clear(role: role) },
                onSaveBehavior: { role, assignment, values, expectedValues in
                    try await saveBehavior(
                        role: role,
                        assignment: assignment,
                        values: values,
                        expectedValues: expectedValues
                    )
                },
                onInstall: { id in try await install(id: id) },
                onCancelDownload: { id in try await cancelDownload(id: id) },
                onUninstall: { id in try await uninstall(id: id) },
                onAddBackend: { backend in
                    try await addBackend(backend)
                },
                onLoadRecent: { role in await loadRecent(role: role) },
                onAllowOutsideServices: { try await allowOutsideServices($0) },
                onDecisionChanged: { change in await decisionChanged(change) },
                initialPickerRole: initialPickerRole
            )
        }
    }

    /// Assign one capability, then reload the overview so the new state shows.
    /// Returns the banner text or throws.
    private func assign(role: String, option: ModelManagement.PickerOption, describesExisting: Bool?) async throws -> String {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        switch option.apply {
        case .activate(let catalogId, let catalogRole, let capabilityRole):
            try await client.activateModel(
                catalogId: catalogId,
                role: catalogRole,
                capability: capabilityRole
            )
        case .assign(let value):
            if let describesExisting {
                try await client.assignDescriber(value, describeExisting: describesExisting)
            } else {
                try await client.assignCapability(role: role, assignment: value)
            }
        }
        modelStarting.chosen(role)
        await load()
        await store.refreshGatewayStats()
        await pendingFeed.refresh()
        return "\(option.label) assigned."
    }

    /// Clear the explicit model and reload the effective assignment.
    private func clear(role: String) async throws -> String {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.assignCapability(role: role, assignment: nil)
        modelStarting.cleared(role)
        await load()
        await store.refreshGatewayStats()
        await pendingFeed.refresh()
        return "Cleared."
    }

    /// The Decision model sheet saved a change.
    private func decisionChanged(_ change: DecisionModelChange) async {
        switch change {
        case .chosen: modelStarting.chosen(DecisionModelSetup.role)
        case .cleared: modelStarting.cleared(DecisionModelSetup.role)
        case .kept: break
        }
        await load()
    }

    private func saveBehavior(
        role: String,
        assignment: String,
        values: ModelBehaviorValues,
        expectedValues: ModelBehaviorValues
    ) async throws
        -> String {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        do {
            try await client.updateModelBehavior(
                role: role,
                assignment: assignment,
                values: values,
                expectedValues: expectedValues
            )
        } catch {
            if let gatewayError = error as? GatewayClient.Error,
               case .serverError(status: 409, _) = gatewayError {
                await load()
            }
            throw error
        }
        await load()
        return "Inference settings saved."
    }

    /// Start a gateway-side GGUF download for `id`, then reload so the row flips
    /// to its downloading state and the poll loop picks up progress.
    private func install(id: String) async throws -> String {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.installModel(id: id)
        await load()
        return "Downloading \(id)…"
    }

    /// Cancel the in-flight download for `id`, then reload.
    private func cancelDownload(id: String) async throws -> String {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        _ = try await client.cancelModelDownload(id: id)
        await load()
        return "Cancelled \(id)."
    }

    /// Uninstall a downloaded local model, then reload.
    private func uninstall(id: String) async throws -> String {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.uninstallModel(id: id)
        await load()
        return "Removed \(id)."
    }

    /// "Recently used" entries for a capability. Never throws: an unreachable
    /// gateway (or one without the route) yields [], hiding the section.
    private func loadRecent(role: String) async -> [RecentModelEntry] {
        guard let client = store.admin else { return [] }
        return await ModelManagement.loadRecent(client: client, capability: role)
    }

    /// Add (or replace) an HTTP backend from the model picker's add affordance,
    /// probe it so its model list populates, then reload the overview so the new
    /// backend appears in the picker grid. Mirrors `BackendsView.add`.
    private func addBackend(_ backend: NewHttpBackend) async throws {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.addHttpBackend(backend)
        _ = try? await client.probeBackend(key: backend.key)
        await load()
    }

    private func allowOutsideServices(_ allow: Bool) async throws {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.setOutsideAIServices(allowed: allow)
        await load()
        await store.refreshGatewayStats()
    }

    private func load() async {
        // Previews never reach the gateway — the seeded state is the snapshot.
        if isPreview || Task.isCancelled { return }
        guard let client = store.admin else {
            loading = false
            return
        }
        loading = true
        loadError = nil
        let ticket: Int
        let refreshed = await overviewRefreshGate.fetch { try await client.modelOverview() }
        guard !Task.isCancelled, store.admin === client else { return }
        switch refreshed {
        case .loaded(let fresh, let currentTicket):
            overview = fresh
            starting = modelStarting.roles(in: fresh)
            loadError = nil
            ticket = currentTicket
        case .failed(let error, let currentTicket):
            loadError = error
            ticket = currentTicket
        case .stale:
            return
        }
        // The fit badge is best-effort: a failed system-info fetch just omits
        // the warnings, it doesn't fail the screen.
        if system == nil {
            let freshSystem = try? await client.systemInfo()
            guard !Task.isCancelled, overviewRefreshGate.isCurrent(ticket), store.admin === client else { return }
            system = freshSystem
        }
        guard !Task.isCancelled, overviewRefreshGate.isCurrent(ticket) else { return }
        loading = false
        await refreshDescriptions()
    }

    /// Refresh one visible-screen snapshot using the currently paired gateway.
    private func refreshOverview() async {
        guard !Task.isCancelled, !loading, let client = store.admin else { return }
        defer { if let overview { starting = modelStarting.roles(in: overview) } }
        guard case .loaded(let fresh, _) = await overviewRefreshGate.fetch({
            try await client.modelOverview()
        }) else { return }
        guard !Task.isCancelled, store.admin === client else { return }
        overview = fresh
        guard store.imageUnderstandingEnabled else { return }
        // Pictures arrive by themselves, and older ones when they are asked for.
        await store.refreshGatewayStats()
        await refreshDescriptions()
    }

    /// While pictures are described, the list also needs what only the detail says.
    private func refreshDescriptions() async {
        if store.statusSnapshot?.imageCaptions?.state == .describing { await pictureWork?.refresh() }
    }
}

// MARK: - Capability icon mapping

/// Maps the gateway's Lucide icon slugs (`CAPABILITY_METADATA[...].icon`) to the
/// nearest SF Symbol. Generic capability presentation, not source-specific.
@available(iOS 17.0, *)
enum ModelCapabilityIcon {
    static func symbol(_ slug: String) -> String {
        switch slug {
        case "binary": "number.square"
        case "bot": "bubble.left.and.text.bubble.right"
        case "shield-check": "checkmark.shield"
        case "image": "photo"
        case "captions": "captions.bubble"
        case "mic": "mic"
        case "scan-text": "doc.text.viewfinder"
        case "scan-search": "magnifyingglass"
        default: "cpu"
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("ModelsView — capabilities using Agent") {
    NavigationStack {
        ModelsView(previewOverview: ModelsPreviewData.overview(), previewSystem: ModelsPreviewData.systemInfo())
            .environment(AppStore.preview())
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelsView — read-only role") {
    NavigationStack {
        ModelsView(previewOverview: ModelsPreviewData.overviewWithReadOnlyRole())
            .environment(AppStore.preview())
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelsView — loading") {
    NavigationStack {
        ModelsView(previewOverview: nil, previewLoading: true)
            .environment(AppStore.preview())
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("Models — repeated failures") {
    NavigationStack {
        ModelsView(previewOverview: ModelsPreviewData.overview(health: PreviewMocks.modelHealth))
            .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotModelHealth))
    }
    .preferredColorScheme(.dark)
}

#endif
#endif
