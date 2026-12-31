// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// What the owner does with a watch that exists: hold it, let it go on, accept
// what changed under it, remove it, and say where its firings go.

extension WatchesClient {
    private func watchPath(_ watchId: String, _ tail: String = "") -> String {
        "/admin/watch/watches/\(percentEncode(watchId))\(tail)"
    }

    private struct WatchEnvelope: Decodable { let watch: WatchPage }

    /// `POST …/:id/pause` or `…/resume`. Offered only where the gateway
    /// advertises `watchOwnerPause`; 409 for a watch Omnesis itself stopped.
    public func setWatchPaused(_ paused: Bool, watchId: String) async throws -> WatchPage {
        let (data, _) = try await dispatch(
            method: "POST",
            path: watchPath(watchId, paused ? "/pause" : "/resume"),
            body: Data("{}".utf8)
        )
        return try decodeOrThrow(WatchEnvelope.self, from: data).watch
    }

    /// `DELETE …/:id` — remove the watch and everything the runtime holds for it.
    public func removeWatch(watchId: String) async throws {
        _ = try await dispatch(method: "DELETE", path: watchPath(watchId))
    }

    /// `POST …/:id/restamp` — accept what changed under one stopped watch and
    /// resume it. 400 carries the diagnostics when it no longer validates.
    public func restampWatch(watchId: String) async throws {
        _ = try await dispatch(method: "POST", path: watchPath(watchId, "/restamp"), body: Data("{}".utf8))
    }

    /// `POST /admin/watch/restamp` — the same for every stopped watch at once.
    public func restampAllWatches() async throws -> WatchRestampReport {
        let (data, _) = try await dispatch(method: "POST", path: "/admin/watch/restamp", body: Data("{}".utf8))
        return try decodeOrThrow(WatchRestampReport.self, from: data)
    }

    /// `POST …/:id/route-test` — send a test firing down the route the app set.
    public func testWatchRoute(watchId: String) async throws -> WatchRouteTest {
        struct Wrap: Decodable { let test: WatchRouteTest }
        let (data, _) = try await dispatch(method: "POST", path: watchPath(watchId, "/route-test"), body: Data("{}".utf8))
        return try decodeOrThrow(Wrap.self, from: data).test
    }

    /// `PUT …/:id/delivery` — whether a firing of a watch no app keeps notifies the owner.
    public func setWatchNotifies(_ notifies: Bool, watchId: String) async throws {
        let body = notifies ? #"{"kind":"omnesis-notify"}"# : #"{"kind":null}"#
        _ = try await dispatch(method: "PUT", path: watchPath(watchId, "/delivery"), body: Data(body.utf8))
    }

    /// `GET …/:id/hook` — the watch's hook. 404 for a watch no connected app keeps.
    public func watchHookState(watchId: String) async throws -> WatchHookState {
        let (data, _) = try await dispatch(method: "GET", path: watchPath(watchId, "/hook"))
        return try decodeOrThrow(WatchHookState.self, from: data)
    }

    /// `PUT …/:id/hook` — send the watch's firings to `destination`. The
    /// gateway asks for the owner's passkey first; offered only where it takes
    /// owner actions from the app (`ownerActions`).
    public func saveWatchHook(
        _ destination: WatchHookDestination,
        watchId: String,
        stepUp: @escaping GatewayStepUp.Confirm
    ) async throws
        -> WatchHookSaved {
        struct Body: Encodable {
            let format: String
            let url: String
            var token: String?
            var askGrantId: String?
        }
        let body = switch destination {
        case .signed(let url): Body(format: "signed", url: url)
        case .claudeTask(let url, let token, let askGrantId):
            Body(format: "claude_task", url: url, token: token, askGrantId: askGrantId)
        }
        let (data, _) = try await dispatch(
            method: "PUT",
            path: watchPath(watchId, "/hook"),
            body: JSONEncoder().encode(body),
            headers: PrivacyClient.appStepUpHeaders,
            stepUp: stepUp
        )
        return try decodeOrThrow(WatchHookSaved.self, from: data)
    }

    /// `POST …/:id/hook/rotate` — a new signing secret, answered once. The old
    /// one keeps signing beside it for a day.
    public func rotateWatchHookSecret(watchId: String, stepUp: @escaping GatewayStepUp.Confirm) async throws -> WatchHookSaved {
        let (data, _) = try await dispatch(
            method: "POST",
            path: watchPath(watchId, "/hook/rotate"),
            headers: PrivacyClient.appStepUpHeaders,
            stepUp: stepUp
        )
        return try decodeOrThrow(WatchHookSaved.self, from: data)
    }

    /// `POST …/:id/hook/test` — one test through the hook itself, sent now.
    public func testWatchHook(watchId: String) async throws -> WatchHookTest {
        struct Wrap: Decodable { let result: WatchHookTest }
        let (data, _) = try await dispatch(method: "POST", path: watchPath(watchId, "/hook/test"))
        return try decodeOrThrow(Wrap.self, from: data).result
    }

    /// `GET /admin/watch/compiles/:runId` — how an installed watch was compiled.
    public func watchCompileRecord(runId: String) async throws -> WatchCompileRecord {
        let (data, _) = try await dispatch(method: "GET", path: "/admin/watch/compiles/\(percentEncode(runId))")
        return try decodeOrThrow(WatchCompileRecord.self, from: data)
    }

    /// One attempt's stored transcript, as the steps the compile page shows.
    public func watchCompileTranscript(runId: String, fileName: String) async throws -> [WatchCompileEntry] {
        struct Wrap: Decodable { let transcript: StoredCompileTranscript }
        let path = "/admin/watch/compiles/\(percentEncode(runId))/transcripts/\(percentEncode(fileName))"
        let (data, _) = try await dispatch(method: "GET", path: path)
        return try decodeOrThrow(Wrap.self, from: data).transcript.entries
    }

    // MARK: - The record that authorised a watch

    /// `GET /admin/privacy/subscriptions/:id/firings/:firingId` — one firing in
    /// full. 404 when the record or the firing is gone.
    public func subscriptionFiring(subscriptionId: String, firingId: String) async throws -> SubscriptionFiringDetail {
        struct Wrap: Decodable { let firing: SubscriptionFiringDetail }
        let path = "/admin/privacy/subscriptions/\(percentEncode(subscriptionId))/firings/\(percentEncode(firingId))"
        let (data, _) = try await dispatch(method: "GET", path: path)
        return try decodeOrThrow(Wrap.self, from: data).firing
    }
}
