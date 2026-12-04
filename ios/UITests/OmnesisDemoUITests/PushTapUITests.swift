// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// Drives the push-tap deep-link chain end to end on the simulator: the
/// app launches into `PushTapDemoRoot` (see `DEMO_PUSH_TAP` there), which
/// feeds the real notification-center delegate the exact `omnesis`
/// payload of a gateway push, and the test asserts the app lands on the
/// target's detail — `handleNotificationTap` → `NotificationRouter` →
/// `HomeView` section flip → destination-view consumption → nav push.
///
/// A real APNs push cannot reach the simulator, and a
/// `UNNotificationResponse` cannot be constructed in tests, so the
/// harness enters the chain at the delegate's parse-and-dispatch seam —
/// everything downstream of the OS is the production path.
///
/// This suite is an on-demand journey lane (run it like the other
/// `OmnesisDemoUITests`, via `xcodebuild -scheme OmnesisDemoUITests`);
/// the CI-run unit lane covers the routing decision and the delegate
/// seam in `OmnesisTests/NotificationRouterTests`.
final class PushTapUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    /// Warm app: `/status` already resolved as experimental, callbacks
    /// bound, then the watch-firing tap lands.
    func testTapNavigatesToWatchesWhenStatusResolved() throws {
        try runPushTap(mode: "warm", expectedNavBar: "Watches")
    }

    /// Cold tap-launch: the tap lands before the delegate callbacks are
    /// bound (pre-bind buffer) and `/status` never resolves. The tap
    /// must still navigate — the push's existence is proof the gateway
    /// runs the feature; the app's cached flag must not veto the link.
    func testTapNavigatesToWatchesBeforeStatusResolves() throws {
        try runPushTap(mode: "cold", expectedNavBar: "Watches")
    }

    /// A cold privacy tap opens its review without waiting for status or the pending ledger.
    func testPrivacyApprovalTapLandsBeforeStatusResolves() throws {
        try runPrivacyApproval(mode: "privacy-cold")
    }

    func testPrivacyApprovalWarmTapGoesStraightToControls() throws {
        try runPrivacyApproval(mode: "privacy-warm")
    }

    func testPrivacyApprovalAlreadyOpenAppGoesStraightToControls() throws {
        try runPrivacyApproval(mode: "privacy-foreground")
    }

    func testPrivacyApprovalInvalidationDuringLaunchRetainsPendingReview() throws {
        try runPrivacyApproval(mode: "privacy-launch-invalidation")
    }

    func testOpeningAppProactivelyGoesStraightToControls() throws {
        try runPrivacyApproval(mode: "privacy-proactive")
    }

    private func runPrivacyApproval(mode: String) throws {
        let app = Self.harnessApp()
        app.launchEnvironment["DEMO_PUSH_TAP"] = mode
        app.launch()
        let directory = URL(fileURLWithPath: "/tmp/omnesis-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer {
            try? app.screenshot().pngRepresentation.write(to: directory.appendingPathComponent("\(mode)-approval-controls.png"))
            try? app.debugDescription.write(
                to: directory.appendingPathComponent("\(mode)-hierarchy.txt"),
                atomically: true,
                encoding: .utf8
            )
        }
        if mode == "privacy-foreground" {
            let request = app.buttons["demo.approvalRequest"]
            XCTAssertTrue(request.waitForExistence(timeout: 3))
            let delivered = NSPredicate { _, _ in
                app.navigationBars["Review"].exists
                    || (request.exists && request.label == "Approval requested")
            }
            for _ in 0 ..< 3 {
                request.tap()
                let acknowledgement = XCTNSPredicateExpectation(predicate: delivered, object: app)
                if XCTWaiter.wait(for: [acknowledgement], timeout: 1) == .completed { break }
            }
            if !delivered.evaluate(with: app) {
                try app.screenshot().pngRepresentation.write(to: directory.appendingPathComponent("\(mode)-trigger-failure.png"))
                try app.debugDescription.write(
                    to: directory.appendingPathComponent("\(mode)-trigger-hierarchy.txt"),
                    atomically: true,
                    encoding: .utf8
                )
            }
            XCTAssertTrue(delivered.evaluate(with: app), "The simulator never delivered the fixture request tap")
        }
        let started = Date()
        let reviewAppeared = app.navigationBars["Review"].waitForExistence(timeout: 3)
        if !reviewAppeared {
            try app.screenshot().pngRepresentation.write(to: directory.appendingPathComponent("\(mode)-failure.png"))
            try app.debugDescription.write(
                to: directory.appendingPathComponent("\(mode)-failure-hierarchy.txt"),
                atomically: true,
                encoding: .utf8
            )
        }
        XCTAssertTrue(reviewAppeared)
        XCTAssertFalse(
            XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch.exists,
            "An unrelated system permission prompt must never cover a privacy review"
        )
        XCTAssertFalse(app.alerts.firstMatch.exists)
        let approve = app.buttons["Share once"]
        XCTAssertTrue(approve.waitForExistence(timeout: 3))
        XCTAssertTrue(approve.isHittable, "Long held answers must open at the decision controls without a swipe")
        let deny = app.buttons["Don’t share"]
        XCTAssertTrue(deny.isHittable)
        XCTAssertGreaterThanOrEqual(approve.frame.height, 44)
        XCTAssertGreaterThanOrEqual(deny.frame.height, 44)
        XCTAssertLessThan(Date().timeIntervalSince(started), 3, "Approval must not wait for unrelated 30-second reads")
    }

    func testWidgetTaskTapClosesAnAlreadyOpenMenuOnTasks() throws {
        let app = Self.harnessApp()
        app.launchEnvironment["DEMO_PUSH_TAP"] = "widget-menu"
        app.launch()
        XCTAssertTrue(app.navigationBars["Tasks"].waitForExistence(timeout: 20))

        // Repeat while Tasks is mounted: its target consumer can clear the
        // target before HomeView's pending-target observer runs.
        for _ in 0 ..< 2 {
            app.buttons["menu.toggle"].tap()
            let menuRow = app.buttons["menu.search"]
            XCTAssertTrue(menuRow.waitForExistence(timeout: 5))
            app.buttons["demo.widgetTaskTap"].tap()
            let closed = NSPredicate(format: "exists == false")
            expectation(for: closed, evaluatedWith: menuRow)
            waitForExpectations(timeout: 5)
            XCTAssertTrue(app.navigationBars["Tasks"].exists)
        }
        let directory = URL(fileURLWithPath: "/tmp/omnesis-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try app.screenshot().pngRepresentation.write(to: directory.appendingPathComponent("widget-task-menu-closed.png"))
    }

    func testSettingsCanOpenMCPAuthorization() {
        let app = Self.harnessApp()
        app.launchEnvironment["DEMO_SETTINGS_PREVIEW"] = "1"
        app.launch()

        let authorize = app.buttons["Authorize an MCP connection"]
        XCTAssertTrue(authorize.waitForExistence(timeout: 20))
        for _ in 0 ..< 6 where !authorize.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(authorize.isHittable)
        authorize.tap()

        XCTAssertTrue(app.navigationBars["Connect an agent"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.textFields["Authorization code"].exists)
    }

    func testAllowAllOnlyEnablesSourceRows() {
        let app = Self.harnessApp()
        app.launchEnvironment["DEMO_ACCESS_AUTHORIZATION"] = "1"
        app.launch()

        let allowAll = app.buttons["Allow all shown"]
        XCTAssertTrue(allowAll.waitForExistence(timeout: 20))
        for _ in 0 ..< 6 where !allowAll.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(allowAll.isHittable)

        let firstSource = app.switches["access-source-github:maya-reeves"]
        XCTAssertTrue(firstSource.waitForExistence(timeout: 5))
        XCTAssertEqual(firstSource.value as? String, "0")

        allowAll.tap()

        let enabled = NSPredicate(format: "value == '1'")
        expectation(for: enabled, evaluatedWith: firstSource)
        waitForExpectations(timeout: 5)
    }

    /// Each harness renders its own fixtures and assumes nothing stored:
    /// clear any pairing an earlier test in the same simulator left behind.
    /// Glass chrome never reports idle to XCTest; see `AutomationGlass`.
    private static func harnessApp() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["DEMO_RESET_PAIRING"] = "1"
        app.launchEnvironment["DEMO_PLAIN_GLASS"] = "1"
        return app
    }

    private func runPushTap(mode: String, expectedNavBar: String) throws {
        let app = Self.harnessApp()
        app.launchEnvironment["DEMO_PUSH_TAP"] = mode
        app.launch()
        XCTAssertTrue(
            app.navigationBars[expectedNavBar].waitForExistence(timeout: 20),
            "tap did not deep-link into \(expectedNavBar) (mode: \(mode))"
        )
    }
}
