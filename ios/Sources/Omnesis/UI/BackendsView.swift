// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the Backends pages can do. The defaults answer without a gateway, for previews.
struct BackendsActions {
    /// Re-probe one backend; returns its fresh probe result or throws.
    var probe: (String) async throws -> ProbeResult = { _ in ProbeResult(ok: true, status: "ok") }
    var add: (NewHttpBackend) async throws -> Void = { _ in }
    var remove: (String) async throws -> Void = { _ in }
    var codexRefresh: () async throws -> CodexBackendStatus = {
        CodexBackendStatus(configured: false, status: "unreachable", loggedIn: false, models: [])
    }

    var codexStartLogin: () async throws -> CodexLoginFlow = { CodexLoginFlow(id: "preview", status: "pending") }
    var codexGetLogin: () async throws -> CodexLoginFlow? = { nil }
    var codexCancelLogin: () async throws -> CodexCancelLoginResult = {
        CodexCancelLoginResult(ok: true, canceled: false, flow: nil)
    }

    var codexRemove: () async throws -> CodexRemoveResult = {
        CodexRemoveResult(
            ok: true,
            status: CodexBackendStatus(configured: false, status: "unreachable", loggedIn: false, models: []),
            clearedAssignments: []
        )
    }

    /// Behaviorally verify one (model, role) on a backend; returns the verdict
    /// or throws. `force` bypasses the gateway's verdict cache.
    var verify: (ModelManagement.VerifyTarget, _ force: Bool) async throws -> CapabilityVerdict = { target, _ in
        CapabilityVerdict(role: target.role, model: target.model, supported: true, detail: "")
    }

    /// Write a provider's credentials (fileKey + field map).
    var setCredentials: (String, [String: String]) async throws -> Void = { _, _ in }
    var clearCredentials: (String) async throws -> Void = { _ in }
    /// Read the models and backends again after a provider's list changed.
    var reload: () async -> Void = {}
}

/// Settings → Models → Backends, with what the portal's Backends page does
/// (`packages/gateway/portal/js/views/models.js` + `model-config.js`): the
/// coding agents on the gateway's computer, the model servers — each serving an
/// OpenAI-compatible API, a decision API, or both with one key — and the
/// providers' keys. Each row opens a page where that one thing is tested,
/// changed or removed.
///
/// Protocol — exactly the portal's:
/// - backends: `GET /admin/models` (`inference.backends`), `PATCH /admin/config`
///   (add = set key, remove = explicit null), `POST /admin/inference/backends/:key/probe`.
/// - credentials: `GET /admin/model-credentials`, `POST`/`DELETE
///   /admin/model-credentials/:fileKey`.
///
/// API keys (the add-backend key and the provider credential values alike) are
/// write-only: sent on submit, never read back, rendered, or logged. The
/// gateway only ever surfaces a `hasApiKey` / `configured` bool.
@available(iOS 17.0, *)
struct BackendsView: View {
    @Environment(AppStore.self) private var store

    @State private var overview: ModelsOverview?
    @State private var credentials: [ModelCredentialEntry] = []
    @State private var loading = true
    @State private var loadError: Error?

    private let isPreview: Bool

    init() {
        self.isPreview = false
    }

    #if DEBUG
    /// Preview/snapshot seam: seed the overview + credentials directly so
    /// snapshots render without a gateway.
    init(
        previewOverview: ModelsOverview?,
        previewCredentials: [ModelCredentialEntry] = [],
        previewLoading: Bool = false
    ) {
        self._overview = State(initialValue: previewOverview)
        self._credentials = State(initialValue: previewCredentials)
        self._loading = State(initialValue: previewLoading)
        self.isPreview = true
    }
    #endif

    var body: some View {
        content
            .navigationTitle(String(localized: "Backends"))
            .navigationBarTitleDisplayMode(.inline)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .refreshable { await load() }
            .task { await load() }
    }

    @ViewBuilder
    private var content: some View {
        if loading, overview == nil, loadError == nil {
            LoadingSkeleton(style: .cards, label: String(localized: "Loading backends…")).page
        } else if let loadError, overview == nil {
            ScrollView {
                GatewayErrorView(
                    context: "load backends",
                    error: loadError,
                    onRetry: { Task { await load() } }
                )
                .frame(minHeight: GatewayErrorView.minScrollHeight)
                .padding(.horizontal, Theme.Spacing.lg)
            }
        } else if let overview {
            BackendsContent(
                backends: ModelManagement.httpBackends(overview),
                codex: overview.inference.codex,
                claudeCode: overview.inference.claudeCode,
                credentials: credentials,
                presets: overview.presets,
                actions: BackendsActions(
                    probe: probe,
                    add: add,
                    remove: remove,
                    codexRefresh: refreshCodex,
                    codexStartLogin: startCodexLogin,
                    codexGetLogin: getCodexLogin,
                    codexCancelLogin: cancelCodexLogin,
                    codexRemove: removeCodex,
                    verify: verify,
                    setCredentials: setCredentials,
                    clearCredentials: clearCredentials,
                    reload: load
                )
            )
        }
    }

    private func probe(_ key: String) async throws -> ProbeResult {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        let result = try await client.probeBackend(key: key)
        await load()
        return result
    }

    private func add(_ backend: NewHttpBackend) async throws {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.addHttpBackend(backend)
        // Probe immediately so the new backend's reachability + model list show.
        _ = try? await client.probeBackend(key: backend.key)
        await load()
    }

    private func remove(_ key: String) async throws {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.removeHttpBackend(key: key)
        await load()
    }

    private func refreshCodex() async throws -> CodexBackendStatus {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        let status = try await client.refreshCodexBackend()
        await load()
        return status
    }

    private func startCodexLogin() async throws -> CodexLoginFlow {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        return try await client.startCodexLogin()
    }

    private func getCodexLogin() async throws -> CodexLoginFlow? {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        return try await client.getCodexLogin()
    }

    private func cancelCodexLogin() async throws -> CodexCancelLoginResult {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        return try await client.cancelCodexLogin()
    }

    private func removeCodex() async throws -> CodexRemoveResult {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        let result = try await client.removeCodexBackend()
        await load()
        return result
    }

    private func verify(_ target: ModelManagement.VerifyTarget, force: Bool) async throws -> CapabilityVerdict {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        // Behavioral verify never mutates config, so no reload — the verdict
        // shows under the row that asked.
        return try await client.verifyModel(
            key: target.backendKey,
            model: target.model,
            role: target.role,
            force: force
        )
    }

    private func setCredentials(_ fileKey: String, fields: [String: String]) async throws {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.setModelCredentials(fileKey: fileKey, fields: fields)
        await load()
    }

    private func clearCredentials(_ fileKey: String) async throws {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.clearModelCredentials(fileKey: fileKey)
        await load()
    }

    private func load() async {
        if isPreview { return }
        guard let client = store.admin else {
            loading = false
            return
        }
        loading = true
        loadError = nil
        do {
            // Load both in parallel — the credentials list is small (one row
            // per provider) and independent of the models overview.
            async let overviewTask = client.modelOverview()
            async let credsTask = client.listModelCredentials()
            overview = try await overviewTask
            credentials = try await credsTask
            loadError = nil
        } catch {
            loadError = error
        }
        loading = false
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("BackendsView — list") {
    NavigationStack {
        BackendsView(
            previewOverview: BackendsPreviewData.populatedOverview(),
            previewCredentials: BackendsPreviewData.credentials()
        )
        .environment(AppStore.preview())
    }
    .preferredColorScheme(.dark)
}
#endif
#endif
