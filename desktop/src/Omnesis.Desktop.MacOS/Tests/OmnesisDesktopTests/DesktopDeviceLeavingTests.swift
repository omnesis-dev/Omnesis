// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Answers each request at once from a table, and remembers what was asked.
private final class LeavingFixtureProtocol: URLProtocol, @unchecked Sendable {
    typealias Answer = (status: Int, body: String)
    private static let lock = NSLock()
    private static var answers: [String: Answer] = [:]
    private static var asked: [String] = []

    static func use(_ table: [String: Answer]) {
        lock.withLock { answers = table
            asked = []
        }
    }

    static var requests: [String] { lock.withLock { asked } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let url = request.url!
        let key = "\(request.httpMethod ?? "GET") \(url.path)" + (url.query.map { "?" + $0 } ?? "")
        let answer = Self.lock.withLock { () -> Answer in
            Self.asked.append(key)
            return Self.answers[key] ?? (404, #"{"error":"not found","code":"NOT_FOUND"}"#)
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: url, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"]
        )!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
final class DesktopDeviceLeavingTests: XCTestCase {
    private static let size = CGSize(width: 1080, height: 740)
    private static let fingerprint = String(repeating: "a", count: 64)
    private static let sources = #"{"fingerprint":"\#(fingerprint)","sources":[{"id":"example:notes","type":"example-notes","multiDeviceMode":"single","otherDeviceCount":0,"deleteScope":"source"},{"id":"example:mail","type":"example-mail","multiDeviceMode":"replicated","otherDeviceCount":1,"deleteScope":"none"}]}"#
    private static let shared = #"{"fingerprint":"\#(fingerprint)","sources":[{"id":"example:mail","type":"example-mail","multiDeviceMode":"replicated","otherDeviceCount":0,"deleteScope":"none"}]}"#

    private func impact(_ json: String) throws -> DeviceForgetImpact {
        try JSONDecoder().decode(DeviceForgetImpact.self, from: Data(json.utf8))
    }

    private func store() throws -> DesktopStore {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [LeavingFixtureProtocol.self]
        let session = URLSession(configuration: configuration)
        addTeardownBlock { session.invalidateAndCancel() }
        let store = DesktopStore.preview()
        store.state = try JSONDecoder().decode(DesktopState.self, from: Data(#"""
        {"phase":"ready","mode":"joined","encrypted":true,"collecting":true,"homeName":"Studio iMac","installationId":"desktop-0000000000000001",
         "connection":{"url":"http://localhost","token":"fixture-token","deviceId":"viewer","collectorDeviceId":"collector"}}
        """#.utf8))
        store.api = try DesktopAPI(connection: XCTUnwrap(store.state.connection), sessionOverride: session)
        return store
    }

    private func device(_ id: String = "old-mac") -> DesktopDeviceRow {
        DesktopDeviceRow(
            id: id, name: "Old iMac", kind: "collector", online: false, revokedAt: 1, needsPairing: false, pairedAt: nil, lastSeenAt: nil
        )
    }

    func testADeviceTheLibraryAlreadyForgotIsSettled() async throws {
        let store = try store()
        let context = try XCTUnwrap(store.apiContext)
        LeavingFixtureProtocol.use([:])
        let nothing = try await DesktopDeviceLeaving.impact(of: "collector", context: context)
        XCTAssertNil(nothing)
        try await DesktopDeviceLeaving.forget("collector", impact: nil, data: .keep, context: context)
        try await DesktopDeviceLeaving.forget("collector", impact: impact(Self.sources), data: .keep, context: context)
    }

    func testStoppingAgainAfterAHalfFinishedAttemptReachesTheLastStep() async throws {
        let store = try store()
        LeavingFixtureProtocol.use([:])
        let model = DesktopCollectingModel()
        await model.review(collector: "collector", context: store.apiContext)
        XCTAssertTrue(model.reviewing, "Nothing is left to review, and stopping can still finish")
        XCTAssertNil(model.failure)
        await model.stop(collector: "collector", context: store.apiContext, store: store)
        XCTAssertEqual(LeavingFixtureProtocol.requests.last, "DELETE /admin/devices/collector?forget=true")
        XCTAssertEqual(model.failure, "This Mac couldn’t stop collecting. Try again.", "Only this Mac's own service, absent here, refused")
    }

    func testForgettingSendsTheReviewedChoice() async throws {
        let store = try store()
        let context = try XCTUnwrap(store.apiContext)
        for (json, data, sent) in [(Self.sources, DeviceForgetData.delete, "delete"), (Self.sources, .keep, "keep"), (Self.shared, .delete, "keep")] {
            let path = "DELETE /admin/devices/old-mac?forget=true&data=\(sent)&impactFingerprint=\(Self.fingerprint)"
            LeavingFixtureProtocol.use([path: (200, "{}")])
            try await DesktopDeviceLeaving.forget("old-mac", impact: impact(json), data: data, context: context)
            XCTAssertEqual(LeavingFixtureProtocol.requests, [path])
        }
    }

    func testADeviceWithoutSourcesOnlyNeedsAConfirmation() async throws {
        let store = try store()
        let context = try XCTUnwrap(store.apiContext)
        let model = DesktopDevicesModel()
        LeavingFixtureProtocol.use(["GET /admin/devices/old-mac/forget-impact": (200, #"{"fingerprint":"\#(Self.fingerprint)","sources":[]}"#)])
        let none = await model.leaving(device(), context: context)
        XCTAssertNil(none)
        XCTAssertNil(model.actionFailure)
        LeavingFixtureProtocol.use(["GET /admin/devices/old-mac/forget-impact": (200, Self.sources)])
        let some = await model.leaving(device(), context: context)
        XCTAssertEqual(some?.sources.count, 2)
        LeavingFixtureProtocol.use(["GET /admin/devices/old-mac/forget-impact": (500, "{}")])
        let unread = await model.leaving(device(), context: context)
        XCTAssertNil(unread)
        XCTAssertNotNil(model.actionFailure, "An unread list is a failure, not a device without sources")
    }

    func testALibraryWithoutTheReviewIsAskedToForgetAsBefore() async throws {
        let store = try store()
        let context = try XCTUnwrap(store.apiContext)
        LeavingFixtureProtocol.use([
            "DELETE /admin/devices/old-mac?forget=true": (200, "{}"), "GET /admin/devices": (200, #"{"items":[]}"#),
        ])
        let model = DesktopDevicesModel()
        await model.forget(device(), context: context)
        XCTAssertNil(model.actionFailure)
        XCTAssertTrue(LeavingFixtureProtocol.requests.contains("DELETE /admin/devices/old-mac?forget=true"))
    }

    func testForgettingADeviceThatCollectedOffersTheChoice() async throws {
        let store = try store()
        try await DesktopSnapshotRenderer.render(
            DesktopLeavingDeviceView(device: device(), farewell: .forget, impact: impact(Self.sources), finished: {}).environment(store),
            name: "device-forget-review", size: Self.size
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your other computers keep collecting it", in: view))
            for identifier in ["device-remove-data-keep", "device-remove-data-delete", "device-remove-cancel", "device-remove-confirm"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.element(identifier, in: view).isAccessibilityEnabled(), identifier)
            }
        }
        try await DesktopSnapshotRenderer.render(
            DesktopLeavingDeviceView(device: device(), farewell: .forget, impact: impact(Self.shared), finished: {}).environment(store),
            name: "device-forget-stays", size: Self.size
        ) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("device-remove-data-stays", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("What’s in your library stays", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Choose what happens", in: view), "There is nothing to choose")
        }
    }

    func testALibraryThatStopsAnsweringKeepsTheListAndSaysSo() async throws {
        let store = try store()
        let context = try XCTUnwrap(store.apiContext)
        let model = DesktopDevicesModel()
        let listed = #"{"items":[{"id":"collector","name":"This Mac","kind":"collector"}]}"#
        LeavingFixtureProtocol.use(["GET /admin/devices": (200, listed)])
        await model.load(context: context)
        XCTAssertFalse(model.stale)
        LeavingFixtureProtocol.use(["GET /admin/devices": (500, "{}")])
        await model.load(context: context)
        XCTAssertTrue(model.stale)
        XCTAssertEqual(model.devices.count, 1, "What was read stays")
        XCTAssertNil(model.failure)
        try await DesktopSnapshotRenderer.render(
            DesktopDevicesView(model: model).environment(store), name: "devices-unreachable", size: Self.size
        ) { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("devices-unreachable", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("This Mac", in: view))
        }
        LeavingFixtureProtocol.use(["GET /admin/devices": (200, listed)])
        await model.load(context: context)
        XCTAssertFalse(model.stale)
    }

    func testAMacItsLibraryNoLongerAcceptsCanReconnectOrStop() async throws {
        let store = try store()
        let context = try XCTUnwrap(store.apiContext)
        let model = DesktopCollectingModel()
        for (row, disconnected) in [
            (#"{"id":"collector","name":"This Mac","kind":"collector","needsPairing":true,"revokedAt":1}"#, true),
            (#"{"id":"collector","name":"This Mac","kind":"collector"}"#, false),
            (#"{"id":"viewer","name":"This Mac","kind":"cli"}"#, true),
        ] {
            LeavingFixtureProtocol.use(["GET /admin/devices": (200, #"{"items":[\#(row)]}"#)])
            await model.checkConnection(collector: "collector", context: context)
            XCTAssertEqual(model.disconnected, disconnected, row)
        }
        try await DesktopSnapshotRenderer.render(
            DesktopCollectingView(model: model).environment(store), name: "collecting-disconnected", size: Self.size
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("This Mac needs to reconnect", in: view))
            for identifier in ["collecting-reconnect", "collecting-stop"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.element(identifier, in: view).isAccessibilityEnabled(), identifier)
            }
        }
    }
}
