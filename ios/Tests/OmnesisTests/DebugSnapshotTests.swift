// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

extension PreviewSnapshotTests {
    /// Every Debug screen, over invented answers, in both themes.
    func testDebugScreens() {
        let zone = NSTimeZone.default
        NSTimeZone.default = .gmt
        defer { NSTimeZone.default = zone }
        for preview in DebugPreview.allCases {
            snapshot(preview.screen, name: "debug-\(preview.rawValue)", size: CGSize(width: 393, height: 1200))
        }
    }

    func testTheBrainAndWatchesAreListedOnlyWhileOn() {
        XCTAssertEqual(DebugSection.offered(brain: true, watches: true), DebugSection.allCases)
        XCTAssertEqual(
            DebugSection.offered(brain: false, watches: false),
            [.health, .calendar, .sql, .data, .activity, .graph]
        )
    }
}
