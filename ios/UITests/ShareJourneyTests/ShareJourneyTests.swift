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

    private func openComposer(in sender: XCUIApplication, sample: String = "link") -> XCUIElement {
        let send = sender.buttons["Share sample " + sample]
        XCTAssertTrue(send.waitForExistence(timeout: 20))
        send.tap()
        // A busy simulator can take a long time to open the system chooser. Look for the
        // app only once its cells can be there, so a late chooser is not taken for a missing app.
        let chooser = sender.collectionViews["activityCollectionView"]
        XCTAssertTrue(chooser.waitForExistence(timeout: 60), sender.debugDescription)
        let choice = sender.descendants(matching: .any).matching(NSPredicate(format: "label == 'NotesQA'")).firstMatch
        if !choice.waitForExistence(timeout: 4) || !choice.isHittable {
            let more = sender.descendants(matching: .any).matching(NSPredicate(format: "label == 'More'")).firstMatch
            if more.waitForExistence(timeout: 3) {
                more.tap()
            } else {
                for _ in 0 ..< 3 where !choice.isHittable {
                    chooser.swipeLeft()
                }
            }
        }
        XCTAssertTrue(choice.waitForExistence(timeout: 15), sender.debugDescription)
        let field = sender.descendants(matching: .any)["share.annotation"]
        choice.tap()
        // The system can relayout its activity cells as a preview arrives.
        // Retry only a missed system tap while the chooser is still interactive.
        // Never resubmit a share or retry an action inside the extension.
        if !field.waitForExistence(timeout: 5), choice.exists, choice.isHittable, !field.exists {
            choice.tap()
        }
        XCTAssertTrue(field.waitForExistence(timeout: 20), sender.debugDescription)
        XCTAssertFalse(sender.buttons["Add context"].exists)
        let warning = sender.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Only the items shown'"))
        XCTAssertFalse(warning.firstMatch.exists, sender.debugDescription)
        return field
    }

    private func save(in sender: XCUIApplication) {
        let composer = sender.navigationBars["Save to Omnesis"]
        let save = composer.buttons["Save"]
        XCTAssertTrue(save.waitForExistence(timeout: 5), sender.debugDescription)
        save.tap()
        // A missed tap must still fail promptly. Never submit the share twice.
        XCTAssertTrue(save.waitForNonExistence(timeout: 20), sender.debugDescription)
        // Like the live sign-in journey, allow a busy simulator and gateway up to two minutes.
        // The annotation also disappears on “Queued”, so require the whole composer to close.
        XCTAssertTrue(composer.waitForNonExistence(timeout: 120), sender.debugDescription)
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
        let before = try history().compactMap { $0["id"] as? String }
        let sender = XCUIApplication()
        sender.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        sender.launch()
        let first = openComposer(in: sender, sample: "text")
        XCTAssertTrue(sender.descendants(matching: .any)["share.enrichment"].firstMatch.exists, sender.debugDescription)
        first.tap()
        first.typeText("Discarded sketch")
        sender.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(first.waitForNonExistence(timeout: 10))
        XCTAssertEqual(try history().compactMap { $0["id"] as? String }, before)

        let annotation = "Sketchbook exercise"
        let field = openComposer(in: sender)
        sender.descendants(matching: .any)["share.enrichment"].firstMatch.tap()
        let linkOnly = sender.buttons["Link only"].firstMatch
        XCTAssertTrue(linkOnly.waitForExistence(timeout: 5), sender.debugDescription)
        linkOnly.tap()
        field.tap()
        field.typeText(annotation)
        save(in: sender)
        let link = try await receipt(for: annotation)
        XCTAssertEqual(link["url"] as? String, "https://example.invalid/simulator-share")
        XCTAssertEqual(link["status"] as? String, "ready")
        XCTAssertNil(link["fetchedAt"])

        let document = openComposer(in: sender, sample: "PDF")
        document.tap()
        document.typeText("Workshop notes")
        save(in: sender)
        let pdf = try await receipt(for: "Workshop notes")
        XCTAssertEqual(pdf["mimeType"] as? String, "application/pdf")
        XCTAssertTrue((pdf["text"] as? String)?.contains("Ultramarinepalette") == true)
        XCTAssertEqual(pdf["hasOriginal"] as? Bool, false)

        let photo = openComposer(in: sender, sample: "image")
        XCTAssertFalse(sender.buttons["Rotate or redact"].exists)
        XCTAssertFalse(sender.buttons["Read QR code as text"].exists)
        XCTAssertFalse(sender.switches["Keep original on gateway"].exists)
        photo.tap()
        photo.typeText("Paint sample")
        save(in: sender)
        let image = try await receipt(for: "Paint sample")
        XCTAssertEqual(image["mimeType"] as? String, "image/jpeg")
        XCTAssertEqual(image["hasOriginal"] as? Bool, false)
    }
}
