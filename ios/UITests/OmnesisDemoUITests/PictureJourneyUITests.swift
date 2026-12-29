// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// Pictures on the iPhone, from a gateway that does nothing with them to one
/// that finds, describes and cites them, then back to off.
///
/// `scripts/run-mobile-journeys.sh ios` gives this class a gateway of its own,
/// with the invented pictures and scripted models of
/// `packages/collector/src/e2e/picture-stage.ts`. The tests are one journey:
/// they run in the order of their names, and each starts where the last one
/// left the gateway.
final class PictureJourneyUITests: JourneyUITestCase {
    private var stage: PictureStage!

    private static let album = "Example Album"
    private static let scans = "Example Scans"
    private static let question = "Is there a photo of a bicycle?"
    private static let answer = "This photo may show it."

    override func setUpWithError() throws {
        try super.setUpWithError()
        stage = try XCTUnwrap(gateway.pictures, "this gateway holds no pictures")
        try launchPaired()
    }

    func test1ImageSearchAsksBeforePicturesLeaveTheGateway() throws {
        try stage.holdEmbedding(true)
        openModel("image-embedder")
        expect("3 small copies kept. Choose a model to search them.")

        open(provider: "far-pictures")
        // Its name does not say that it reads pictures, so the page does not list it.
        let named = app.textFields["Model id"]
        press(named, "the field for a model's id")
        named.typeText("scripted-pictures\n")
        press(useThisModel, "Use this model")
        let question = app.alerts["Send small copies of your pictures to \(stage.recipient)?"]
        XCTAssertTrue(question.waitForExistence(timeout: 30), "nothing was asked before pictures leave")
        question.buttons["Cancel"].tap()
        XCTAssertTrue(question.waitForNonExistence(timeout: 10), "Cancel left the question up")
        XCTAssertEqual(named.value as? String, "scripted-pictures", "Cancel left the provider's page")

        press(useThisModel, "Use this model")
        XCTAssertTrue(question.waitForExistence(timeout: 30), "the second press asked nothing")
        question.buttons["Send copies and use"].tap()
        expect("3 pictures waiting")
        expect("0 of 3 done")
        try stage.holdEmbedding(false)
        expectAll("3 pictures searchable on your gateway, from all sources")
    }

    func test2DescriptionsCountUpAndTheOneThatFailedIsTriedAgain() throws {
        try stage.describe(1)
        openModel("image-captioner")
        open(provider: "vision")
        press(app.buttons["scripted-vision"].firstMatch, "the describing model")
        expect("Use scripted-vision for image descriptions?")
        let existing = app.switches["Describe the 3 existing pictures too"]
        XCTAssertTrue(existing.waitForExistence(timeout: 10), "the pictures already kept are not offered")
        XCTAssertEqual(existing.value as? String, "1", "they are left out unless asked for")
        useThisModel.tap()

        expect("2 pictures waiting")
        expect("1 of 3 done")
        try stage.describe()
        expect("The model could not describe 1 picture.", within: 60)
        expectAll("2 pictures described")
        let retry = app.buttons["models.retryFailedDescriptions"]
        press(retry, "Try these again")
        expectAll("3 pictures described")
        XCTAssertTrue(retry.waitForNonExistence(timeout: 10), "Try these again stayed after nothing was left to try")

        try stage.describe(1)
        let again = app.buttons["models.describeAgain"]
        press(again, "Describe all again")
        let question = app.alerts["Describe all pictures again?"]
        XCTAssertTrue(question.waitForExistence(timeout: 10), "describing everything again asked nothing")
        question.buttons["Cancel"].tap()
        XCTAssertTrue(question.waitForNonExistence(timeout: 10), "Cancel left the question up")
        XCTAssertFalse(element(containing: "pictures waiting").exists, "Cancel described everything again")
        press(again, "Describe all again")
        question.buttons["Describe again"].tap()
        expect("2 pictures waiting")
        expect("1 of 3 done")
        expect("Each picture keeps its earlier description until the new one is written.")
        try stage.describe()
        expectAll("3 pictures described")
    }

    func test3OlderPicturesAreIncludedStoppedAndTriedAgain() {
        openModel("image-captioner")
        press(app.buttons["Include older pictures, \(Self.album)"], "Include older pictures")
        expect("1 picture checked, 1 added")
        press(app.buttons["Stop, \(Self.album)"], "Stop")
        expectAll("4 pictures described")
        press(app.buttons["Include older pictures, \(Self.album)"], "Include older pictures after a stop")
        expect("1 picture could not be fetched.")
        expect("Done. 1 picture added.")
        press(app.buttons["Try again, \(Self.album)"], "Try again")
        expectAll("6 pictures described")
        XCTAssertFalse(app.buttons["Try again, \(Self.album)"].exists, "a source with nothing left offers another try")

        let include = app.buttons["Include older pictures, \(Self.scans)"]
        press(include, "Include older pictures of a source read whole")
        let question = app.alerts["Read all of \(Self.scans) again?"]
        XCTAssertTrue(question.waitForExistence(timeout: 10), "a whole source was read without asking")
        question.buttons["Cancel"].tap()
        XCTAssertTrue(question.waitForNonExistence(timeout: 10), "Cancel left the question up")
        XCTAssertFalse(element(containing: "Waiting to start").exists, "Cancel started the reading")
        press(include, "Include older pictures of a source read whole")
        question.buttons["Read again"].tap()
        expect("Waiting to start")
        expect("This source is read in one go and can't be stopped.")
        XCTAssertFalse(app.buttons["Stop, \(Self.scans)"].exists, "a source read whole offers a Stop")
    }

    func test4ASourcesPDFsAloneAreReadFailAreTriedAgainAndStopped() throws {
        open(source: Self.album)
        press(app.buttons["Resync"].firstMatch, "Resync")
        press(app.buttons["Only PDFs"].firstMatch, "Only PDFs")
        // The page's own row of that name lies under the sheet.
        let confirm = app.buttons.matching(NSPredicate(format: "label == 'Resync'")).allElementsBoundByIndex.last { $0.isHittable }
        try XCTUnwrap(confirm, "the sheet has no Resync button").tap()

        expect("It stopped before the end: The album service stopped answering.")
        expect("The PDFs already fetched are kept.")
        press(app.buttons["Try “Only PDFs” again for \(Self.album)"], "Try again")
        expect("4 checked, 2 added")
        let stop = app.buttons["Stop “Only PDFs” for \(Self.album)"]
        press(stop, "Stop")
        XCTAssertTrue(stop.waitForNonExistence(timeout: 30), "a stopped reading stayed on the page")
        XCTAssertFalse(element(containing: "4 checked, 2 added").exists)
    }

    func test5ASourceReadWholeSaysSoOnItsPage() {
        open(source: Self.scans)
        expect("Reading everything again for pictures")
        expect("This source is read in one go and can't be stopped.")
        XCTAssertFalse(app.buttons["source.contentPass.pictures.button"].exists, "a source read whole offers a Stop")
    }

    func test6APictureIsFoundOpenedAndCitedInAnAnswer() throws {
        search(for: "spoked wheels")
        let result = searchResult(titled: "IMG_3002")
        tap(result, "the picture whose description holds the words")
        XCTAssertTrue(result.waitForNonExistence(timeout: 30), "the picture did not open")
        expect("Two spoked wheels lean against a brick wall.")
        expect("Written by AI (scripted-vision). It can be wrong.")

        try gateway.deleteAllConversations()
        try launchPaired()
        let composer = app.textFields["agentComposer"]
        focus(composer)
        composer.typeText(Self.question)
        send(from: composer)
        expect(Self.answer, within: 60)
        // The timeline of what the answer rests on slides in from the edge.
        let more = app.buttons["image-description.expand"]
        retap(until: more, has: "exists == true", or: "the citation shows no description that can be unfolded") {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.985, dy: 0.5))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)))
        }
        XCTAssertEqual(more.label, "Show more")
        retap(until: more, has: "label == 'Show less'", or: "Show more did not unfold the description") { more.tap() }
        retap(until: more, has: "label == 'Show more'", or: "Show less did not fold the description") { more.tap() }
    }

    func test7BothModelsAreTurnedOff() {
        openModel("image-captioner")
        press(app.buttons["Clear assignment"], "Clear assignment")
        XCTAssertTrue(app.buttons["Clear assignment"].waitForNonExistence(timeout: 30), "descriptions stayed on")
        XCTAssertFalse(app.buttons["models.describeAgain"].exists, "a gateway that describes nothing offers to do it again")
        // Clearing closes the page.
        XCTAssertTrue(app.buttons["Done"].waitForNonExistence(timeout: 10), "the page of a cleared model stayed open")
        choose("image-embedder")
        press(app.buttons["Clear assignment"], "Clear assignment")
        XCTAssertTrue(app.buttons["Done"].waitForNonExistence(timeout: 30), "image search stayed on")
        choose("image-embedder")
        expect("6 small copies kept. Choose a model to search them.")
    }

    // MARK: - Steps

    /// Settings → Models → the page of one role.
    private func openModel(_ role: String) {
        openSettings()
        let models = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Models'")).firstMatch
        press(models, "the Models row")
        choose(role)
    }

    private func choose(_ role: String) {
        let row = app.buttons["models.\(role)"]
        press(row, "the \(role) row")
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 30), "the \(role) row opened nothing")
    }

    /// The one that can be pressed: a provider's page keeps its own, off until an
    /// id is typed, under the question about a listed model.
    private var useThisModel: XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == 'Use this model' AND enabled == true")).firstMatch
    }

    private func open(provider: String) {
        press(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", provider)).firstMatch, "the provider \(provider)")
    }

    /// Menu → Sources → the page of one source.
    private func open(source: String) {
        let sources = app.buttons["menu.sources"]
        openMenu(until: sources)
        retap(until: sources, has: "enabled == false", or: "tapping Sources never left the menu") { sources.tap() }
        press(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", source)).firstMatch, "the row of \(source)")
        XCTAssertTrue(app.navigationBars[source].waitForExistence(timeout: 30), "\(source) did not open")
    }

    /// Waits for `element`, scrolls to it when it is off the screen, and taps it.
    /// A form builds only the rows near the screen, so one far below does not
    /// exist until then.
    private func press(_ element: XCUIElement, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        reach(element)
        XCTAssertTrue(element.exists, "\(what) never appeared", file: file, line: line)
        // The rows of the models page are off while a change is being saved.
        XCTAssertTrue(element.wait(for: \.isEnabled, toEqual: true, timeout: 30), "\(what) cannot be pressed", file: file, line: line)
        element.tap()
    }

    private func expect(_ text: String, within timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) {
        let shown = element(containing: text)
        if !shown.waitForExistence(timeout: timeout / 2) { reach(shown) }
        XCTAssertTrue(shown.waitForExistence(timeout: timeout / 2), "“\(text)” is nowhere on the page", file: file, line: line)
    }

    /// The headline once nothing is left to do: "3 pictures described", never "13 pictures described".
    private func expectAll(_ headline: String, file: StaticString = #filePath, line: UInt = #line) {
        let shown = app.staticTexts[headline]
        if !shown.waitForExistence(timeout: 15) { reach(shown) }
        XCTAssertTrue(shown.waitForExistence(timeout: 15), "“\(headline)” is nowhere on the page", file: file, line: line)
    }

    private func reach(_ element: XCUIElement) {
        if element.waitForExistence(timeout: 5), element.isHittable { return }
        for scroll in [{ self.app.swipeUp() }, { self.app.swipeDown() }] {
            for _ in 0 ..< 5 {
                scroll()
                if element.exists, element.isHittable { return }
            }
        }
    }
}
