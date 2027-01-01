// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
@testable import OmnesisDesktop
import XCTest

/// The date under a recent item is when something last happened to it.
@MainActor
final class DesktopRecentItemRowTests: XCTestCase {
    private func date(_ stamps: [String: String]) throws -> Date? {
        let item = ["id": "supper", "sourceId": "notes:local", "externalId": "supper", "title": "Harvest supper"]
        let data = try JSONSerialization.data(withJSONObject: item.merging(stamps) { $1 })
        return try DesktopRecentItemRow.date(JSONDecoder().decode(RecentDocument.self, from: data))
    }

    func testTheLatestOfTheItemAndItsFilesCounts() throws {
        let created = "2026-09-08T08:00:00.000Z", changed = "2026-09-08T09:00:00.000Z", filed = "2026-09-08T10:00:00.000Z"
        func at(_ stamp: String) -> Date? {
            DesktopSourceText.date(stamp)
        }
        XCTAssertEqual(try date(["sourceCreatedAt": created]), at(created))
        XCTAssertEqual(try date(["sourceCreatedAt": created, "latestAt": filed]), at(filed))
        XCTAssertEqual(try date(["sourceCreatedAt": created, "sourceUpdatedAt": changed, "latestAt": filed]), at(filed))
        XCTAssertEqual(try date(["sourceCreatedAt": created, "sourceUpdatedAt": filed, "latestAt": changed]), at(filed))
    }
}
