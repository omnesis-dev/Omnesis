// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import XCTest

/// Which connection changes a library client may take in place (#2340).
final class DesktopConnectionRouteTests: XCTestCase {
    private func connection(
        candidates: [[String: Any]]? = nil,
        captureURL: String = "https://library.example.com",
        spki: String = String(repeating: "b", count: 64),
        capture: Bool = true
    ) throws -> DesktopConnection {
        var fields: [String: Any] = ["url": "http://localhost", "token": "fixture-token", "deviceId": "app"]
        if capture {
            var route: [String: Any] = ["url": captureURL, "fingerprint": String(repeating: "a", count: 64), "spkiFingerprint": spki]
            if let candidates { route["directCandidates"] = candidates }
            fields["capture"] = route
        }
        return try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    func testDirectAddressesLearnedLaterKeepTheClient() throws {
        let first = try connection()
        let learned = try connection(candidates: [["address": "192.0.2.10", "port": 7600]])
        let moved = try connection(candidates: [["address": "198.51.100.20", "port": 7600]])
        XCTAssertTrue(learned.refreshesInPlace(of: first))
        XCTAssertTrue(moved.refreshesInPlace(of: learned))
        XCTAssertTrue(try connection(candidates: []).refreshesInPlace(of: moved))
    }

    func testTheCaptureRoutesAddressAndPinsStillNeedANewClient() throws {
        let first = try connection()
        XCTAssertFalse(try connection(captureURL: "https://other.example.com").refreshesInPlace(of: first))
        XCTAssertFalse(try connection(spki: String(repeating: "c", count: 64)).refreshesInPlace(of: first))
        XCTAssertFalse(first.refreshesInPlace(of: try connection(capture: false)), "A capture route arriving changes how the library is reached")
        XCTAssertFalse(try connection(capture: false).refreshesInPlace(of: first))
    }

    func testOnlyTheFirstCredentialIsReplacedAsTheSameLibrary() throws {
        func home(_ token: String, device: String? = nil, url: String = "http://localhost") throws -> DesktopConnection {
            var fields: [String: Any] = ["url": url, "token": token]
            fields["deviceId"] = device
            return try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: fields))
        }
        let first = try home("first-token")
        let own = try home("own-token", device: "app")
        XCTAssertTrue(own.replacesFirstCredential(of: first))
        XCTAssertFalse(own.refreshesInPlace(of: first))
        XCTAssertFalse(first.replacesFirstCredential(of: first))
        XCTAssertFalse(try home("third-token", device: "app").replacesFirstCredential(of: own))
        XCTAssertFalse(try home("own-token", device: "app", url: "http://localhost:18000").replacesFirstCredential(of: first))
        XCTAssertFalse(try home("own-token", device: "").replacesFirstCredential(of: first))
    }
}
