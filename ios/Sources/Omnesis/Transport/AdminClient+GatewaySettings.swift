// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The gateway's own settings: standing instructions, storage, updates, statistics, the search
/// index, sweeps, the configuration and how the gateway is reached. A route the gateway does not
/// have answers `GatewayClient.Error.notFound`, which the screens show as "needs a newer gateway".
extension AdminClient {
    /// One JSON request. `stepUp` runs the owner's passkey confirmation when the gateway asks for it.
    func settingsRequest<T: Decodable>(
        _ method: String,
        _ path: String,
        body: JSONValue? = nil,
        stepUp: GatewayStepUp.Confirm? = nil
    ) async throws
        -> T {
        let payload = try body.map { try encoder.encode($0) }
        let (data, _) = try await dispatch(method: method, path: path, body: payload, fresh: true, stepUp: stepUp)
        return try decodeOrThrow(T.self, from: data)
    }

    private func segment(_ value: String) throws -> String {
        guard !value.isEmpty, let encoded = value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else {
            throw GatewayClient.Error.invalidURL
        }
        return encoded
    }

    // MARK: Standing instructions

    public func standingInstructions() async throws -> StandingInstructions {
        try await settingsRequest("GET", "/admin/instructions")
    }

    /// `expectedUpdatedAt` is the version this edit started from; nil says "there was no file".
    /// A version changed elsewhere answers 409 and writes nothing.
    public func saveStandingInstructions(_ content: String, expectedUpdatedAt: Double?) async throws -> StandingInstructions {
        try await settingsRequest("PUT", "/admin/instructions", body: .object([
            "content": .string(content),
            "expectedUpdatedAt": expectedUpdatedAt.map { .double($0) } ?? .null,
        ]))
    }

    public func deleteStandingInstructions(expectedUpdatedAt: Double?) async throws -> StandingInstructions {
        try await settingsRequest("DELETE", "/admin/instructions", body: .object([
            "expectedUpdatedAt": expectedUpdatedAt.map { .double($0) } ?? .null,
        ]))
    }

    // MARK: Storage

    public func storage() async throws -> StorageSnapshot {
        try await settingsRequest("GET", "/admin/storage")
    }

    public func measureStorage() async throws -> StorageSnapshot {
        try await settingsRequest("POST", "/admin/storage/refresh", body: .object([:]))
    }

    /// Nil removes the limit; the disk protection stays.
    public func setStorageLimit(_ maxBytes: Int64?) async throws -> StorageSnapshot {
        try await settingsRequest("PATCH", "/admin/storage/policy", body: .object(["maxBytes": maxBytes.map { .int($0) } ?? .null]))
    }

    /// Nil keeps every date.
    public func setStorageRetention(sourceId: String, maxAgeDays: Int?) async throws -> StorageSnapshot {
        try await settingsRequest("PATCH", "/admin/storage/retention", body: .object([
            "sourceId": .string(sourceId),
            "maxAgeDays": maxAgeDays.map { .int(Int64($0)) } ?? .null,
        ]))
    }

    public func trimStorage(sourceId: String, before: Date) async throws {
        let _: JSONValue = try await settingsRequest("POST", "/admin/storage/trim/jobs", body: .object([
            "sourceId": .string(sourceId),
            "before": .string(StorageSnapshot.instant(before)),
        ]))
    }

    /// `keepNewest` applies to backups only.
    public func startStorageCleanup(target: StorageCleanupTarget, before: Date, keepNewest: Bool) async throws {
        var body: [String: JSONValue] = [
            "target": .string(target.rawValue),
            "before": .string(StorageSnapshot.instant(before)),
        ]
        if target == .backups { body["keepNewest"] = .bool(keepNewest) }
        let _: JSONValue = try await settingsRequest("POST", "/admin/storage/cleanup/jobs", body: .object(body))
    }

    public func cancelStorageCleanup(id: String) async throws -> StorageSnapshot.CleanupJob {
        struct Reply: Decodable { let job: StorageSnapshot.CleanupJob }
        let reply: Reply = try await settingsRequest(
            "POST", "/admin/storage/cleanup/jobs/\(segment(id))/cancel", body: .object([:])
        )
        return reply.job
    }

    // MARK: Updating the gateway's host

    public func hostUpdate() async throws -> HostUpdateSnapshot {
        try await settingsRequest("GET", "/admin/fleet/host-update")
    }

    /// Starts exactly the reviewed plan; a plan that no longer stands is refused with 409.
    public func startHostUpdate(planId: String) async throws -> HostUpdateSnapshot.Operation? {
        struct Reply: Decodable { let operation: HostUpdateSnapshot.Operation? }
        let reply: Reply = try await settingsRequest(
            "POST", "/admin/fleet/host-update", body: .object(["planId": .string(planId)])
        )
        return reply.operation
    }

    /// The version the gateway answering now runs.
    public func runningGatewayVersion() async throws -> String? {
        struct Health: Decodable { let version: String? }
        let health: Health = try await settingsRequest("GET", "/health")
        return health.version
    }

    // MARK: Installation statistics

    public func installationStatistics() async throws -> InstallationStatistics {
        try await settingsRequest("GET", "/admin/telemetry")
    }

    /// Choosing here is also the answer to the portal's notice, so it is recorded as answered.
    public func setInstallationStatistics(enabled: Bool) async throws -> InstallationStatistics {
        let _: JSONValue = try await settingsRequest("PATCH", "/admin/config", body: .object([
            "telemetry": .object(["enabled": .bool(enabled), "acknowledged": .bool(true)]),
        ]))
        return try await installationStatistics()
    }

    // MARK: Search index

    public func searchIndex() async throws -> SearchIndexStatus {
        try await settingsRequest("GET", "/index/stats")
    }

    public func rebuildSearchIndex(immediate: Bool) async throws {
        let _: JSONValue = try await settingsRequest(
            "POST", "/admin/index/rebuild", body: .object(["mode": .string(immediate ? "hard" : "graceful")])
        )
    }

    // MARK: Sweeps

    /// Every change answers the whole list again.
    public func sweeps() async throws -> SweepList {
        try await settingsRequest("GET", "/admin/brain/sweeps")
    }

    public func saveSweep(_ draft: SweepDraft) async throws -> SweepList {
        try await settingsRequest("PUT", "/admin/brain/sweeps/\(segment(draft.id))", body: draft.body)
    }

    public func forkSweep(id: String) async throws -> SweepList {
        try await settingsRequest("POST", "/admin/brain/sweeps/\(segment(id))/fork", body: .object([:]))
    }

    public func setSweep(id: String, enabled: Bool) async throws -> SweepList {
        try await settingsRequest(
            "POST", "/admin/brain/sweeps/\(segment(id))/enabled", body: .object(["enabled": .bool(enabled)])
        )
    }

    public func deleteSweepFile(id: String) async throws -> SweepList {
        try await settingsRequest("DELETE", "/admin/brain/sweeps/\(segment(id))")
    }

    // MARK: Configuration

    public func gatewayConfiguration() async throws -> GatewayConfiguration {
        try await settingsRequest("GET", "/admin/config")
    }

    public func configurationSchema() async throws -> ConfigNode {
        try await settingsRequest("GET", "/admin/config/schema")
    }

    /// A merge patch: null removes a setting, so its default applies again.
    public func patchConfiguration(_ patch: JSONValue) async throws -> GatewayConfiguration {
        try await settingsRequest("PATCH", "/admin/config", body: patch)
    }

    // MARK: Connectivity

    public func remoteAccess() async throws -> RemoteAccess {
        try await settingsRequest("GET", "/admin/remote-access")
    }

    public func setFirstWay(_ way: String) async throws -> RemoteAccess {
        try await settingsRequest("PATCH", "/admin/remote-access", body: .object(["first": .string(way)]))
    }

    public func setMcpReach(address: String, reach: String, stepUp: @escaping GatewayStepUp.Confirm) async throws -> RemoteAccess {
        try await settingsRequest(
            "PATCH",
            "/admin/remote-access",
            body: .object(["mcp": .object([address: .string(reach)])]),
            stepUp: stepUp
        )
    }

    public func setNewDevicePolicy(_ policy: String, stepUp: @escaping GatewayStepUp.Confirm) async throws {
        let _: JSONValue = try await settingsRequest(
            "PUT", "/admin/remote-access/new-devices", body: .object(["policy": .string(policy)]), stepUp: stepUp
        )
    }

    public func checkAddress(_ url: String) async throws -> AddressCheck {
        try await settingsRequest("POST", "/admin/remote-access/check-address", body: .object(["url": .string(url)]))
    }

    /// Nil stops using an address of the owner's own.
    public func setOwnAddress(_ url: String?) async throws {
        let _: JSONValue = try await settingsRequest("PATCH", "/admin/config", body: .object([
            "gateway": .object(["publicBaseUrl": .optional(url)]),
        ]))
    }

    public func hostTailscale() async throws -> HostTailscale {
        try await settingsRequest("GET", "/admin/remote-access/host-tailscale")
    }

    public func publishHostTailscale(public open: Bool, stepUp: @escaping GatewayStepUp.Confirm) async throws -> HostTailscaleResult {
        try await settingsRequest(
            "POST", "/admin/remote-access/host-tailscale/publish", body: .object(["public": .bool(open)]), stepUp: stepUp
        )
    }

    public func unpublishHostTailscale() async throws -> HostTailscaleResult {
        try await settingsRequest("POST", "/admin/remote-access/host-tailscale/unpublish", body: .object([:]))
    }

    public func tailscaleDevice() async throws -> TailscaleDevice {
        try await settingsRequest("GET", "/admin/tailscale")
    }

    public func changeTailscaleDevice(
        _ change: TailscaleDeviceChange,
        stepUp: @escaping GatewayStepUp.Confirm
    ) async throws
        -> TailscaleDevice {
        try await settingsRequest(change.method, "/admin/tailscale/\(change.route)", body: change.body, stepUp: stepUp)
    }

    // MARK: Model providers

    public func refreshAnthropicModels() async throws {
        let _: JSONValue = try await settingsRequest("POST", "/admin/inference/anthropic/refresh", body: .object([:]))
    }

    public func refreshClaudeCodeModels() async throws {
        let _: JSONValue = try await settingsRequest("POST", "/admin/inference/claude-code/refresh", body: .object([:]))
    }

    public func codexRuntimeUpdate() async throws -> CodexRuntimeUpdate {
        try await settingsRequest("GET", "/admin/inference/codex/runtime/update")
    }

    public func startCodexRuntimeUpdate() async throws -> CodexRuntimeUpdate {
        try await settingsRequest("POST", "/admin/inference/codex/runtime/update", body: .object([:]))
    }

    public func cancelCodexRuntimeUpdate() async throws -> CodexRuntimeUpdate {
        try await settingsRequest("DELETE", "/admin/inference/codex/runtime/update")
    }

    /// `verifyAgain` has the gateway check the enclave now; otherwise its last verification is read.
    public func backendAttestation(key: String, verifyAgain: Bool) async throws -> BackendAttestation {
        try await settingsRequest(
            verifyAgain ? "POST" : "GET",
            "/admin/inference/backends/\(segment(key))/attestation",
            body: verifyAgain ? .object([:]) : nil
        )
    }
}

extension JSONValue {
    static func optional(_ value: String?) -> JSONValue {
        value.map { .string($0) } ?? .null
    }

    var objectValue: [String: JSONValue]? {
        if case .object(let value) = self { value } else { nil }
    }
}
