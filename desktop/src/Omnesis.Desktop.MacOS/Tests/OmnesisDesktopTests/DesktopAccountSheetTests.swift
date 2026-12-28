// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopAccountSheetTests: XCTestCase {
    func testAnEarlierSessionEndingLeavesTheSamePageReopenedAfterIt() throws {
        let sheet = DesktopAccountSheet()
        let page = try XCTUnwrap(URL(string: "https://account.example.test/sign-in"))
        XCTAssertTrue(sheet.open(page) { _ in true })
        let first = try XCTUnwrap(sheet.sessionID)
        XCTAssertTrue(sheet.open(page) { _ in true })
        let second = try XCTUnwrap(sheet.sessionID)
        XCTAssertNotEqual(first, second)

        // The replaced session's completion arrives after the same page opened again.
        sheet.ended(first)
        XCTAssertEqual(sheet.sessionID, second)
        XCTAssertEqual(sheet.shown, page)

        sheet.ended(second)
        XCTAssertNil(sheet.sessionID)
        XCTAssertNil(sheet.shown)
        sheet.close()
    }

    func testARefusedStartLeavesNothingShown() throws {
        let sheet = DesktopAccountSheet()
        let page = try XCTUnwrap(URL(string: "https://account.example.test/sign-in"))
        XCTAssertFalse(sheet.open(page) { _ in false })
        XCTAssertNil(sheet.sessionID)
        XCTAssertNil(sheet.shown)
    }
}
