// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private final class SourceHealthFixtureProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var pending: [SourceHealthFixtureProtocol] = []

    static func take() -> SourceHealthFixtureProtocol? {
        lock.withLock { pending.isEmpty ? nil : pending.removeFirst() }
    }

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard request.url?.host == "localhost", request.url?.path == "/admin/sync/status",
              request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-token" else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        Self.lock.withLock { Self.pending.append(self) }
    }

    override func stopLoading() {
        Self.lock.withLock { Self.pending.removeAll { $0 === self } }
    }

    func reply(state: String, status: Int = 200) {
        reply(data: Data(#"{"items":[{"sourceId":"invented:example","state":"\#(state)"}]}"#.utf8), status: status)
    }

    func reply(data: Data, status: Int = 200) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
final class DesktopSourceHealthMonitorTests: XCTestCase {
    private func api() throws -> DesktopAPI {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SourceHealthFixtureProtocol.self]
        let session = URLSession(configuration: configuration)
        addTeardownBlock { session.invalidateAndCancel() }
        let connection = try JSONDecoder().decode(
            DesktopConnection.self, from: Data(#"{"url":"http://localhost","token":"fixture-token"}"#.utf8)
        )
        return try DesktopAPI(connection: connection, sessionOverride: session)
    }

    private func request() async throws -> SourceHealthFixtureProtocol {
        let deadline = ContinuousClock.now + .seconds(2)
        while ContinuousClock.now < deadline {
            if let request = SourceHealthFixtureProtocol.take() { return request }
            try await Task.sleep(for: .milliseconds(10))
        }
        throw URLError(.timedOut)
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(2)
        while !condition(), ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(condition())
    }

    func testGatewaySyncStatusPageKeepsNoticesOnTheReportingDevice() async throws {
        // The Mac test lane carries the shared Swift client and its fixtures in ios/.
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../ios/Tests/OmnesisTests/wire-fixtures/sync-status-page.json")
            .standardizedFileURL
        let data = try Data(contentsOf: file)
        let api = try api()
        let load = Task { try await api.sourceHealth() }
        defer { load.cancel() }
        let read = try await request()
        XCTAssertEqual(read.request.httpMethod, "GET")
        read.reply(data: data)
        let rows = try await load.value
        // The desktop client reads only the items in the page.
        XCTAssertEqual(rows.count, 1)
        let status = try XCTUnwrap(rows.first)
        XCTAssertEqual(status.sourceId, "fixture:demo")
        XCTAssertEqual(status.state, "error")
        XCTAssertNil(status.notices)
        XCTAssertEqual(status.members?.count, 2)

        let failed = try XCTUnwrap(status.members?.first { $0.deviceId == "11111111-1111-4111-8111-111111111111" })
        XCTAssertEqual(failed.state, "error")
        XCTAssertEqual(failed.errorMessage, "store locked")
        XCTAssertEqual(failed.displayNotices.map(\.kind), ["error"])
        let failure = try XCTUnwrap(failed.notices?.first)
        XCTAssertEqual(failure.severity, "error")
        XCTAssertEqual(failure.title, "The last sync failed")
        XCTAssertEqual(failure.detail, "store locked")
        XCTAssertEqual(failure.steps, ["It is retried on the next sync."])

        let idle = try XCTUnwrap(status.members?.first { $0.deviceId == "22222222-2222-4222-8222-222222222222" })
        XCTAssertEqual(idle.state, "idle")
        XCTAssertEqual(idle.unitName, "notes")
        XCTAssertEqual(idle.displayNotices.map(\.kind), ["coverage-unknown"])
        let coverage = try XCTUnwrap(idle.notices?.first)
        XCTAssertEqual(coverage.severity, "info")
        XCTAssertEqual(coverage.title, "Older history may be incomplete")
        XCTAssertEqual(coverage.detail, "The app deletes old notes on its own. Nothing needs doing.")
    }

    func testInitialHealthFailureWaitsForRetryAndThenReportsUntilRecovery() async throws {
        let monitor = DesktopSourceHealthMonitor()
        let api = try api()
        let observation = Task { await monitor.observe(api: api, refreshInterval: .milliseconds(20)) }
        defer { observation.cancel() }
        try await request().reply(state: "error", status: 503)
        let retry = try await request()
        XCTAssertFalse(monitor.loaded)
        XCTAssertNil(monitor.failure)
        retry.reply(state: "error", status: 503)
        let recovery = try await request()
        XCTAssertNotNil(monitor.failure)
        recovery.reply(state: "needs-auth")
        try await waitUntil { monitor.loaded }
        XCTAssertNil(monitor.failure)
        XCTAssertEqual(monitor.statuses["invented:example"]?.needsAttention, true)
        observation.cancel()
        await observation.value
    }

    func testFailedRefreshNeverPresentsRetainedSuccessAsCurrent() async throws {
        let monitor = DesktopSourceHealthMonitor()
        let api = try api()
        let observation = Task { await monitor.observe(api: api, refreshInterval: .milliseconds(20)) }
        defer { observation.cancel() }
        try await request().reply(state: "synced")
        try await waitUntil { monitor.loaded }
        XCTAssertNil(monitor.failure)
        try await request().reply(state: "error", status: 503)
        try await waitUntil { monitor.failure != nil }
        XCTAssertEqual(monitor.statuses["invented:example"]?.state, "synced")
        XCTAssertNotNil(monitor.failure, "Retained status must be hidden by the current-status guard after a failed refresh")
        observation.cancel()
        await observation.value
    }

    func testAReadAfterAnActionShowsItsOutcomeAndAnEarlierReadCannotUndoIt() async throws {
        let monitor = DesktopSourceHealthMonitor()
        let api = try api()
        let observation = Task { await monitor.observe(api: api, refreshInterval: .seconds(60)) }
        defer { observation.cancel() }
        let earlier = try await request()
        let refresh = Task { await monitor.refresh(api: api) }
        try await request().reply(state: "paused")
        await refresh.value
        XCTAssertEqual(monitor.statuses["invented:example"]?.state, "paused")
        earlier.reply(state: "synced")
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(monitor.statuses["invented:example"]?.state, "paused")

        let failing = Task { await monitor.refresh(api: api) }
        try await request().reply(state: "error", status: 503)
        await failing.value
        XCTAssertEqual(monitor.statuses["invented:example"]?.state, "paused")
        XCTAssertNil(monitor.failure, "The observation decides whether the library is out of reach")
        observation.cancel()
        await observation.value
    }

    func testReplacedConnectionCannotPublishItsLateHealthReport() async throws {
        let monitor = DesktopSourceHealthMonitor()
        let oldAPI = try api()
        let oldObservation = Task { await monitor.observe(api: oldAPI, refreshInterval: .seconds(60)) }
        defer { oldObservation.cancel() }
        let oldRequest = try await request()
        let newAPI = try api()
        let newObservation = Task { await monitor.observe(api: newAPI, refreshInterval: .seconds(60)) }
        defer { newObservation.cancel() }
        try await request().reply(state: "needs-auth")
        try await waitUntil { monitor.loaded }
        oldRequest.reply(state: "synced")
        await oldObservation.value
        XCTAssertEqual(monitor.statuses["invented:example"]?.state, "needs-auth")
        XCTAssertNil(monitor.failure)
        newObservation.cancel()
        await newObservation.value
    }
}
