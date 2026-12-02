// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Where a claimed watch notification opens.
final class NotificationClaimerWatchRouteTests: XCTestCase {
    private func userInfo(route: String) throws -> [String: String]? {
        let json = """
        {"id":"00000000-0000-4000-8000-000000000001","kind":"watch","targetId":"fallback",
        "title":"Fictional","body":"Invented body","collapseId":"fictional","remaining":1,
        "route":\(route)}
        """
        let claimed = try JSONDecoder().decode(ClaimedNotification.self, from: Data(json.utf8))
        return claimed.userInfo["omnesis"] as? [String: String]
    }

    /// An empty firing key names no firing, so the banner opens the watch
    /// itself rather than a ledger line that cannot exist.
    func testAnEmptyFiringKeyOpensTheWatch() throws {
        XCTAssertEqual(
            try userInfo(route: #"{"kind":"watch","watchId":"watch-fictional","firingKey":""}"#),
            ["kind": "watch", "targetId": "watch-fictional"]
        )
    }

    func testAFiringKeyOpensItsLedgerLine() throws {
        XCTAssertEqual(
            try userInfo(route: #"{"kind":"watch","watchId":"watch-fictional","firingKey":"watch-fictional:3"}"#),
            ["kind": "watch-firing", "watchId": "watch-fictional", "firingKey": "watch-fictional:3"]
        )
    }
}
