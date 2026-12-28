// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// A Mac that uses a library on another computer reaches it through a local transport. That
/// transport learns the library's direct addresses after it starts and saves them, so a later
/// status carries the same library with new addresses in its capture route (#2340).
@MainActor
final class DesktopConnectionRefreshTests: XCTestCase {
    private static let installation = "desktop-0000000000000001"
    private static let spki = String(repeating: "b", count: 64)

    private func connection(
        collector: String? = nil,
        candidates: [[String: Any]]? = nil,
        captureURL: String = "https://library.example.com",
        spki: String = DesktopConnectionRefreshTests.spki
    )
        -> [String: Any] {
        var capture: [String: Any] = ["url": captureURL, "fingerprint": String(repeating: "a", count: 64), "spkiFingerprint": spki]
        if let candidates { capture["directCandidates"] = candidates }
        var fields: [String: Any] = ["url": "http://localhost", "token": "fixture-token", "deviceId": "app", "capture": capture]
        if let collector { fields["collectorDeviceId"] = collector }
        return fields
    }

    private func decode(_ fields: [String: Any]) throws -> DesktopConnection {
        try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    private func status(_ connection: [String: Any], collecting: Bool = false) throws -> BridgeEnvelope {
        let result: [String: Any] = [
            "phase": "ready", "mode": "joined", "collecting": collecting, "encrypted": true,
            "installationId": Self.installation, "connection": connection,
        ]
        let data = try JSONSerialization.data(withJSONObject: ["version": 1, "ok": true, "result": result])
        return try JSONDecoder().decode(BridgeEnvelope.self, from: data)
    }

    private func api(_ fields: [String: Any]) throws -> DesktopAPI {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StoreRefreshFixtureProtocol.self]
        let session = URLSession(configuration: configuration)
        addTeardownBlock { session.invalidateAndCancel() }
        return try DesktopAPI(connection: decode(fields), sessionOverride: session)
    }

    func testLearnedDirectAddressesKeepTheOpenPageOfAMacThatOnlyUsesTheLibrary() throws {
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true)
        let first = connection()
        let client = try api(first)
        store.state = try XCTUnwrap(status(first).result)
        store.api = client
        store.destination = .search
        let context = try XCTUnwrap(store.apiContext)
        let epoch = store.apiContextEpoch
        context.notes.draft = "In progress"

        let home: [[String: Any]] = [["address": "192.0.2.10", "port": 7600]]
        let moved: [[String: Any]] = [["address": "198.51.100.20", "port": 7600], ["address": "192.0.2.10", "port": 7600]]
        for later in [connection(candidates: home), connection(candidates: moved), connection(candidates: [])] {
            try bridge.onEnvelope?(status(later))
            XCTAssertTrue(store.api === client, "A learned address is not a new library or identity")
            XCTAssertEqual(store.api?.connection, try decode(later), "The client carries the route the background service saved")
            XCTAssertTrue(store.apiContext === context)
            XCTAssertTrue(context.isCurrent)
            XCTAssertEqual(store.apiContextEpoch, epoch, "The open page is identified by the epoch and would start over")
            XCTAssertEqual(store.destination, .search)
            XCTAssertEqual(context.notes.draft, "In progress")
        }
    }

    func testLearnedAddressesAndTheCollectorArrivingTogetherKeepACollectingMacsPage() throws {
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true)
        let first = connection()
        let client = try api(first)
        store.state = try XCTUnwrap(status(first, collecting: true).result)
        store.api = client
        let context = try XCTUnwrap(store.apiContext)
        let epoch = store.apiContextEpoch

        let later = connection(collector: "collector", candidates: [["address": "192.0.2.10", "port": 7600]])
        try bridge.onEnvelope?(status(later, collecting: true))
        XCTAssertTrue(store.api === client)
        XCTAssertEqual(store.api?.connection.collectorDeviceId, "collector")
        XCTAssertTrue(store.apiContext === context)
        XCTAssertEqual(store.apiContextEpoch, epoch)
    }

    func testAnotherCaptureAddressOrPinStillReplacesTheClient() throws {
        for replacement in [
            connection(candidates: [["address": "192.0.2.10", "port": 7600]], captureURL: "https://other.example.com"),
            connection(candidates: [["address": "192.0.2.10", "port": 7600]], spki: String(repeating: "c", count: 64)),
        ] {
            let bridge = RuntimeBridge()
            let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true)
            let first = connection()
            let client = try api(first)
            store.state = try XCTUnwrap(status(first).result)
            store.api = client
            let context = try XCTUnwrap(store.apiContext)

            store.state = try XCTUnwrap(status(replacement).result)
            XCTAssertFalse(context.isCurrent)
            XCTAssertNil(store.api)
        }
    }

    func testOnlyDirectAddressesMayChangeInTheCaptureRoute() throws {
        let before = try decode(connection())
        XCTAssertTrue(try decode(connection(candidates: [["address": "192.0.2.10", "port": 7600]])).refreshesInPlace(of: before))
        XCTAssertFalse(try decode(connection(captureURL: "https://other.example.com")).refreshesInPlace(of: before))
        XCTAssertFalse(try decode(connection(spki: String(repeating: "c", count: 64))).refreshesInPlace(of: before))

        var withoutRoute = connection()
        withoutRoute["capture"] = nil
        XCTAssertFalse(
            try decode(connection()).refreshesInPlace(of: decode(withoutRoute)),
            "A capture route arriving changes how the library is reached"
        )
        XCTAssertFalse(try decode(withoutRoute).refreshesInPlace(of: before))
    }
}
