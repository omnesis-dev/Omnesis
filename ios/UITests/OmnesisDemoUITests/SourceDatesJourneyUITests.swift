// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// How current a source is, as its page on the iPhone says it: what is wrong
/// with it, which watch it holds up, whether to wait for a silent phone, and
/// the date this iPhone reports for its own photos.
///
/// `scripts/run-mobile-journeys.sh ios` gives this class a gateway of its own,
/// put in place by `packages/collector/src/e2e/source-dates-stage.ts`. Answers
/// change that gateway for good, so each test keeps to a source of its own.
final class SourceDatesJourneyUITests: JourneyUITestCase {
    private static let mail = "example-mail:local"
    private static let callLog = "android-call-log:local"
    private static let appUsage = "android-app-usage:local"
    private static let photos = "photos:local"
    private static let silentPhone = "old phone"
    private static let question = "Is this device still in use?"
    private static let setAside = "Not waiting for this device"

    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUpWithError() throws {
        try super.setUpWithError()
        try launchPaired()
    }

    func test1AStoppedSourceSaysWhatIsWrongAndWhatItHoldsUp() throws {
        let status = try status(of: Self.mail)
        XCTAssertEqual(status.kinds, ["stopped", "holding-watches"])
        XCTAssertEqual(status.currency?.standard, "vouched")
        let vouched = try XCTUnwrap(status.currency?.vouchedThrough, "the gateway has no date for the mail")

        open(source: Self.mail)
        expect("It has stopped reporting")
        expect("newer data may be missing")
        photograph("mail-1-page")

        let done = app.buttons["Done"]
        retap(until: done, has: "exists == true", or: "See all 2 notices opened nothing") {
            press(app.buttons["See all 2 notices"], "See all 2 notices")
        }
        XCTAssertFalse(done.waitForNonExistence(timeout: 2), "the notices closed by themselves")
        expect("Holding up 1 watch")
        expect("“Tell me if Jamie has not confirmed” has passed a deadline")
        photograph("mail-2-notices")
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10), "Done left the notices open")

        openAbout()
        expect(try "Everything through \(shown(vouched))")
        // One read earned both dates, so the page gives only the stronger one.
        XCTAssertFalse(element(containing: "Last looked").exists, "the same moment is given twice")
        photograph("mail-3-about")
    }

    func test2TheOwnerKeepsWaitingForASilentPhone() throws {
        XCTAssertEqual(try silentPart(of: Self.callLog).kinds, ["quiet-device"])
        open(source: Self.callLog)
        expect(Self.question)
        expect("On \(Self.silentPhone)")
        photograph("call-log-1-question")

        press(app.buttons["1 warning for \(Self.silentPhone)"], "the warning beside the silent phone")
        let sheet = app.navigationBars[Self.silentPhone]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "the warning opened nothing")
        XCTAssertTrue(app.buttons["Stop waiting"].firstMatch.exists, "the question offers one answer only")
        photograph("call-log-2-answers")
        try answer("keep-waiting", labelled: "Keep waiting")

        XCTAssertTrue(sheet.waitForNonExistence(timeout: 30), "an answered question stayed open")
        XCTAssertTrue(element(containing: Self.question).waitForNonExistence(timeout: 30), "the question is still asked")
        // Waiting for the phone does not make it any less silent.
        expect("It has stopped reporting")
        photograph("call-log-3-still-waiting")
        XCTAssertEqual(try silentPart(of: Self.callLog).kinds, ["stopped"])
        XCTAssertNil(try silentPart(of: Self.callLog).currency?.setAside)
    }

    func test3ASilentPhoneIsSetAsideAndWaitedForAgain() throws {
        XCTAssertEqual(try silentPart(of: Self.appUsage).kinds, ["quiet-device"])
        open(source: Self.appUsage)
        expect(Self.question)
        try answer("stop-waiting", labelled: "Stop waiting")

        expect(Self.setAside)
        expect("It counts again as soon as it reports.")
        XCTAssertFalse(element(containing: Self.question).exists, "the question is asked beside its answer")
        photograph("app-usage-1-set-aside")
        XCTAssertEqual(try silentPart(of: Self.appUsage).kinds, ["set-aside"])
        XCTAssertEqual(try silentPart(of: Self.appUsage).currency?.setAside, true)

        openAbout()
        expect("Omnesis is not waiting for this device.")
        photograph("app-usage-2-about")
        app.navigationBars.buttons.firstMatch.tap()

        try answer("keep-waiting", labelled: "Wait for it again")
        XCTAssertTrue(element(containing: Self.setAside).waitForNonExistence(timeout: 30), "the phone is still set aside")
        expect("It has stopped reporting")
        XCTAssertFalse(element(containing: Self.question).exists, "the owner is asked again at once")
        photograph("app-usage-3-waiting-again")
        XCTAssertEqual(try silentPart(of: Self.appUsage).kinds, ["stopped"])
        XCTAssertNil(try silentPart(of: Self.appUsage).currency?.setAside)
    }

    func test4ThisPhoneReportsWhenItLastReadItsPhotos() throws {
        let started = Date()
        XCTAssertFalse(try gateway.hasSource(Self.photos), "Photos is already on")
        turnPhotosOn()

        let deadline = Date().addingTimeInterval(240)
        var checked: String?
        while checked == nil, Date() < deadline {
            Thread.sleep(forTimeInterval: 2)
            if try gateway.hasSource(Self.photos) { checked = try status(of: Self.photos).currency?.checkedThrough }
        }
        let reported = try XCTUnwrap(checked, "this iPhone never said that it had read its photos")
        XCTAssertGreaterThan(try date(reported), started.addingTimeInterval(-60), "the date is older than the reading")
        let currency = try status(of: Self.photos).currency
        XCTAssertEqual(currency?.standard, "read")
        XCTAssertNil(currency?.vouchedThrough, "photos cannot show that nothing is missing")
        XCTAssertEqual(try members(of: Self.photos), try [pairedDeviceId()], "another device reads these photos")

        app.navigationBars.buttons["Sources"].firstMatch.tap()
        openPage(of: Self.photos)
        photograph("photos-3-page")
        openAbout()
        expect("This source can be read, but it can’t prove that nothing is missing.")
        photograph("photos-4-about")
        // A later pass moves the date, on the gateway and here.
        let settled = Date().addingTimeInterval(60)
        var isShown = false
        while !isShown, Date() < settled {
            let latest = try XCTUnwrap(status(of: Self.photos).currency?.checkedThrough)
            isShown = try element(containing: "Last looked \(shown(latest))").waitForExistence(timeout: 5)
        }
        XCTAssertTrue(isShown, "the page does not show the date the gateway holds")
    }

    // MARK: - Steps

    private func open(source id: String) {
        openSources()
        openPage(of: id)
    }

    private func openPage(of id: String) {
        press(app.buttons["sources.row.\(id)"], "the row of \(id)")
        XCTAssertTrue(app.navigationBars["Sources"].waitForNonExistence(timeout: 30), "\(id) did not open")
    }

    private func openAbout() {
        press(app.buttons["About this source"], "About this source")
        expect("How far the data reaches")
    }

    /// The page and the open notice both offer the answers; only the one in front takes a tap.
    private func answer(_ decision: String, labelled label: String) throws {
        let buttons = app.buttons.matching(identifier: "source.waiting.\(decision)")
        XCTAssertTrue(buttons.firstMatch.waitForExistence(timeout: 30), "\(label) is not offered")
        reach(buttons.firstMatch)
        let button = try XCTUnwrap(buttons.allElementsBoundByIndex.last { $0.isHittable }, "\(label) cannot be pressed")
        XCTAssertEqual(button.label, label)
        button.tap()
    }

    /// Sources → Add a source → Sources this phone collects → Photos, with full access.
    private func turnPhotosOn() {
        openSources()
        press(app.buttons["sources.add"], "Add a source")
        press(app.buttons["addSource.phoneSources"], "Sources this phone collects")
        press(app.descendants(matching: .any)["phoneSetup.row.\(Self.photos)"].firstMatch, "the Photos row")
        press(app.buttons["Set up 1"], "Set up")
        press(app.buttons["Continue"], "Continue")
        // iOS asks once; an iPhone that already gave access goes straight on.
        let on = app.staticTexts["Photos are on"]
        let allow = springboard.buttons["Allow Full Access"]
        let deadline = Date().addingTimeInterval(60)
        while !on.exists, Date() < deadline {
            if allow.waitForExistence(timeout: 1) { allow.tap() }
        }
        XCTAssertTrue(on.exists, "Photos did not turn on")
        photograph("photos-1-on")
        press(app.buttons["Finish"], "Finish")
        expect("This iPhone is contributing")
        photograph("photos-2-contributing")
        let leave = app.buttons["Start asking"]
        press(leave, "the button that leaves phone setup")
        XCTAssertTrue(leave.waitForNonExistence(timeout: 30), "phone setup did not close")
    }

    // MARK: - What the gateway holds

    private struct Status: Decodable {
        struct Currency: Decodable {
            let standard: String
            let checkedThrough: String?
            let vouchedThrough: String?
            let setAside: Bool?
        }

        struct Notice: Decodable { let kind: String }

        let deviceId: String?
        let currency: Currency?
        let notices: [Notice]?
        let members: [Status]?

        var kinds: [String] {
            (notices ?? []).map(\.kind)
        }
    }

    private func status(of source: String) throws -> Status {
        let id = try XCTUnwrap(source.addingPercentEncoding(withAllowedCharacters: .alphanumerics))
        let answer = try gateway.read("/admin/sync/status/\(id)")
        return try JSONDecoder().decode(Status.self, from: JSONSerialization.data(withJSONObject: answer))
    }

    /// The silent phone's own part of a source.
    private func silentPart(of source: String) throws -> Status {
        let devices = try gateway.read("/admin/devices")["items"] as? [[String: Any]] ?? []
        let phone = devices.first { $0["name"] as? String == Self.silentPhone }?["id"] as? String
        let id = try XCTUnwrap(phone, "the gateway has no \(Self.silentPhone)")
        return try XCTUnwrap(status(of: source).members?.first { $0.deviceId == id }, "\(source) is not read by it")
    }

    private func members(of source: String) throws -> [String]? {
        let sources = try gateway.read("/admin/sources")["items"] as? [[String: Any]] ?? []
        return sources.first { $0["id"] as? String == source }?["members"] as? [String]
    }

    private func pairedDeviceId() throws -> String {
        let pairing = try XCTUnwrap(app.launchEnvironment["DEMO_PAIRING_JSON"])
        let fields = try JSONDecoder().decode([String: String].self, from: Data(pairing.utf8))
        return try XCTUnwrap(fields["deviceId"])
    }

    private func date(_ iso: String) throws -> Date {
        try Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    /// A date of the gateway as the app writes it.
    private func shown(_ iso: String) throws -> String {
        try date(iso).formatted(date: .abbreviated, time: .shortened)
    }
}
