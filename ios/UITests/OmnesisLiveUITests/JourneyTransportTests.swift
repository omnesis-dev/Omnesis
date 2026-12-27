// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import XCTest

final class JourneyTransportTests: XCTestCase {
    func testRecoversFromBothKindsOfSimulatorTimeout() throws {
        var calls = 0
        let response = try JourneyGateway.readWithTimeoutRecovery("/health") {
            calls += 1
            if calls == 1 { throw JourneyGatewayError.timedOut("/health") }
            if calls == 2 { throw URLError(.timedOut) }
            return ["ok": true]
        }
        XCTAssertEqual(response["ok"] as? Bool, true)
        XCTAssertEqual(calls, 3)
    }

    func testFailsAfterPersistentTimeouts() {
        var calls = 0
        XCTAssertThrowsError(try JourneyGateway.readWithTimeoutRecovery("/health") {
            calls += 1
            throw JourneyGatewayError.timedOut("/health")
        })
        XCTAssertEqual(calls, 4)
    }

    func testNeverRetriesACertificateFailure() {
        var calls = 0
        XCTAssertThrowsError(try JourneyGateway.readWithTimeoutRecovery("/health") {
            calls += 1
            throw URLError(.serverCertificateUntrusted)
        }) { error in
            XCTAssertEqual((error as? URLError)?.code, .serverCertificateUntrusted)
        }
        XCTAssertEqual(calls, 1)
    }
}
