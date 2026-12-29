// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// The app's main journeys, driven the way a person drives them — launch,
/// tap, type, read what appears — against a real synthetic gateway.
///
/// `scripts/run-mobile-journeys.sh ios` boots the gateway (the `e2e-minimal`
/// universe, with the replay agent standing in for a model) and runs this
/// class. Each journey is independent: pairing starts from an unpaired app;
/// the others start from an app the DEBUG launch seam has already paired, so
/// one broken journey does not cascade into the rest.
///
/// The data the journeys look for is invented: the Granola note "Acme Q3
/// Planning" in `evals/universes/e2e-minimal/` and the replayed
/// `temporal-recall` scenario in `evals/universes/default/agent-demos/`.
final class MobileJourneyUITests: JourneyUITestCase {
    private static let documentTitle = "Acme Q3 Planning"
    private static let documentLine = "Draft the migration plan by Friday"
    private static let agentQuestion = "Where was I on September 2?"
    private static let agentAnswer = "Studio Northstar"
    private static let removedAccount = "7000000"
    private static let removedSource = "strava-activities:7000000"

    // MARK: - Journeys

    /// Onboarding → pairing screen → paste the QR payload the gateway minted
    /// → confirm the host → the app lands on the "You're connected" page of
    /// phone setup, and the gateway lists the new iPhone.
    func testPairingReminderOpensDeviceManagementBeforeGatewayStatusResolves() {
        for mode in ["pairing-warm", "pairing-cold"] {
            let notificationApp = XCUIApplication()
            notificationApp.launchEnvironment["DEMO_RESET_PAIRING"] = "1"
            notificationApp.launchEnvironment["DEMO_PLAIN_GLASS"] = "1"
            notificationApp.launchEnvironment["DEMO_PUSH_TAP"] = mode
            notificationApp.launch()
            XCTAssertTrue(
                notificationApp.navigationBars["Devices"].waitForExistence(timeout: 30),
                "The pairing reminder did not open device management (\(mode))"
            )
            notificationApp.terminate()
        }
    }

    func testPairingWithTheGatewaysPayload() throws {
        let deviceName = "Journey iPhone \(UUID().uuidString.prefix(8))"
        let payload = try gateway.mintPairingPayload(deviceName: deviceName)

        app.launchEnvironment["DEMO_RESET_PAIRING"] = "1"
        app.launch()

        tap(app.buttons["onboarding.pair"], "the onboarding Pair button")
        // Pairing opens on its three ways in; the code is scanned from the gateway.
        tap(app.buttons["pairing.entry.scan"], "the Scan the gateway's QR code row")

        // The simulator has no camera, so the scanner reports that first —
        // exactly what a person pairing a simulator sees.
        let scanError = app.alerts["Scan error"]
        if scanError.waitForExistence(timeout: 10) {
            scanError.buttons["OK"].tap()
        }

        tap(app.buttons["pairing.moreOptions"], "the pairing options menu")
        tap(app.buttons["Paste JSON"], "the Paste JSON option")
        let field = app.textViews["pairing.pasteJSON.field"]
        tap(field, "the pairing payload field")
        field.typeText(payload)
        tap(app.buttons["pairing.pasteJSON.submit"], "the paste sheet's Pair button")

        XCTAssertTrue(
            element(containing: gateway.hostAndPort).waitForExistence(timeout: 10),
            "the confirmation sheet does not name the gateway \(gateway.hostAndPort)"
        )
        tap(app.buttons["pairing.confirm"], "the confirmation sheet's Pair button")

        XCTAssertTrue(
            app.staticTexts["Connection verified"].waitForExistence(timeout: 60),
            "pairing did not reach phone setup's connected page"
        )
        XCTAssertTrue(try gateway.hasDevice(named: deviceName, kind: "ios"), "the gateway does not list \(deviceName)")

        tap(app.buttons["phoneSetup.choose"], "Choose what to add")
        tap(app.buttons["phoneSetup.skip"], "Skip for now")
        XCTAssertTrue(
            app.textFields["agentComposer"].waitForExistence(timeout: 30),
            "skipping phone setup did not land on the Ask screen"
        )
    }

    /// Menu → Search → type a query → the matching document is listed.
    func testSearchListsAMatchingDocument() throws {
        try launchPaired()
        search(for: Self.documentTitle)
        XCTAssertTrue(
            searchResult(titled: Self.documentTitle).waitForExistence(timeout: 30),
            "searching for \"\(Self.documentTitle)\" did not list the document"
        )
    }

    /// The same journey when the system takes the tap on the Search row away,
    /// as its gesture gate sometimes does on a simulator: the row does not act
    /// and the menu stays open. The journey notices and taps the row again.
    func testSearchSurvivesACancelledRowTap() throws {
        // Touch 1 opens the menu and touch 2 is the first tap on the row.
        app.launchEnvironment["DEMO_CANCEL_TOUCHES"] = "2"
        try launchPaired()
        search(for: Self.documentTitle)
        XCTAssertTrue(
            searchResult(titled: Self.documentTitle).waitForExistence(timeout: 30),
            "searching for \"\(Self.documentTitle)\" did not list the document"
        )
    }

    /// Search → tap a result → the document opens with its content.
    func testOpeningASearchResultShowsTheDocument() throws {
        try launchPaired()
        search(for: Self.documentTitle)
        let result = searchResult(titled: Self.documentTitle)
        tap(result, "the \"\(Self.documentTitle)\" result")
        // The result row's snippet quotes the same line, so the line alone
        // proves nothing until the results list has given way to the document.
        XCTAssertTrue(
            result.waitForNonExistence(timeout: 30),
            "tapping the \"\(Self.documentTitle)\" result did not open the document"
        )
        XCTAssertTrue(
            element(containing: Self.documentLine).waitForExistence(timeout: 30),
            "the opened document does not show \"\(Self.documentLine)\""
        )
    }

    /// Menu → Sources → Add a source → "Sources this phone collects" → the
    /// page that turns them on, twice, since closing it must leave the row working.
    func testAddSourceOpensWhatThisPhoneCollects() throws {
        try launchPaired()
        let sources = app.buttons["menu.sources"]
        openMenu(until: sources)
        retap(until: sources, has: "enabled == false", or: "tapping Sources never left the menu") {
            sources.tap()
        }
        // The page's arrival is the tap's effect; its rows wait for the gateway,
        // which can take longer than a tap is given to act.
        let add = app.buttons["sources.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 30), "the Add a source button never appeared")
        retap(until: app.navigationBars["Add a source"], has: "exists == true", or: "the button did not open Add a source") {
            if add.isHittable { add.tap() }
        }
        let row = app.buttons["addSource.phoneSources"]
        let leave = app.buttons["phoneSetup.skip"]
        for _ in 1 ... 2 {
            XCTAssertTrue(row.waitForExistence(timeout: 60), "Add a source never listed what this phone collects")
            retap(until: leave, has: "exists == true", or: "the row did not open what this phone collects") {
                if row.isHittable { row.tap() }
            }
            tap(leave, "the button that leaves phone setup")
            XCTAssertTrue(leave.waitForNonExistence(timeout: 30), "phone setup did not close")
        }
    }

    /// Menu → Sources → a source another device hosts → Remove whole source →
    /// the page confirms it → back, and the list no longer has it, first as a
    /// source and then as one being removed.
    func testRemovingASourceConfirmsItAndTakesItOffTheList() throws {
        XCTAssertTrue(try gateway.hasSource(Self.removedSource), "the gateway has no \(Self.removedSource) to remove")
        try launchPaired()
        let sources = app.buttons["menu.sources"]
        openMenu(until: sources)
        retap(until: sources, has: "enabled == false", or: "tapping Sources never left the menu") {
            sources.tap()
        }
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", Self.removedAccount)).firstMatch
        XCTAssertTrue(app.buttons["sources.add"].waitForExistence(timeout: 60), "Sources never opened")
        scroll(to: row, "the source to remove")
        let remove = app.buttons["Remove whole source"].firstMatch
        retap(until: app.buttons["About this source"], has: "exists == true", or: "the row did not open its source") {
            if row.isHittable { row.tap() }
        }
        scroll(to: remove, "Remove whole source")
        let question = app.staticTexts["Remove whole source?"]
        retap(until: question, has: "exists == true", or: "removing a source did not ask first") { remove.tap() }
        // The page's own row, under the sheet, has the same words.
        let confirm = app.buttons.matching(identifier: "Remove whole source").allElementsBoundByIndex.last { $0.isHittable }
        try XCTUnwrap(confirm, "the question has no button that removes").tap()

        let back = app.buttons["source.removed.back"]
        XCTAssertTrue(back.waitForExistence(timeout: 60), "nothing confirmed that the source was removed")
        XCTAssertTrue(element(containing: "was removed").exists)
        XCTAssertFalse(try gateway.hasSource(Self.removedSource), "the gateway still lists \(Self.removedSource)")
        // The confirmation is the person's to close, whatever the list behind it does meanwhile.
        XCTAssertFalse(back.waitForNonExistence(timeout: 8), "the confirmation closed by itself")
        tap(back, "Back to sources")
        XCTAssertTrue(app.buttons["sources.add"].waitForExistence(timeout: 30), "Sources did not come back")
        XCTAssertFalse(row.exists, "the removed source is still listed")
        XCTAssertTrue(
            element(containing: "It can be added again once this has finished.").waitForNonExistence(timeout: 90),
            "the list never noticed that the removal had finished"
        )
    }

    /// Ask screen → type a question → send → the agent's answer streams in.
    /// The gateway's replay backend answers from a recorded scenario, so no
    /// model runs.
    func testAskingTheAgentShowsItsAnswer() throws {
        try ask()
    }

    /// The same journey when the system takes the first tap on Send away, as
    /// its gesture gate sometimes does on a simulator: the button shows its
    /// pressed state and never acts. The journey notices that the question is
    /// still in the composer and taps Send again.
    func testAskingTheAgentSurvivesACancelledSendTap() throws {
        // Touch 1 is the tap on the composer and touch 2 the first tap on
        // Send; typing sends key events, not touches.
        app.launchEnvironment["DEMO_CANCEL_TOUCHES"] = "2"
        try ask()
    }

    /// Settings → the gateway goes away → the row says it is retrying, without
    /// asking to pair again → the gateway returns and the user comes back to the
    /// app → connected on the same pairing. The forwarder stands in for the
    /// network, because a simulator shares its host's and cannot lose it.
    func testGatewayOutageRecoversWithoutPairingAgain() throws {
        let host = try XCTUnwrap(gateway.url.host)
        let forwarder = LoopbackForwarder(targetHost: host, targetPort: UInt16(gateway.url.port ?? 443))
        defer { forwarder.stop() }
        let port = try runAsync { try await forwarder.start() }
        try launchPaired(pairedUrl: XCTUnwrap(URL(string: "https://127.0.0.1:\(port)")))

        openSettings()
        let connected = element(containing: "Connected")
        // The Form only builds the rows on screen, and the health sections above
        // the gateway's can push this one below the fold.
        if !connected.waitForExistence(timeout: 30) { app.swipeUp() }
        XCTAssertTrue(
            connected.waitForExistence(timeout: 60),
            "Settings never showed the live connection"
        )

        forwarder.stop()
        XCTAssertTrue(
            element(containing: "Reconnecting to gateway").waitForExistence(timeout: 60),
            "the outage did not read as a temporary state"
        )
        XCTAssertFalse(connected.exists, "the row still claims a connection during the outage")
        XCTAssertFalse(element(containing: "Authentication failed").exists)
        XCTAssertFalse(element(containing: "Couldn't verify gateway certificate").exists)
        XCTAssertTrue(
            element(containing: "Could not connect to the server").waitForExistence(timeout: 60),
            "the row dropped the transport's diagnostic"
        )
        XCTAssertFalse(
            element(containing: "re-pair using").exists,
            "a brief outage must not suggest pairing again"
        )

        _ = try runAsync { try await forwarder.start(port: port) }
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(
            connected.waitForExistence(timeout: 60),
            "the app did not reconnect on the same pairing"
        )
    }

    // MARK: - Steps

    /// Asks the replayed question from a fresh Ask screen and waits for its
    /// answer. The question is typed as soon as the composer takes the
    /// keyboard, usually while the app is still opening its launch session,
    /// and has to be sent word for word.
    private func ask() throws {
        try gateway.deleteAllConversations()
        try launchPaired()
        let composer = app.textFields["agentComposer"]
        focus(composer)
        composer.typeText(Self.agentQuestion)
        send(from: composer)
        XCTAssertTrue(
            element(containing: Self.agentAnswer).waitForExistence(timeout: 60),
            "the agent's answer did not mention \"\(Self.agentAnswer)\""
        )
        XCTAssertTrue(
            app.staticTexts[Self.agentQuestion].exists,
            "the conversation does not show the question exactly as it was typed"
        )
    }

    private func scroll(to element: XCUIElement, _ what: String) {
        for _ in 0 ..< 12 where !(element.waitForExistence(timeout: 2) && element.isHittable) {
            app.swipeUp()
        }
        XCTAssertTrue(element.isHittable, "\(what) never came into view")
    }

    /// Runs async setup from a synchronous test, which XCUITest's main-thread
    /// tapping needs to stay.
    private func runAsync(_ work: @escaping @Sendable () async throws -> UInt16) throws -> UInt16 {
        let done = expectation(description: "async step")
        final class Box: @unchecked Sendable { var result: Result<UInt16, Error>? }
        let box = Box()
        Task {
            do {
                box.result = try await .success(work())
            } catch {
                box.result = .failure(error)
            }
            done.fulfill()
        }
        wait(for: [done], timeout: 30)
        return try XCTUnwrap(box.result).get()
    }
}
