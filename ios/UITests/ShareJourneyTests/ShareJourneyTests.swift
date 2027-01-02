// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

@MainActor
final class ShareJourneyTests: XCTestCase {
    private struct Config: Decodable {
        let gatewayURL: URL
        let apiToken: String
        let tlsFingerprint: String
        let deviceId: String
    }

    private struct StoppedAtFailedStep: Error {}

    /// An async test keeps running after a failed assertion, but XCUITest performs no further
    /// taps or typing, so each later screen step would fail on something that never happened and
    /// leave misleading evidence (#2355). A failed screen check ends the test instead.
    private func require(
        _ condition: Bool,
        _ sender: XCUIApplication? = nil,
        file: StaticString = #filePath,
        line: UInt = #line
    ) throws {
        guard condition else {
            XCTFail(sender?.debugDescription ?? "", file: file, line: line)
            throw StoppedAtFailedStep()
        }
    }

    /// How XCUITest begins the notice it records when a busy simulator does not answer one
    /// accessibility query in time, whether the query timed out or the app's main thread stayed
    /// busy for 30 s.
    private nonisolated static let slowQuery = "Failed to get matching snapshots:"
    /// The two forms of that notice seen on hosted runners.
    private static let slowQueries = [
        slowQuery + " Timed out while evaluating UI query.",
        slowQuery + " Unable to perform work on main run loop, process main thread busy for 30.0s",
    ]
    private nonisolated(unsafe) var waiting = false

    /// XCUITest records a slow query as a failure of its own even inside a wait that goes on to
    /// succeed, and after any failure it sends no further taps, so every later step fails on a tap
    /// that never happened (#2355). Inside `appears` and `disappears` the wait's own result is the
    /// check, so that notice is logged and dropped there; everywhere else it still fails the test.
    override nonisolated func record(_ issue: XCTIssue) {
        if waiting, issue.compactDescription.hasPrefix(Self.slowQuery) {
            print("ShareJourneyTests: ignored during a wait: \(issue.compactDescription)")
            return
        }
        super.record(issue)
    }

    private func whileWaiting(_ wait: () -> Bool) -> Bool {
        waiting = true
        defer { waiting = false }
        return wait()
    }

    private func appears(_ element: XCUIElement, within timeout: TimeInterval) -> Bool {
        whileWaiting { element.waitForExistence(timeout: timeout) }
    }

    private func disappears(_ element: XCUIElement, within timeout: TimeInterval) -> Bool {
        whileWaiting { element.waitForNonExistence(timeout: timeout) }
    }

    /// Taps the composer's note field until it holds the keyboard focus, then types `text`. On a
    /// loaded runner the field can still be without the keyboard when the tap returns, and typing
    /// then fails (#2355).
    private func enter(_ text: String, into field: XCUIElement, in sender: XCUIApplication) throws {
        let focused = whileWaiting {
            retap(until: field, has: "hasKeyboardFocus == true", or: "the note field never took the keyboard focus") {
                field.tap()
            }
        }
        try require(focused, sender)
        field.typeText(text)
    }

    private func openComposer(in sender: XCUIApplication, sample: String = "link") throws -> XCUIElement {
        let send = sender.buttons["Share sample " + sample]
        try require(appears(send, within: 20))
        send.tap()
        // A busy simulator can take a long time to open the system chooser. Look for the
        // app only once its cells can be there, so a late chooser is not taken for a missing app.
        let chooser = sender.collectionViews["activityCollectionView"]
        try require(appears(chooser, within: 60), sender)
        let choice = sender.descendants(matching: .any).matching(NSPredicate(format: "label == 'NotesQA'")).firstMatch
        if !appears(choice, within: 4) || !choice.isHittable {
            let more = sender.descendants(matching: .any).matching(NSPredicate(format: "label == 'More'")).firstMatch
            if appears(more, within: 3) {
                more.tap()
            } else {
                for _ in 0 ..< 3 where !choice.isHittable {
                    chooser.swipeLeft()
                }
            }
        }
        try require(appears(choice, within: 15), sender)
        let field = sender.descendants(matching: .any)["share.annotation"]
        choice.tap()
        // The system can relayout its activity cells as a preview arrives.
        // Retry only a missed system tap while the chooser is still interactive.
        // Never resubmit a share or retry an action inside the extension.
        if !appears(field, within: 5), choice.exists, choice.isHittable, !field.exists {
            choice.tap()
        }
        // On a loaded hosted runner the system has taken half a minute to a minute after a
        // delivered tap to start the extension and give it its first turn on the main thread,
        // while the extension's own part stayed under half a second (#2355). Like the chooser
        // and the save, allow for that.
        try require(appears(field, within: 90), sender)
        try require(!sender.buttons["Add context"].exists, sender)
        let warning = sender.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Only the items shown'"))
        try require(!warning.firstMatch.exists, sender)
        return field
    }

    private func save(in sender: XCUIApplication, gateway: JourneyGateway) throws {
        let composer = sender.navigationBars["Save to Omnesis"]
        let save = composer.buttons["Save"]
        try require(appears(save, within: 5), sender)
        save.tap()
        // A missed tap must still fail promptly. Never submit the share twice.
        try require(disappears(save, within: 20), sender)
        // Like the live sign-in journey, allow a busy simulator and gateway up to two minutes.
        // The annotation also disappears on “Queued”, so require the whole composer to close.
        let closed = disappears(composer, within: 120)
        // A save that never returned, or ended queued after a timeout, left nothing in the
        // gateway's log (#2355). Whether this process reaches the gateway now tells a stalled
        // simulator network from a stuck extension.
        if !closed { gateway.logTransport() }
        try require(closed, sender)
    }

    /// Records each form of the slow-query notice inside a wait, as a busy simulator does, then
    /// requires the next tap to be sent and to open the chooser. Without the tolerance the test
    /// fails there.
    func testASlowQueryDuringAWaitLeavesLaterTapsWorking() throws {
        continueAfterFailure = false
        let sender = XCUIApplication()
        sender.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        sender.launch()
        let send = sender.buttons["Share sample text"]
        let shown = whileWaiting {
            for notice in Self.slowQueries {
                record(XCTIssue(type: .system, compactDescription: notice))
            }
            return send.waitForExistence(timeout: 20)
        }
        try require(shown, sender)
        send.tap()
        try require(appears(sender.collectionViews["activityCollectionView"], within: 60), sender)
    }

    func testShareFromAnotherApp() async throws {
        continueAfterFailure = false
        let config = try JSONDecoder().decode(Config.self, from: Data(contentsOf: URL(fileURLWithPath: "/tmp/omnesis-ios-e2e-config.json")))
        guard config.gatewayURL.host == "localhost" else { throw JourneyGatewayError.missingConfiguration }
        let gateway = JourneyGateway(url: config.gatewayURL, token: config.apiToken, fingerprint: config.tlsFingerprint.lowercased())
        func history() throws -> [[String: Any]] {
            try XCTUnwrap(gateway.read("/notes/history")["entries"] as? [[String: Any]])
        }
        func receipt(for annotation: String) async throws -> [String: Any] {
            let notes = try history().filter { $0["text"] as? String == annotation }
            XCTAssertEqual(notes.count, 1)
            let note = try XCTUnwrap(notes.first)
            XCTAssertEqual(note["surface"] as? String, "ios-share")
            XCTAssertEqual(note["deviceId"] as? String, config.deviceId)
            let id = try XCTUnwrap(note["id"] as? String)
            let path = "/notes/share/" + id
            var receipt = try gateway.read(path)
            for _ in 0 ..< 120 where receipt["status"] as? String == "pending" {
                try await Task.sleep(for: .milliseconds(250))
                receipt = try gateway.read(path)
            }
            XCTAssertNotEqual(receipt["status"] as? String, "pending")
            let items = try XCTUnwrap(receipt["items"] as? [[String: Any]])
            XCTAssertEqual(items.count, 1)
            return try XCTUnwrap(items.first)
        }
        // This runner process is new, and on a loaded host its first connection has waited
        // minutes to open while the gateway was answering (#2355).
        try gateway.waitForTransport()
        let before = try history().compactMap { $0["id"] as? String }
        let sender = XCUIApplication()
        sender.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        sender.launch()
        let first = try openComposer(in: sender, sample: "text")
        try require(sender.descendants(matching: .any)["share.enrichment"].firstMatch.exists, sender)
        try enter("Discarded sketch", into: first, in: sender)
        sender.buttons["Cancel"].firstMatch.tap()
        try require(disappears(first, within: 10), sender)
        XCTAssertEqual(try history().compactMap { $0["id"] as? String }, before)

        let annotation = "Sketchbook exercise"
        let field = try openComposer(in: sender)
        sender.descendants(matching: .any)["share.enrichment"].firstMatch.tap()
        let linkOnly = sender.buttons["Link only"].firstMatch
        try require(appears(linkOnly, within: 5), sender)
        linkOnly.tap()
        try enter(annotation, into: field, in: sender)
        try save(in: sender, gateway: gateway)
        let link = try await receipt(for: annotation)
        XCTAssertEqual(link["url"] as? String, "https://example.invalid/simulator-share")
        XCTAssertEqual(link["status"] as? String, "ready")
        XCTAssertNil(link["fetchedAt"])

        let document = try openComposer(in: sender, sample: "PDF")
        try enter("Workshop notes", into: document, in: sender)
        try save(in: sender, gateway: gateway)
        let pdf = try await receipt(for: "Workshop notes")
        XCTAssertEqual(pdf["mimeType"] as? String, "application/pdf")
        XCTAssertTrue((pdf["text"] as? String)?.contains("Ultramarinepalette") == true)
        XCTAssertEqual(pdf["hasOriginal"] as? Bool, false)

        let photo = try openComposer(in: sender, sample: "image")
        try require(!sender.buttons["Rotate or redact"].exists, sender)
        try require(!sender.buttons["Read QR code as text"].exists, sender)
        try require(!sender.switches["Keep original on gateway"].exists, sender)
        try enter("Paint sample", into: photo, in: sender)
        try save(in: sender, gateway: gateway)
        let image = try await receipt(for: "Paint sample")
        XCTAssertEqual(image["mimeType"] as? String, "image/jpeg")
        XCTAssertEqual(image["hasOriginal"] as? Bool, false)
    }
}
