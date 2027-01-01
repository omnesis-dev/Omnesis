// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// `LaunchingUITestCase.launch(_:)` with launches that record what XCTest
/// records, without launching anything. The issues a launch lets through are
/// kept here instead of failing these tests.
final class LaunchingUITestCaseTests: LaunchingUITestCase {
    private static let stalled = "Failed to get background assertion for target app with pid 4242: "
        + "Timed out while acquiring background assertion."
    private static let crashed = "Failed to launch dev.omnesis.ios.demo: the app crashed."

    private var starts = 0
    private var settles = 0
    private var recorded: [String] = []

    override func recordHeld(_ issue: XCTIssue) {
        recorded.append(issue.compactDescription)
    }

    /// A launch that records `issues[n]` on its nth start, and nothing once they run out.
    private func launch(recording issues: [[String]]) {
        launch(
            XCUIApplication(),
            start: { _ in
                let descriptions = self.starts < issues.count ? issues[self.starts] : []
                self.starts += 1
                for description in descriptions {
                    self.record(XCTIssue(type: .assertionFailure, compactDescription: description))
                }
            },
            settle: { _ in self.settles += 1 }
        )
    }

    func testACleanLaunchIsMadeOnce() {
        launch(recording: [])
        XCTAssertEqual(starts, 1)
        XCTAssertEqual(settles, 0)
        XCTAssertEqual(recorded, [])
    }

    func testAStalledAssertionIsLaunchedOnceMoreAfterSettling() {
        launch(recording: [[Self.stalled]])
        XCTAssertEqual(starts, 2)
        XCTAssertEqual(settles, 1)
        XCTAssertEqual(recorded, [])
    }

    func testAStalledAssertionTwiceRecordsTheSecond() {
        launch(recording: [[Self.stalled], [Self.stalled]])
        XCTAssertEqual(starts, 2)
        XCTAssertEqual(settles, 1)
        XCTAssertEqual(recorded, [Self.stalled])
    }

    func testAStalledRelaunchThatFailsOtherwiseRecordsThatFailure() {
        launch(recording: [[Self.stalled], [Self.crashed]])
        XCTAssertEqual(starts, 2)
        XCTAssertEqual(recorded, [Self.crashed])
    }

    func testAnyOtherLaunchFailureIsRecordedWithoutAnotherLaunch() {
        launch(recording: [[Self.crashed]])
        XCTAssertEqual(starts, 1)
        XCTAssertEqual(settles, 0)
        XCTAssertEqual(recorded, [Self.crashed])
    }

    func testAStallBesideAnotherFailureIsRecordedWithoutAnotherLaunch() {
        launch(recording: [[Self.stalled, Self.crashed]])
        XCTAssertEqual(starts, 1)
        XCTAssertEqual(settles, 0)
        XCTAssertEqual(recorded, [Self.stalled, Self.crashed])
    }
}
