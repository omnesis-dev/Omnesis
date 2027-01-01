// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Network
import XCTest

/// Signing in to a source from the app, as a person does: through the system's
/// browser sheet, at a provider that checks everything a real one checks, on the
/// gateway and computers of `scripts/run-ios-e2e.sh`.
final class SignInOnThisPhoneUITests: XCTestCase {
    private struct Config: Decodable {
        let gatewayURL: URL
        let apiToken: String
        let tlsFingerprint: String
    }

    private static let configPath = "/tmp/omnesis-ios-e2e-config.json"
    private static let shots = URL(fileURLWithPath: "/tmp/omnesis-snapshots")
    private static let account = "maya.files@example.com"
    private static let sourceId = "example-files:\(account)"
    /// Where the provider sends the browser back to.
    private static let returnPort: UInt16 = 3103
    /// How long a screen may take when the phone, the gateway and its
    /// computers share one busy machine.
    private static let patience: TimeInterval = 120

    private var gateway: JourneyGateway!
    private var app: XCUIApplication!
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUpWithError() throws {
        continueAfterFailure = false
        guard let data = FileManager.default.contents(atPath: Self.configPath) else {
            throw XCTSkip("\(Self.configPath) not found: run scripts/run-ios-e2e.sh")
        }
        let config = try JSONDecoder().decode(Config.self, from: data)
        gateway = JourneyGateway(url: config.gatewayURL, token: config.apiToken, fingerprint: config.tlsFingerprint)
        try removeSource()
        app = XCUIApplication()
        app.launchEnvironment["DEMO_PLAIN_GLASS"] = "1"
        app.launchEnvironment["DEMO_PAIRING_JSON"] = try gateway.automationPairingJSON(deviceName: "Sign-in iPhone")
    }

    override func tearDownWithError() throws {
        if let app, app.state != .notRunning {
            if let testRun, testRun.failureCount > 0 { shoot("failed") }
            app.terminate()
        }
        app = nil
        gateway = nil
    }

    // MARK: - Coming back

    func testApprovingAddsTheAccountAndSigningInAgainRenewsIt() throws {
        openExampleFiles()
        shoot("1-page")
        openPage()
        shoot("2-provider")
        // What else reaches the address on this phone is not the sign-in.
        for target in ["/favicon.ico", "/oauth2callback?code=forged&state=forged"] {
            XCTAssertTrue(try send("GET \(target)", host: "localhost", port: Self.returnPort).hasPrefix("HTTP/1.1 404"), target)
        }
        tapLink("Approve")
        waitForAccount()
        shoot("3-added")
        XCTAssertTrue(try hasSource(), "the gateway does not list \(Self.sourceId)")

        retap(until: app.buttons["sources.add"], has: "exists == true AND hittable == true", or: "Done did not go back to Sources") {
            if app.buttons["Done"].exists { app.buttons["Done"].tap() }
        }
        let row = element(containing: Self.account)
        XCTAssertTrue(row.waitForExistence(timeout: Self.patience), "Sources does not list the account")
        row.tap()
        let again = app.buttons["Sign in again"]
        for _ in 0 ..< 4 where !(again.waitForExistence(timeout: 5) && again.isHittable) {
            app.swipeUp()
        }
        tap(again, "Sign in again", opening: pageButton)
        openPage()
        tapLink("Approve")
        XCTAssertTrue(
            element(containing: "Signed in to Files again.").waitForExistence(timeout: Self.patience),
            "the sign-in was not renewed"
        )
        shoot("4-again")
    }

    func testDecliningSaysSoAndTheNextTryWorks() throws {
        openExampleFiles()
        openPage()
        tapLink("Decline")
        let declined = element(containing: "Sign-in cancelled")
        XCTAssertTrue(declined.waitForExistence(timeout: Self.patience), "the app does not say that the sign-in was declined")
        shoot("declined")
        XCTAssertFalse(try hasSource())
        tap(app.buttons["Try again"], "Try again", opening: pageButton)
        openPage()
        tapLink("Approve")
        waitForAccount()
    }

    /// Something else on this phone holds the address: the sign-in goes through
    /// the sign-in page, which opens the app by its own address.
    func testAnAddressInUseGoesThroughTheSignInPage() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = try .hostPort(host: "127.0.0.1", port: XCTUnwrap(.init(rawValue: Self.returnPort)))
        let holder = try NWListener(using: parameters)
        let held = expectation(description: "the address is held")
        let released = DispatchSemaphore(value: 0)
        holder.stateUpdateHandler = { state in
            if case .ready = state { held.fulfill() }
            if case .cancelled = state { released.signal() }
        }
        holder.newConnectionHandler = { $0.cancel() }
        holder.start(queue: .global())
        // A failure leaves this method without running its `defer`, and an
        // address still held would hang up on every test after it.
        addTeardownBlock {
            holder.cancel()
            _ = released.wait(timeout: .now() + 10)
        }
        wait(for: [held], timeout: 10)

        openExampleFiles()
        openPage()
        let via = try XCTUnwrap(openChallenge()["via"] as? String)
        XCTAssertEqual(via, "page")
        shoot("through-page")
        // A held touch previews the link, which loads the sign-in page where
        // nobody sees it. The tap after that must still approve (#2389).
        tapLink("Approve", holdingFirst: true)
        waitForAccount()
    }

    func testClosingThePageLeavesTheSignInOpen() {
        openExampleFiles()
        openPage()
        closePage()
        let again = app.buttons["Open again"]
        XCTAssertTrue(again.waitForExistence(timeout: Self.patience), "the step does not offer to open the page again")
        shoot("closed")
        openPage(with: again)
        tapLink("Approve")
        waitForAccount()
    }

    /// The person looks up a code in another app, comes back and approves. The
    /// app listens anew when it is back in front; under a UI test the system
    /// does not suspend it in between.
    func testApprovingAfterATimeInAnotherAppWorks() {
        openExampleFiles()
        openPage()
        XCUIDevice.shared.press(.home)
        let other = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        other.launch()
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: Self.patience), "the app never went to the background")
        Thread.sleep(forTimeInterval: 5)
        app.activate()
        shoot("back-in-front")
        tapLink("Approve")
        waitForAccount()
    }

    func testTheAddressCanStillBePasted() throws {
        openExampleFiles()
        openPage()
        closePage()
        let code = try approvedAddress()
        XCTAssertFalse(app.textFields.firstMatch.exists, "the paste box is there before it is asked for")
        let field = app.textFields.firstMatch
        tapWay("Paste it yourself", showing: field)
        XCTAssertFalse(app.buttons["Open again"].exists, "two buttons open the page")
        reach(field)
        retap(until: field, has: "hasKeyboardFocus == true", or: "the paste box never took the keyboard focus") {
            tap(field, "the paste box")
        }
        field.typeText(code)
        shoot("paste")
        field.typeText("\n")
        waitForAccount()
    }

    func testLeavingTheScreenStopsTheSignInAndTheNextOneWorks() throws {
        openExampleFiles()
        openPage()
        closePage()
        tap(app.buttons["Cancel"], "Cancel")
        let tile = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Example Files'")).firstMatch
        XCTAssertTrue(tile.waitForExistence(timeout: Self.patience), "Cancel did not go back to the catalogue")
        XCTAssertThrowsError(try send("GET /", host: "localhost", port: Self.returnPort), "the phone still listens")
        tap(tile, "Example Files", opening: computer)
        chooseComputer()
        openPage()
        tapLink("Approve")
        waitForAccount()
    }

    // MARK: - Steps

    /// Menu → Sources → Add a source → Example Files on the study computer.
    private func openExampleFiles() {
        app.launch()
        putOffDecisions()
        let sources = app.buttons["menu.sources"]
        retap(until: sources, has: "exists == true AND enabled == true", or: "the menu did not open") {
            tap(app.buttons["menu.toggle"], "the menu button")
        }
        retap(until: sources, has: "enabled == false", or: "tapping Sources never left the menu") {
            if sources.isHittable { sources.tap() }
        }
        let add = app.buttons["sources.add"]
        XCTAssertTrue(add.waitForExistence(timeout: Self.patience), "the Add a source button never appeared:\n\(app.debugDescription)")
        retap(until: app.navigationBars["Add a source"], has: "exists == true", or: "the button did not open Add a source") {
            if add.isHittable { add.tap() }
        }
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: Self.patience), "the catalogue's filter never appeared")
        retap(until: search, has: "hasKeyboardFocus == true", or: "the catalogue's filter never took the keyboard focus") { search.tap() }
        search.typeText("Example Files\n")
        let tile = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Example Files'")).firstMatch
        tap(tile, "Example Files", opening: computer)
        chooseComputer()
    }

    /// Closes the decisions that wait for the owner. The app opens them by
    /// itself once it is in front, over whatever is being tapped by then.
    private func putOffDecisions() {
        let waiting = try? gateway.read("/admin/watch/pending-decisions")["total"] as? Int
        let close = app.buttons["Close"]
        for index in 0 ..< (waiting ?? 0) {
            guard close.waitForExistence(timeout: index == 0 ? Self.patience : 10) else { return }
            retap(until: close, has: "exists == false", or: "the waiting decision stayed open") { close.tap() }
        }
    }

    private var computer: XCUIElement {
        app.buttons["study computer"]
    }

    private var pageButton: XCUIElement {
        app.buttons["Open the sign-in page"]
    }

    private func chooseComputer() {
        tap(computer, "the study computer", opening: pageButton)
    }

    /// Opens the provider's page and answers the system's question about it.
    ///
    /// The system's browser can be left with a blank page on a busy machine,
    /// although the provider answered (#2389). A person closes it and opens it
    /// again, and so does this, once.
    private func openPage(with button: XCUIElement? = nil) {
        presentPage(with: button)
        if link("Approve").waitForExistence(timeout: Self.patience / 2) { return }
        shoot("blank-page")
        closePage()
        presentPage(with: app.buttons["Open again"])
        XCTAssertTrue(link("Approve").waitForExistence(timeout: Self.patience), "the provider's page never appeared")
    }

    private func presentPage(with button: XCUIElement? = nil) {
        let button = button ?? pageButton
        XCTAssertTrue(button.waitForExistence(timeout: Self.patience), "the button that opens the page never appeared")
        // The button leaves the screen once the app opens the page.
        retap(until: button, has: "exists == false", or: "the button did not open the page") {
            if button.exists, button.isHittable { button.tap() }
        }
        let proceed = springboard.buttons["Continue"]
        // The message says whether the button came back, and both trees tell a
        // page the system ended unseen ("Open again") from one it never
        // presented, and show any other system alert in the way (#2389).
        XCTAssertTrue(
            proceed.waitForExistence(timeout: Self.patience),
            "the system never asked about the page (button back: \(button.exists)):\n"
                + "\(app.debugDescription)\n\(springboard.debugDescription)"
        )
        retap(until: proceed, has: "exists == false", or: "the system's question stayed") { proceed.tap() }
    }

    /// Opens the help for a sign-in that did not come back, and taps one of
    /// its rows until it shows `next`.
    private func tapWay(_ name: String, showing next: XCUIElement) {
        tap(app.buttons["It did not come back?"], "the help's line")
        let way = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
        reach(way)
        shoot("ways")
        XCTAssertTrue(way.waitForExistence(timeout: Self.patience), "\(name) never appeared:\n\(app.debugDescription)")
        retap(until: next, has: "exists == true", or: "\(name) did not open:\n\(app.debugDescription)") {
            if way.isHittable { way.tap() }
        }
    }

    private func reach(_ element: XCUIElement) {
        for _ in 0 ..< 4 where !(element.waitForExistence(timeout: 2) && element.isHittable) {
            app.swipeUp()
        }
    }

    /// The system sheet's own button, whose name differs between iOS versions.
    private func closePage() {
        for name in ["Cancel", "Close", "Done"] {
            let button = app.otherElements.matching(identifier: "TopBrowserBar").buttons[name].firstMatch
            if button.exists { return button.tap() }
        }
        let anyBar = app.buttons.matching(NSPredicate(format: "label IN {'Cancel', 'Close'}"))
        for index in (0 ..< anyBar.count).reversed() where anyBar.element(boundBy: index).isHittable {
            return anyBar.element(boundBy: index).tap()
        }
        XCTFail("the sheet has no button that closes it:\n\(app.debugDescription)")
    }

    private func link(_ name: String) -> XCUIElement {
        app.webViews.links[name]
    }

    /// Taps a link on the provider's page until the page is gone.
    ///
    /// `holdingFirst` first holds a touch on the link past the long-press
    /// delay, as a busy machine can deliver a tap. The browser then previews
    /// the link, loading its target out of sight. A person closes the preview
    /// and taps the link, and so does this.
    private func tapLink(_ name: String, holdingFirst: Bool = false) {
        let link = link(name)
        if holdingFirst {
            XCTAssertTrue(link.waitForExistence(timeout: Self.patience), "\(name) never appeared:\n\(app.debugDescription)")
            link.press(forDuration: 1.5)
            closePreview()
        }
        tap(link, name)
        // A link that acted takes its page away.
        for _ in 0 ..< 2 {
            if link.waitForNonExistence(timeout: 10) { return }
            if link.exists, link.isHittable { link.tap() }
        }
        XCTAssertTrue(
            link.waitForNonExistence(timeout: Self.patience),
            "the sheet did not close after \(name):\n\(app.debugDescription)"
        )
    }

    /// Waits for the preview of a held link to show the sign-in page, then
    /// closes it by tapping beside it: in the gap above it, then in the margin
    /// at its side.
    private func closePreview() {
        let preview = element(containing: "Going back to Omnesis")
        XCTAssertTrue(
            preview.waitForExistence(timeout: Self.patience),
            "the held link showed no preview of the sign-in page:\n\(app.debugDescription)"
        )
        shoot("preview")
        var beside = [CGVector(dx: 0.5, dy: 0.08), CGVector(dx: 0.02, dy: 0.5)]
        retap(until: preview, has: "exists == false", or: "the preview stayed open:\n\(app.debugDescription)") {
            let spot = beside.removeFirst()
            beside.append(spot)
            app.coordinate(withNormalizedOffset: spot).tap()
        }
    }

    private func waitForAccount() {
        XCTAssertTrue(
            element(containing: "Connected as \(Self.account)").waitForExistence(timeout: Self.patience),
            "the app does not say that the account was added:\n\(app.debugDescription)"
        )
    }

    private func element(containing text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func tap(_ element: XCUIElement, _ what: String) {
        XCTAssertTrue(element.waitForExistence(timeout: Self.patience), "\(what) never appeared:\n\(app.debugDescription)")
        element.tap()
    }

    /// Taps `element` until `next` is on the screen. A tap that acted leaves
    /// this screen, so only one that never ran is made again (see `retap`);
    /// what `next` waits for may take longer than that.
    private func tap(_ element: XCUIElement, _ what: String, opening next: XCUIElement) {
        tap(element, what)
        for _ in 0 ..< 2 {
            if next.waitForExistence(timeout: 10) { return }
            if element.exists, element.isHittable { element.tap() }
        }
        XCTAssertTrue(next.waitForExistence(timeout: Self.patience), "\(what) did not open the next step:\n\(app.debugDescription)")
    }

    /// Keeps the screen as it is now, in the result and beside the previews.
    private func shoot(_ name: String) {
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        try? FileManager.default.createDirectory(at: Self.shots, withIntermediateDirectories: true)
        let test = self.name.split(separator: " ").last?.dropLast() ?? "sign-in"
        try? shot.pngRepresentation.write(to: Self.shots.appendingPathComponent("live-\(test)-\(name).png"))
    }

    // MARK: - The gateway and the provider

    private func hasSource() throws -> Bool {
        let items = try gateway.read("/admin/sources")["items"] as? [[String: Any]] ?? []
        return items.contains { $0["id"] as? String == Self.sourceId }
    }

    /// Removes what an earlier test added. The gateway refuses the source again
    /// until its data is gone.
    private func removeSource() throws {
        guard try hasSource() else { return }
        _ = try gateway.request("DELETE", "/admin/sources/\(Self.sourceId)", body: nil)
        for _ in 0 ..< 60 {
            if try !hasSource() { return }
            Thread.sleep(forTimeInterval: 0.5)
        }
        XCTFail("\(Self.sourceId) was never removed")
    }

    /// The question of the sign-in that is open now.
    private func openChallenge() throws -> [String: Any] {
        let reply = try gateway.read("/admin/auth-flows")
        let flows = (reply["items"] ?? reply["flows"]) as? [[String: Any]] ?? []
        let open = flows.filter { !["completed", "error"].contains($0["state"] as? String) }
        let pending = open.compactMap { $0["pendingChallenge"] as? [String: Any] }
        return try XCTUnwrap(pending.last?["challenge"] as? [String: Any], "no sign-in is open: \(reply)")
    }

    /// The address the browser would end on, had it not come back.
    private func approvedAddress() throws -> String {
        let url = try XCTUnwrap((openChallenge()["url"] as? String).flatMap(URLComponents.init(string:)))
        let page = try send(
            "GET \(url.percentEncodedPath)?\(url.percentEncodedQuery ?? "")",
            host: XCTUnwrap(url.host),
            port: UInt16(XCTUnwrap(url.port))
        )
        let link = try XCTUnwrap(page.range(of: "id=\"approve\" href=\""))
        return try XCTUnwrap(page[link.upperBound...].split(separator: "\"").first).replacingOccurrences(of: "&#38;", with: "&")
    }

    /// One plain HTTP exchange, which App Transport Security keeps `URLSession` from.
    private func send(_ request: String, host: String, port: UInt16) throws -> String {
        let connection = try NWConnection(host: .init(host), port: XCTUnwrap(.init(rawValue: port)), using: .tcp)
        defer { connection.cancel() }
        let done = DispatchSemaphore(value: 0)
        final class Reply: @unchecked Sendable {
            var data = Data()
            var error: NWError?
        }
        let reply = Reply()
        func read() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isOver, error in
                reply.data += data ?? Data()
                reply.error = error
                if isOver || error != nil { done.signal() } else { read() }
            }
        }
        connection.stateUpdateHandler = { state in
            // A refused connection waits for the network to change.
            guard case .waiting(let error) = state else { return }
            reply.error = error
            done.signal()
        }
        connection.start(queue: .global())
        let head = "\(request) HTTP/1.1\r\nHost: \(host):\(port)\r\nConnection: close\r\n\r\n"
        connection.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
        read()
        guard done.wait(timeout: .now() + 15) == .success else { throw URLError(.timedOut) }
        if let error = reply.error, reply.data.isEmpty { throw error }
        return try XCTUnwrap(String(bytes: reply.data, encoding: .utf8))
    }
}
