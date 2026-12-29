// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// What every journey starts from: the gateway, the app paired to it, and
/// steps that wait for what they act on.
class JourneyUITestCase: XCTestCase {
    var gateway: JourneyGateway!
    var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        gateway = try JourneyGateway.fromEnvironment()
        app = XCUIApplication()
        // Glass chrome never reports idle to XCTest; see `AutomationGlass`.
        app.launchEnvironment["DEMO_PLAIN_GLASS"] = "1"
        // Logs where each tap lands and which menu actions ran; the journey
        // script keeps that log when a journey fails. See `AutomationTouchLog`.
        app.launchEnvironment["DEMO_TOUCH_LOG"] = "1"
        // The app asks for notification, speech and microphone access as its
        // screens appear. Answer whichever system alert shows up whenever it
        // blocks the next interaction.
        addUIInterruptionMonitor(withDescription: "System permission alert") { alert in
            Self.answer(alert)
        }
    }

    override func tearDownWithError() throws {
        app = nil
        gateway = nil
    }

    // MARK: - Steps

    /// Taps the composer until it holds the keyboard focus that typing needs.
    func focus(_ composer: XCUIElement) {
        retap(until: composer, has: "hasKeyboardFocus == true", or: "the Ask composer never took the keyboard focus") {
            tap(composer, "the Ask composer")
        }
    }

    /// Taps Send until the composer gives up the keyboard focus, which the
    /// Send action does first, before any request. A cancelled tap leaves the
    /// question in the still-focused composer; that is the only case in which
    /// Send is tapped again, so a question is never sent twice.
    func send(from composer: XCUIElement) {
        retap(until: composer, has: "hasKeyboardFocus == false", or: "tapping Send never sent the question") {
            tap(app.buttons["agentSendButton"], "the Send button")
        }
    }

    func launchPaired(pairedUrl: URL? = nil) throws {
        let deviceName = "Journey iPhone \(UUID().uuidString.prefix(8))"
        app.launchEnvironment["DEMO_PAIRING_JSON"] = try gateway.automationPairingJSON(
            deviceName: deviceName,
            pairedUrl: pairedUrl
        )
        app.launch()
    }

    /// Opens Settings through the drawer. A row stays in the tree, disabled,
    /// while the drawer is closed, so its existence proves nothing; and the menu
    /// button can go unanswered over a just-resumed conversation, so the drawer's
    /// arrival is what ends the wait. The tap is measured from the frame's corner
    /// because the button sometimes reports the whole action bar as its frame,
    /// whose centre is the empty space between the gear and Ask, and exposes no
    /// child for the gear. 34 points in is the gear's centre in that frame, and
    /// half the button's width clamps it to the centre when the frame is the gear.
    /// Settings arriving is the tap's effect, so a cancelled tap is made again.
    func openSettings() {
        let settings = app.buttons["menu.settings"]
        openMenu(until: settings)
        retap(until: app.navigationBars["Settings"], has: "exists == true", or: "tapping the gear never opened Settings") {
            let frame = settings.frame
            settings.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: min(frame.width / 2, 34), dy: frame.height / 2))
                .tap()
        }
    }

    /// Taps the menu button until `row` is usable. A drawer row stays in the
    /// tree, disabled, while the drawer is closed, so its existence says nothing.
    func openMenu(until row: XCUIElement) {
        retap(until: row, has: "exists == true AND enabled == true", or: "the menu did not open") {
            tap(app.buttons["menu.toggle"], "the menu button")
        }
    }

    /// Opens Search from the drawer and runs `query`. Choosing a row closes
    /// the drawer, which disables every row in it, so a row still enabled after
    /// the tap means the tap was cancelled and is made again.
    func search(for query: String) {
        let row = app.buttons["menu.search"]
        openMenu(until: row)
        retap(until: row, has: "enabled == false", or: "tapping Search never left the menu") {
            row.tap()
        }
        let field = app.textFields["search.field"]
        tap(field, "the search field")
        field.typeText(query + "\n")
    }

    func searchResult(titled title: String) -> XCUIElement {
        app.buttons
            .matching(NSPredicate(format: "identifier == 'search.result' AND label CONTAINS %@", title))
            .firstMatch
    }

    func element(containing text: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text))
            .firstMatch
    }

    /// Waits for `element`, then taps it. A system alert over the app is
    /// answered first by the interruption monitor, which XCTest runs when an
    /// interaction is blocked.
    func tap(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 30) {
        XCTAssertTrue(element.waitForExistence(timeout: timeout), "\(what) never appeared")
        element.tap()
    }

    static func answer(_ alert: XCUIElement) -> Bool {
        for label in ["Allow", "Allow While Using App", "OK", "Continue"] {
            let button = alert.buttons[label]
            if button.exists {
                button.tap()
                return true
            }
        }
        return false
    }
}
