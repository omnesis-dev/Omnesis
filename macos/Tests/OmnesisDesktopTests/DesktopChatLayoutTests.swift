// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

final class DesktopChatLayoutTests: XCTestCase {
    func testSourcesFitMinimumAndFittedWindowWithoutShrinkingReadingBelowItsBudget() {
        // The root sidebar may use its full 260 points in the 860-point window.
        for width in [CGFloat(599), 632, 796] {
            let layout = DesktopChatLayout(width: width, sourcesRequested: true)
            XCTAssertTrue(layout.showsSources)
            XCTAssertGreaterThanOrEqual(layout.readingWidth, 320)
            XCTAssertGreaterThanOrEqual(layout.sourcesWidth, 260)
            XCTAssertLessThanOrEqual(layout.sourcesWidth, 320)
            XCTAssertEqual(layout.readingWidth + layout.sourcesWidth + 1, width, accuracy: 0.001)
        }
    }

    func testClosingSourcesGivesTheConversationTheWholeWidth() {
        let open = DesktopChatLayout(width: 632, sourcesRequested: true)
        let closed = DesktopChatLayout(width: 632, sourcesRequested: false)
        XCTAssertFalse(closed.showsSources)
        XCTAssertEqual(closed.readingWidth, 632)
        XCTAssertEqual(DesktopChatLayout(width: 632, sourcesRequested: true), open)
    }

    func testUnsupportedNarrowSourceViewportNeverForcesOutwardMinimumOrOverlapsReading() {
        for width in [CGFloat(1), 240, 580] {
            let layout = DesktopChatLayout(width: width, sourcesRequested: true)
            XCTAssertFalse(layout.showsReading)
            XCTAssertEqual(layout.sourcesWidth, width)
        }
        let boundary = DesktopChatLayout(width: 581, sourcesRequested: true)
        XCTAssertEqual(boundary.readingWidth, 320)
        XCTAssertEqual(boundary.sourcesWidth, 260)
    }

    func testCitedSourcesDockFromThePortalBreakpointWithThePortalColumnWidth() {
        for width in [CGFloat(840), 1000, 1400] {
            for requested in [false, true] {
                let layout = DesktopChatLayout(width: width, sourcesRequested: requested, cited: true)
                XCTAssertTrue(layout.docked)
                XCTAssertTrue(layout.showsSources)
                XCTAssertGreaterThanOrEqual(layout.sourcesWidth, 360)
                XCTAssertLessThanOrEqual(layout.sourcesWidth, 440)
                XCTAssertGreaterThanOrEqual(layout.readingWidth, 400)
                XCTAssertEqual(layout.readingWidth + 1 + layout.sourcesWidth, width, accuracy: 0.001)
            }
        }
    }

    func testBelowTheBreakpointOrWithoutCitationsSourcesOpenOnlyWhenAsked() {
        let narrow = DesktopChatLayout(width: 839, sourcesRequested: false, cited: true)
        XCTAssertFalse(narrow.docked)
        XCTAssertFalse(narrow.showsSources)
        let opened = DesktopChatLayout(width: 839, sourcesRequested: true, cited: true)
        XCTAssertFalse(opened.docked)
        XCTAssertTrue(opened.showsSources)
        let uncited = DesktopChatLayout(width: 1400, sourcesRequested: false, cited: false)
        XCTAssertFalse(uncited.docked)
        XCTAssertFalse(uncited.showsSources)
    }

    func testInvalidGeometryCannotPublishInfiniteOrNegativeColumnWidths() {
        for width in [CGFloat(0), -1, .nan, .infinity, -.infinity] {
            for sources in [false, true] {
                let layout = DesktopChatLayout(width: width, sourcesRequested: sources)
                XCTAssertEqual(layout.readingWidth, 0)
                XCTAssertEqual(layout.sourcesWidth, 0)
                XCTAssertFalse(layout.showsReading)
                XCTAssertFalse(layout.showsSources)
            }
        }
    }
}
