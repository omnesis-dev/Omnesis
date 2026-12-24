// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class DebugSectionTests: XCTestCase {
    func testTheBrainAndWatchesAreListedOnlyWhileOn() {
        XCTAssertEqual(DebugSection.offered(brain: true, watches: true), DebugSection.allCases)
        XCTAssertEqual(
            DebugSection.offered(brain: false, watches: false),
            [.health, .calendar, .sql, .data, .activity, .graph]
        )
    }
}
