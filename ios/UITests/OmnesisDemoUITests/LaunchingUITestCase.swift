// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// A UI test case whose app launches get one more try when the simulator was
/// too busy to keep the app running for the test.
///
/// Once XCTest has launched the app under test, the runner asks the
/// simulator's RunningBoard for a background assertion on it, which keeps the
/// app from being suspended while the runner drives it, and gives RunningBoard
/// ten seconds to grant it. That limit is XCTest's own. On a loaded hosted
/// simulator RunningBoard can be busy for about a minute, launching the
/// system's widget extensions among other work, and the launch then fails with
/// "Timed out while acquiring background assertion" before the test has done
/// anything. It usually replies in a few milliseconds. A relaunch a second
/// later, as XCTest's own retry of the test makes, falls in the same busy
/// minute; one made forty seconds after the timeout got its assertion.
///
/// So `launch(_:)` holds back what a launch records. When that timeout is the
/// only issue, it terminates the app, waits for it to exit and then
/// `settleSeconds` more, and launches it once more. Any other issue, or the
/// timeout again, is recorded as it would have been.
class LaunchingUITestCase: XCTestCase {
    /// How long the simulator gets after a stalled launch's app has exited.
    static let settleSeconds: TimeInterval = 30

    /// What a launch in progress has recorded, or nil outside one.
    private var heldIssues: [XCTIssue]?

    override func record(_ issue: XCTIssue) {
        if heldIssues != nil {
            heldIssues?.append(issue)
        } else {
            super.record(issue)
        }
    }

    /// Whether `issue` is XCTest's report that RunningBoard did not grant the
    /// launched app's background assertion in time.
    static func isStalledAssertion(_ issue: XCTIssue) -> Bool {
        let stalled = "Timed out while acquiring background assertion"
        return issue.compactDescription.contains(stalled) || issue.detailedDescription?.contains(stalled) == true
    }

    /// Launches `app` with `start`, and once more after `settle` when the
    /// first launch's only issue was a stalled background assertion.
    func launch(
        _ app: XCUIApplication,
        start: (XCUIApplication) -> Void = { $0.launch() },
        settle: ((XCUIApplication) -> Void)? = nil
    ) {
        let first = holdingIssues { start(app) }
        guard !first.isEmpty, first.allSatisfy(Self.isStalledAssertion) else {
            for issue in first {
                recordHeld(issue)
            }
            return
        }
        let note = "Journey launch: RunningBoard did not grant the app its background assertion in time; "
            + "launching it once more once the simulator has settled."
        print(note)
        XCTContext.runActivity(named: note) { _ in
            (settle ?? settleAfterStalledLaunch)(app)
        }
        for issue in holdingIssues({ start(app) }) {
            recordHeld(issue)
        }
    }

    /// Records an issue a launch held back, as XCTest would have.
    func recordHeld(_ issue: XCTIssue) {
        super.record(issue)
    }

    /// Terminates the app a stalled launch left running, waits for it to exit,
    /// then gives the simulator `settleSeconds` to finish what kept it busy.
    private func settleAfterStalledLaunch(_ app: XCUIApplication) {
        app.terminate()
        _ = app.wait(for: .notRunning, timeout: 30)
        let pause = XCTestExpectation(description: "the simulator settles")
        _ = XCTWaiter.wait(for: [pause], timeout: Self.settleSeconds)
    }

    /// Runs `body` with every issue it records held back and returned. The test
    /// continues after a held failure, so the issues are only recorded, and the
    /// test stopped by them, once the caller has decided what they mean.
    private func holdingIssues(_ body: () -> Void) -> [XCTIssue] {
        let continues = continueAfterFailure
        continueAfterFailure = true
        heldIssues = []
        defer {
            heldIssues = nil
            continueAfterFailure = continues
        }
        body()
        return heldIssues ?? []
    }
}
