// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class PushTestBuildCopyTests: XCTestCase {
    func testADesktopAppLibraryIsNeverAskedToRunTheCLI() {
        let copy = PushTestBuildCopy(installation: .managed)

        XCTAssertEqual(copy.title, "This build can't receive background notifications")
        XCTAssertTrue(copy.detail.contains("test build"))
        XCTAssertTrue(copy.detail.contains("App Store"))
        XCTAssertFalse(copy.detail.contains("omnesis push setup"))
        XCTAssertFalse(copy.showsAppId)
        XCTAssertFalse(copy.offersSetupActions)
    }

    func testAnOperatorGatewayIsOfferedPushSetupForThisBuild() {
        let copy = PushTestBuildCopy(installation: .operatorRun)

        XCTAssertTrue(copy.detail.contains("run omnesis push setup on your gateway host"))
        XCTAssertFalse(copy.detail.contains("`"), "Settings renders the detail as plain text")
        XCTAssertTrue(copy.offersSetupActions)
        XCTAssertTrue(copy.detail.contains("App Store"))
        XCTAssertTrue(copy.showsAppId)
    }

    func testAGatewayThatDoesNotSayIsRunByAnOperator() {
        XCTAssertEqual(PushGatewayInstallation(wire: nil), .operatorRun)
        XCTAssertEqual(PushGatewayInstallation(wire: "operator"), .operatorRun)
        XCTAssertEqual(PushGatewayInstallation(wire: "managed"), .managed)
    }
}
