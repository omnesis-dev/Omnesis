// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import UIKit
import XCTest

/// Automated still-screenshot driver for the landing page's "Manage from
/// anywhere" showcase. Unlike `DemoRecorderTests` (which screen-records
/// replay-agent conversations), this launches the demo app on a single
/// static screen, waits for it to populate from the demo gateway, and
/// captures one PNG.
///
/// The app pairs to the synthetic demo gateway (no personal data) and is
/// launched straight onto the requested tab via `DEMO_INITIAL_TAB`. The
/// forced colour scheme comes from `DEMO_APPEARANCE` (light/dark), so the
/// capture script runs this test once per appearance.
///
/// Orchestrated by `scripts/record-screenshots.sh`.
final class ScreenshotTests: XCTestCase {
    private var app: XCUIApplication!

    private static let pairingFilePath = "/tmp/omnesis-demo-pairing.json"

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        app = nil
    }

    /// Capture the Sources tab for the landing-page iPhone showcase.
    func test_sources_screenshot() throws {
        let appearance = ProcessInfo.processInfo.environment["DEMO_APPEARANCE"]
            .flatMap { $0.isEmpty ? nil : $0 } ?? "dark"

        app = XCUIApplication()
        app.launchArguments += ["-pairingFile", Self.pairingFilePath]
        // Boot straight onto the Sources tab (DEBUG-only hook, see HomeTab).
        app.launchEnvironment["DEMO_INITIAL_TAB"] = "sources"
        app.launchEnvironment["DEMO_APPEARANCE"] = appearance
        app.launch()

        // Dismiss any system permission alert (notifications, etc.) iOS
        // surfaces on a fresh install before it lands over the capture.
        dismissSystemAlerts()

        // Wait for the Sources list to render. The screen-capture script
        // has already polled the gateway until the synthetic sources are
        // synced + indexed, so the data is present; here we just wait for
        // the app to fetch and lay it out. A visible "SYNCED" badge means
        // at least one source row has populated.
        let title = app.navigationBars["Sources"]
        XCTAssertTrue(title.waitForExistence(timeout: 30), "Sources screen did not appear")
        _ = app.staticTexts["SYNCED"].firstMatch.waitForExistence(timeout: 30)

        // Let the list settle (badges, indexing percentages, header stats)
        // before grabbing the frame.
        Thread.sleep(forTimeInterval: 2)

        let screenshot = XCUIScreen.main.screenshot()
        let outPath = "/tmp/omnesis-screenshot-\(appearance).png"
        try screenshot.pngRepresentation.write(to: URL(fileURLWithPath: outPath))
    }

    func test_store_01_agent() throws {
        app = XCUIApplication()
        app.launchEnvironment["DEMO_AGENT_PREVIEW"] = "store"
        app.launchEnvironment["DEMO_APPEARANCE"] = "dark"
        app.launch()
        dismissSystemAlerts()
        XCTAssertTrue(
            app.textFields["agentComposer"].waitForExistence(timeout: 30),
            "Seeded assistant conversation did not appear"
        )
        try captureStoreScreenshot(named: "01-agent")
    }

    func test_store_02_search() throws {
        launchPaired(tab: "search", environment: [
            "DEMO_SEARCH_QUERY": "Q3 planning",
            "DEMO_HIDE_SEARCH_DIAGNOSTICS": "1",
        ])
        XCTAssertTrue(
            app.staticTexts["Acme Q3 Planning"].waitForExistence(timeout: 30),
            "Synthetic search result did not appear"
        )
        let shortResult = app.staticTexts["Q3 planning — heads up"].firstMatch
        let longResult = app.staticTexts["Acme Q3 Planning"].firstMatch
        XCTAssertTrue(shortResult.waitForExistence(timeout: 10))
        XCTAssertEqual(
            shortResult.frame.minX, longResult.frame.minX, accuracy: 1,
            "Search result titles must share a leading edge regardless of snippet length"
        )
        try captureStoreScreenshot(named: "02-search")
    }

    func test_store_03_people() throws {
        launchPaired(tab: "people", environment: ["DEMO_PEOPLE_TOP_CONTACTS_ONLY": "1"])
        XCTAssertTrue(
            app.navigationBars["People"].waitForExistence(timeout: 30),
            "People screen did not appear"
        )
        XCTAssertTrue(
            app.staticTexts["Jane Doe"].waitForExistence(timeout: 30),
            "Synthetic people list did not populate"
        )
        try captureStoreScreenshot(named: "03-people")
    }

    func test_store_04_settings() throws {
        app = XCUIApplication()
        app.launchEnvironment["DEMO_SETTINGS_PREVIEW"] = "1"
        app.launchEnvironment["DEMO_APPEARANCE"] = "dark"
        app.launch()
        dismissSystemAlerts()
        XCTAssertTrue(
            app.navigationBars["Settings"].waitForExistence(timeout: 30),
            "Settings screen did not appear"
        )
        // SwiftUI exposes the policy as a Link. Match its visible label on both device families.
        let privacyPolicy = app.descendants(matching: .any).matching(identifier: "Privacy policy").firstMatch
        for _ in 0 ..< 8 where !privacyPolicy.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(privacyPolicy.isHittable, "Privacy policy did not become visible")
        try captureStoreScreenshot(named: "04-privacy-settings")
    }

    func test_first_prompt_then_choice_does_not_reappear_in_new_chat() throws {
        app = XCUIApplication()
        app.launchEnvironment["DEMO_AGENT_PREVIEW"] = "conversation-controls"
        app.launchEnvironment["DEMO_COMPOSER_ACK"] = "first-send"
        app.launchEnvironment["DEMO_DISABLE_ANIMATIONS"] = "1"
        app.launchEnvironment["DEMO_PROMPT"] = "Compare an activity period "
        app.launch()
        dismissSystemAlerts()
        let composer = app.textFields["agentComposer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 15))
        XCTAssertEqual(composer.value as? String, "Compare an activity period ")
        app.buttons["agentSendButton"].tap()
        let choice = app.buttons["Last year"]
        XCTAssertTrue(choice.waitForExistence(timeout: 15), app.debugDescription)
        let initialCleared = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == placeholderValue"), object: composer
        )
        XCTAssertEqual(XCTWaiter.wait(for: [initialCleared], timeout: 10), .completed)
        choice.tap()
        let answerCleared = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == placeholderValue"), object: composer
        )
        XCTAssertEqual(XCTWaiter.wait(for: [answerCleared], timeout: 10), .completed)
        app.buttons["New conversation"].tap()
        let newChat = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Ask Omnesis"), object: composer)
        XCTAssertEqual(XCTWaiter.wait(for: [newChat], timeout: 10), .completed)
        let directory = URL(fileURLWithPath: "/tmp/omnesis-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try XCUIScreen.main.screenshot().pngRepresentation.write(
            to: directory.appendingPathComponent("72j-new-chat-after-sent-clarification.png")
        )
    }

    func test_clarification_free_text_composer_acknowledgement() throws {
        for mode in ["success", "failure"] {
            app = XCUIApplication()
            app.launchEnvironment["DEMO_AGENT_PREVIEW"] = "conversation-controls"
            app.launchEnvironment["DEMO_COMPOSER_ACK"] = mode
            app.launchEnvironment["DEMO_DISABLE_ANIMATIONS"] = "1"
            app.launchEnvironment["DEMO_PROMPT"] = "Compare a custom period "
            app.launch()
            dismissSystemAlerts()
            XCTAssertTrue(app.buttons["Last year"].waitForExistence(timeout: 15), app.debugDescription)
            let composer = app.textFields["agentComposer"]
            XCTAssertEqual(composer.value as? String, "Compare a custom period ")
            app.buttons["agentSendButton"].tap()
            if mode == "success" {
                let cleared = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Ask Omnesis"), object: composer)
                XCTAssertEqual(XCTWaiter.wait(for: [cleared], timeout: 10), .completed)
            } else {
                let saved = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Your draft is saved.")).firstMatch
                XCTAssertTrue(saved.waitForExistence(timeout: 10))
                XCTAssertEqual(composer.value as? String, "Compare a custom period ")
            }
            let directory = URL(fileURLWithPath: "/tmp/omnesis-snapshots", isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try XCUIScreen.main.screenshot().pngRepresentation.write(
                to: directory.appendingPathComponent("72i-clarification-composer-\(mode).png")
            )
            app.terminate()
        }
    }

    func test_conversation_message_menus() throws {
        app = XCUIApplication()
        app.launchEnvironment["DEMO_AGENT_PREVIEW"] = "conversation-controls"
        app.launchEnvironment["DEMO_DISABLE_ANIMATIONS"] = "1"
        app.launchEnvironment["DEMO_APPEARANCE"] = "dark"
        app.launch()
        dismissSystemAlerts()
        let prompt = app.staticTexts["Compare my activity."]
        XCTAssertTrue(prompt.waitForExistence(timeout: 30))
        let directory = URL(fileURLWithPath: "/tmp/omnesis-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let answer = "I can compare your activity.\n\n```swift\nlet total = 42\n```"
        for (text, action, name, copiedText) in [
            ("Compare my activity.", "Edit and resend", "73a-user-message-menu", "Compare my activity."),
            (
                "Include a short summary.\n\nCompare the totals too.",
                "Send now",
                "73b-queued-message-menu",
                "Include a short summary.\n\nCompare the totals too."
            ),
            ("I can compare your activity.", "Copy", "73c-assistant-message-menu", answer),
            ("let total = 42", "Copy", "73d-assistant-code-menu", answer),
        ] {
            app.staticTexts[text].firstMatch.press(forDuration: 1.2)
            XCTAssertTrue(app.buttons["Copy"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons[action].exists)
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: directory.appendingPathComponent("\(name).png"))
            app.buttons["Copy"].tap()
            let composer = app.textFields["agentComposer"]
            composer.tap()
            composer.press(forDuration: 1.2)
            let paste = app.descendants(matching: .any).matching(identifier: "Paste").firstMatch
            XCTAssertTrue(paste.waitForExistence(timeout: 5))
            paste.tap()
            XCTAssertFalse(app.buttons["Interrupt and send correction"].exists)
            XCTAssertEqual(composer.value as? String, copiedText)
            composer.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: copiedText.count))
            app.terminate()
            app.launch()
            XCTAssertTrue(prompt.waitForExistence(timeout: 30))
        }
    }

    private func launchPaired(tab: String, environment: [String: String] = [:]) {
        app = XCUIApplication()
        if let pairingJSON = ProcessInfo.processInfo.environment["DEMO_PAIRING_JSON"] {
            app.launchEnvironment["DEMO_PAIRING_JSON"] = pairingJSON
        } else {
            app.launchArguments += ["-pairingFile", Self.pairingFilePath]
        }
        app.launchEnvironment["DEMO_INITIAL_TAB"] = tab
        app.launchEnvironment["DEMO_APPEARANCE"] = "dark"
        for (key, value) in environment {
            app.launchEnvironment[key] = value
        }
        app.launch()
        dismissSystemAlerts()
    }

    private func captureStoreScreenshot(named name: String) throws {
        Thread.sleep(forTimeInterval: 2)
        dismissSystemAlerts()
        let alertVisible = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch.exists
        XCTAssertFalse(alertVisible, "A system alert must not cover an App Store screenshot")
        guard !alertVisible else { return }
        let root = ProcessInfo.processInfo.environment["STORE_SCREENSHOT_OUTPUT_DIR"]
            ?? "/tmp/omnesis-app-store-screenshots"
        let directory = URL(fileURLWithPath: root, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let screenshot = XCUIScreen.main.screenshot()
        try screenshot.pngRepresentation.write(
            to: directory.appendingPathComponent("\(name).png")
        )
    }

    /// Tap away any system permission alert presented on springboard.
    /// Permission requests can arrive in sequence. Keep draining until quiet
    /// rather than returning after the first alert and photographing the next.
    private func dismissSystemAlerts() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let labels = ["Don't Allow", "Don’t Allow", "Allow", "OK", "Continue", "Dismiss"]
        let deadline = Date().addingTimeInterval(10)
        var quietAfter = Date().addingTimeInterval(4)
        while Date() < deadline {
            var dismissed = false
            for label in labels {
                let button = springboard.alerts.buttons[label].firstMatch
                if button.exists {
                    button.tap()
                    dismissed = true
                    quietAfter = Date().addingTimeInterval(1)
                    break
                }
            }
            if !dismissed, !springboard.alerts.firstMatch.exists, Date() >= quietAfter { return }
            Thread.sleep(forTimeInterval: 0.3)
        }
    }
}
