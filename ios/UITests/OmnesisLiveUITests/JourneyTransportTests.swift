// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import XCTest

final class JourneyTransportTests: XCTestCase {
    func testRecoversFromBothKindsOfSimulatorTimeout() throws {
        var calls = 0
        try JourneyGateway.probeTransport {
            calls += 1
            if calls == 1 { throw JourneyGatewayError.timedOut("/health") }
            if calls == 2 { throw URLError(.timedOut) }
        }
        XCTAssertEqual(calls, 3)
    }

    func testFailsAfterPersistentTimeouts() {
        var calls = 0
        XCTAssertThrowsError(try JourneyGateway.probeTransport {
            calls += 1
            throw JourneyGatewayError.timedOut("/health")
        })
        XCTAssertEqual(calls, 16)
    }

    func testNeverRetriesACertificateFailure() {
        var calls = 0
        XCTAssertThrowsError(try JourneyGateway.probeTransport {
            calls += 1
            throw URLError(.serverCertificateUntrusted)
        }) { error in
            XCTAssertEqual((error as? URLError)?.code, .serverCertificateUntrusted)
        }
        XCTAssertEqual(calls, 1)
    }
}
