// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Persists a per-source sync cursor on the gateway via
/// `GET/POST /sync-state/<sourceId>`.
///
/// The gateway is authoritative and refreshed at each sync cycle. The
/// in-memory cache permits continued capture while offline. On `save`, we POST first, then update the
/// cache — this prevents us from reporting a cursor as "persisted"
/// when only the in-memory copy advanced.
///
/// Sources that advance their cursor many times per second (e.g.
/// heart-rate polling on Apple Watch) should call `save` once per
/// sync page, not once per sample.
public actor CursorStore {
    private let gateway: GatewayClient
    /// A successful reset can supply a new epoch and a nil cursor together.
    /// Keep them together even if the next refresh happens offline.
    struct Position: Sendable {
        let cursor: SyncCursor?
        let epoch: Int?
    }

    private var cache: [String: Position] = [:]
    private let log = AppLog.make(category: "collector.cursor")

    public init(gateway: GatewayClient) {
        self.gateway = gateway
    }

    /// Load the cursor for a source. On first call, fetches from the
    /// gateway; `refresh: true` refetches so member resyncs are observed.
    /// Only offline transport failures may reuse a previously loaded cursor.
    /// Without refresh, calls use cache until `save` or `invalidate`.
    public func load(for sourceId: String, refresh: Bool = false) async throws -> SyncCursor? {
        try await loadPosition(for: sourceId, refresh: refresh).cursor
    }

    func loadPosition(for sourceId: String, refresh: Bool) async throws -> Position {
        if !refresh, let cached = cache[sourceId] { return cached }
        do {
            let response = try await gateway.getSyncState(sourceId: sourceId)
            let position = Position(cursor: response?.cursor, epoch: response?.wipeEpoch)
            cache[sourceId] = position
            return position
        } catch {
            // A known cursor permits durable offline capture. Authentication,
            // server contract errors and malformed responses never fall back;
            // a successful nil response is an authoritative stream reset.
            if let cached = cache[sourceId], Self.isOffline(error) {
                return cached
            }
            log.warning("Cursor load failed for \(sourceId, privacy: .private): \(String(describing: error), privacy: .private)")
            throw error
        }
    }

    /// The same network failures permit offline capture and interrupt a
    /// pass without blaming the source. TLS and HTTP errors stay visible.
    static func isOffline(_ error: Error) -> Bool {
        let transport = error as NSError
        guard transport.domain == NSURLErrorDomain else { return false }
        switch URLError.Code(rawValue: transport.code) {
        case .notConnectedToInternet, .networkConnectionLost, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .timedOut:
            return true
        default:
            return false
        }
    }

    /// Advance the cache only after the gateway accepts this page.
    /// A rejected epoch also invalidates the previous offline position.
    public func save(
        sourceId: String,
        cursor: SyncCursor,
        label: String? = nil,
        icon: String? = nil,
        writeEpoch: Int? = nil
    ) async throws {
        let body = SyncStateRequest(
            writeEpoch: writeEpoch, cursor: cursor, label: label, icon: icon, urlPatterns: nil, family: nil
        )
        do {
            try await gateway.saveSyncState(sourceId: sourceId, body: body)
        } catch is GatewayClient.CursorRejected {
            // Do not resume a superseded pass from the offline cache.
            if cache[sourceId]?.epoch == writeEpoch { invalidate(sourceId: sourceId) }
            throw GatewayClient.CursorRejected()
        }
        cache[sourceId] = Position(cursor: cursor, epoch: writeEpoch)
    }

    /// Drop the cached cursor — next `load` refetches from the gateway.
    public func invalidate(sourceId: String) {
        cache.removeValue(forKey: sourceId)
    }
}
