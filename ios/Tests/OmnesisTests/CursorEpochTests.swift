// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class CursorEpochTests: XCTestCase {
    private actor LifecycleLog {
        private(set) var last: CollectorCore.Lifecycle?

        func record(_ event: CollectorCore.Lifecycle) {
            last = event
        }
    }

    private func response(_ json: String, to request: URLRequest) throws -> (Data, URLResponse) {
        let http = try XCTUnwrap(HTTPURLResponse(
            url: XCTUnwrap(request.url), statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil
        ))
        return (Data(json.utf8), http)
    }

    private func epoch(_ request: URLRequest) throws -> Int? {
        let data = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        return object["writeEpoch"] as? Int
    }

    func testRejectedSecondPageStopsPassAndNextPassUsesNewEpochEvenWithNilCursor() async throws {
        let session = CollectorCoreTests.MockSession()
        let gateway = try GatewayClient(
            baseURL: XCTUnwrap(URL(string: "https://localhost:18643")), token: "fixture", session: session
        )
        let source = CollectorCoreTests.MockSource(pages: [
            SyncResult(records: [], tableName: nil, cursor: ["page": .int(8)], hasMore: true),
            SyncResult(records: [], tableName: nil, cursor: ["page": .int(9)], hasMore: true),
            SyncResult(records: [], tableName: nil, cursor: ["page": .int(1)], hasMore: false),
        ])
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let buffer = OfflineBuffer(directory: directory)
        let store = CursorStore(gateway: gateway)
        let lifecycle = LifecycleLog()
        let core = CollectorCore(
            gateway: gateway,
            buffer: buffer,
            cursorStore: store,
            uploader: Uploader(gateway: gateway, buffer: buffer),
            sources: [source],
            onLifecycle: { await lifecycle.record($0) }
        )
        var writes = 0
        session.responder = { request in
            if request.httpMethod == "GET" {
                return try self.response(#"{"cursor":{"page":7},"wipeEpoch":0}"#, to: request)
            }
            XCTAssertEqual(try self.epoch(request), 0)
            writes += 1
            return try self.response(writes == 1 ? #"{"ok":true}"# : #"{"ok":false,"rejected":true}"#, to: request)
        }
        _ = await core.sync(sourceId: source.id)
        XCTAssertEqual(source.callCount, 2)
        let last = await core.lastSync(sourceId: source.id)
        XCTAssertNil(last)
        let terminal = await lifecycle.last
        XCTAssertEqual(terminal, .idle(sourceId: source.id, displayName: source.displayName))
        session.responder = { _ in throw URLError(.notConnectedToInternet) }
        _ = await core.sync(sourceId: source.id)
        XCTAssertEqual(source.callCount, 2, "offline must not resume rejected progress")
        session.responder = { request in
            if request.httpMethod == "GET" {
                return try self.response(#"{"cursor":null,"wipeEpoch":1}"#, to: request)
            }
            if request.url?.lastPathComponent != "frontier" { XCTAssertEqual(try self.epoch(request), 1) }
            return try self.response(#"{"ok":true}"#, to: request)
        }
        _ = await core.sync(sourceId: source.id)
        XCTAssertEqual(source.cursorsReceived, [["page": .int(7)], ["page": .int(8)], nil])
        let saved = try await store.load(for: source.id)
        XCTAssertEqual(saved, ["page": .int(1)])
    }

    func testOfflineCacheRetainsEpochAndOlderGatewayCanOmitIt() async throws {
        let session = CollectorCoreTests.MockSession()
        let gateway = try GatewayClient(
            baseURL: XCTUnwrap(URL(string: "https://localhost:18643")), token: "fixture", session: session
        )
        let store = CursorStore(gateway: gateway)
        let source = "fixture:local"
        session.responder = { request in
            try self.response(#"{"cursor":null,"wipeEpoch":42}"#, to: request)
        }
        _ = try await store.load(for: source, refresh: true)
        session.responder = { _ in throw URLError(.timedOut) }
        let offline = try await store.loadPosition(for: source, refresh: true)
        XCTAssertNil(offline.cursor)
        XCTAssertEqual(offline.epoch, 42)
        session.responder = { request in
            if request.httpMethod == "GET" {
                return try self.response(#"{"cursor":{"page":9}}"#, to: request)
            }
            XCTAssertNil(try self.epoch(request))
            return try self.response("{}", to: request)
        }
        let legacy = try await store.loadPosition(for: source, refresh: true)
        XCTAssertNil(legacy.epoch)
        try await store.save(sourceId: source, cursor: ["page": .int(10)], writeEpoch: legacy.epoch)
    }
}
