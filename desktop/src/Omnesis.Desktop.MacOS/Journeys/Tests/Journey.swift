// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// One owner's use of Omnesis on a Mac that never ran it, from its first window on. The application is
/// the real one, with its helper, library and collector. `scripts/desktop/macos-journeys.mts` plays what
/// is around the Mac.
class Journey: XCTestCase {
    /// Starting the library, its certificate and its connection take longer than a control to appear.
    static let work: TimeInterval = 240
    static let appears: TimeInterval = 30

    let app = XCUIApplication(url: URL(fileURLWithPath: "/Applications/Omnesis.app"))
    let around = Around()
    /// Shows the questions macOS itself asks about an application.
    private let system = XCUIApplication(bundleIdentifier: "com.apple.UserNotificationCenter")

    private var journey: String {
        String(name.split(separator: " ").last?.dropLast() ?? "journey")
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
        // macOS asks this once a collector or a library looks at the network, over whatever is open.
        addUIInterruptionMonitor(withDescription: "Find devices on local networks") { question in
            let allow = question.buttons["Allow"]
            guard allow.exists else { return false }
            allow.click()
            return true
        }
        app.launchEnvironment = try around.arrive(journey)
        try prepare()
        app.launch()
    }

    /// What is there before Omnesis is opened on this Mac for the first time.
    func prepare() throws {}

    override func tearDownWithError() throws {
        picture("end")
        app.terminate()
        try around.ask("leave", journey)
    }

    // MARK: What the owner sees

    func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    /// The first control whose identifier starts so, and that says this if it matters.
    func element(startingWith prefix: String, saying text: String? = nil) -> XCUIElement {
        let all = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix))
        guard let text else { return all.firstMatch }
        return all.matching(saying(text)).firstMatch
    }

    func text(_ text: String) -> XCUIElement {
        app.staticTexts.matching(saying(text)).firstMatch
    }

    func button(_ text: String) -> XCUIElement {
        app.buttons.matching(saying(text)).firstMatch
    }

    /// macOS has the words of a heading in its label and those of other text in its value. A predicate
    /// format that asks for either does not find a heading.
    private func saying(_ text: String) -> NSPredicate {
        NSPredicate { element, _ in
            guard let element = element as? XCUIElementAttributes else { return false }
            return element.label.contains(text) || (element.value as? String)?.contains(text) == true
        }
    }

    /// What a control says. macOS has the words of some in their value.
    func said(_ element: XCUIElement) -> String {
        element.label.isEmpty ? element.value as? String ?? "" : element.label
    }

    @discardableResult
    func see(_ element: XCUIElement, within seconds: TimeInterval = appears, line: UInt = #line) throws -> XCUIElement {
        guard element.waitForExistence(timeout: seconds) else {
            // Everything the window offers says more about what went wrong than the picture alone.
            add(XCTAttachment(string: app.debugDescription))
            XCTFail("\(element) did not appear", line: line)
            throw NotSeen()
        }
        return element
    }

    @nonobjc @discardableResult
    func see(_ identifier: String, within seconds: TimeInterval = appears, line: UInt = #line) throws -> XCUIElement {
        try see(element(identifier), within: seconds, line: line)
    }

    func gone(_ element: XCUIElement, within seconds: TimeInterval = appears, line: UInt = #line) {
        XCTAssertTrue(element.waitForNonExistence(timeout: seconds), "\(element) is still there", line: line)
    }

    /// Everything on the screen, windows of macOS included.
    func picture(_ name: String) {
        try? around.keep(XCUIScreen.main.screenshot().pngRepresentation, as: name, of: journey)
    }

    // MARK: What the owner does

    func click(_ element: XCUIElement, within seconds: TimeInterval = appears, line: UInt = #line) throws {
        try see(element, within: seconds, line: line)
        let usable = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [usable], timeout: seconds), .completed, "\(element) stays off", line: line)
        element.click()
    }

    @nonobjc
    func click(_ identifier: String, within seconds: TimeInterval = appears, line: UInt = #line) throws {
        try click(element(identifier), within: seconds, line: line)
    }

    func write(_ text: String, in element: XCUIElement, line: UInt = #line) throws {
        // macOS says of every text view that it is off, so this does not wait for it to be on.
        try see(element, line: line).click()
        element.typeKey("a", modifierFlags: .command)
        element.typeText(text)
    }

    /// Lets Omnesis open a page of the account, which macOS asks before it shows the page. The page is
    /// then gone through in the browser that has the owner's passkey.
    func allowPage(line: UInt = #line) throws {
        let agree = system.dialogs.buttons["Continue"].firstMatch
        let local = element("account-step-local")
        let choice = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in local.exists || agree.exists }, object: app)
        XCTAssertEqual(XCTWaiter.wait(for: [choice], timeout: Self.appears), .completed, line: line)
        if local.exists {
            XCTAssertFalse(agree.exists, "macOS must wait for the local sign-in choice", line: line)
            try click(local, line: line)
        }
        try see(agree, line: line).click()
        gone(agree, line: line)
    }

    func open(_ place: String, line: UInt = #line) throws {
        try click("sidebar-place-\(place)", line: line)
    }
}

struct NotSeen: Error {}
