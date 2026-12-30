// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The words the app writes around an item: the byline, the reply link and
/// what VoiceOver reads for a row.
final class DocumentItemWordingTests: XCTestCase {
    private let maya = ItemizedBody.maya
    private let owner = ItemizedBody.owner
    private let english = Locale(identifier: "en_US")
    private let utc = TimeZone(identifier: "UTC") ?? .gmt

    private func wording(noun: String? = "message", showsDay: Bool = false, timeZone: TimeZone? = nil) -> DocumentItemWording {
        DocumentItemWording(noun: noun, showsDay: showsDay, locale: english, timeZone: timeZone ?? utc)
    }

    /// 08:16 UTC on 14 March 2026.
    private let instant = ItemizedBody.dayStart.addingTimeInterval(496 * 60)

    // MARK: - Noun

    func testAnEarlierItemIsCalledWhatItsSourceCallsIt() {
        XCTAssertEqual(wording(noun: "message").replyToEarlier, "In reply to an earlier message")
        XCTAssertEqual(wording(noun: "call").replyToEarlier, "In reply to an earlier call")
        XCTAssertEqual(wording(noun: "voicemail").replyToEarlier, "In reply to an earlier voicemail")
        XCTAssertEqual(wording(noun: "turn").replyToEarlier, "In reply to an earlier turn")
        XCTAssertEqual(wording(noun: "comment").replyToEarlier, "In reply to an earlier comment")
        XCTAssertEqual(wording(noun: "entry").replyToEarlier, "In reply to an earlier entry")
        XCTAssertEqual(wording(noun: "call").replyToEarlier(in: "Calls"), "In reply to an earlier call in Calls")
    }

    /// A word without a sentence of its own would stand untranslated in the
    /// reader's language, so it reads as an entry, like no word at all.
    func testAMissingOrUnknownNounReadsAsAnEntry() {
        for noun in [nil, "", "note", "voice memo", "Message", "コメント"] {
            XCTAssertEqual(wording(noun: noun).replyToEarlier, "In reply to an earlier entry")
            XCTAssertEqual(wording(noun: noun).replyToEarlier(in: "Crew"), "In reply to an earlier entry in Crew")
        }
    }

    // MARK: - Byline

    func testAuthorsAreNamedAsResolvedAndTheOwnerIsYou() {
        let words = wording()
        XCTAssertEqual(words.authorName(maya), "Maya")
        XCTAssertEqual(words.authorName(DocumentItemAuthor(personName: "David Lin")), "David Lin")
        XCTAssertEqual(words.authorName(DocumentItemAuthor(name: "Sarah Mendez")), "Sarah Mendez")
        XCTAssertEqual(words.authorName(owner), "You")
        XCTAssertEqual(words.authorName(DocumentItemAuthor(name: "Studio assistant", isAgent: true)), "Studio assistant")
        XCTAssertEqual(words.authorName(DocumentItemAuthor(isAgent: true)), "Agent")
        XCTAssertNil(words.authorName(DocumentItemAuthor()))
        XCTAssertNil(words.authorName(nil))
        let flagged = DocumentItem(id: "a", at: instant, start: 0, end: 1, flags: [.fromSelf])
        XCTAssertEqual(words.authorName(of: flagged), "You")
    }

    func testTimesAreOnTheReadersClockWhateverTheSourceWrote() throws {
        let tokyo = try XCTUnwrap(TimeZone(identifier: "Asia/Tokyo"))
        let losAngeles = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        XCTAssertEqual(digits(wording().time(instant)), "816")
        XCTAssertEqual(digits(wording(timeZone: tokyo).time(instant)), "516")
        XCTAssertEqual(digits(wording(timeZone: losAngeles).time(instant)), "116")
        XCTAssertTrue(wording(timeZone: tokyo).time(instant).contains("PM"))
    }

    func testTheDateIsWrittenOnlyWhenTheDocumentSpansDays() throws {
        let losAngeles = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        XCTAssertFalse(wording().time(instant).contains("Mar"))
        XCTAssertTrue(wording(showsDay: true).time(instant).contains("Mar 14"))
        // 01:16 UTC is still the day before on the west coast.
        let early = ItemizedBody.dayStart.addingTimeInterval(76 * 60)
        XCTAssertTrue(wording(showsDay: true, timeZone: losAngeles).time(early).contains("Mar 13"))
    }

    func testTimesFollowTheLocale() {
        let italian = DocumentItemWording(noun: nil, showsDay: false, locale: Locale(identifier: "it_IT"), timeZone: utc)
        XCTAssertEqual(italian.time(instant.addingTimeInterval(12 * 3600)), "20:16")
    }

    private func digits(_ text: String) -> String {
        text.filter(\.isNumber)
    }

    // MARK: - Reply link

    private let plain = DocumentItem(id: "r", at: ItemizedBody.dayStart, start: 0, end: 1)
    private let toOwner = DocumentItem(id: "r", at: ItemizedBody.dayStart, start: 0, end: 1, flags: [.repliesToSelf])

    private func here(_ author: DocumentItemAuthor?, _ authorName: String?) -> DocumentBodyLayout.Reply {
        .here(anchor: "a", author: author, authorName: authorName, excerpt: nil)
    }

    func testAReplyHereNamesTheParentAuthorOrTheNoun() {
        let words = wording()
        XCTAssertEqual(words.replyTitle(here(maya, "M"), from: plain), "In reply to Maya")
        XCTAssertEqual(words.replyTitle(here(owner, "Jamie"), from: plain), "In reply to you")
        XCTAssertEqual(words.replyTitle(here(maya, nil), from: toOwner), "In reply to you")
        XCTAssertEqual(words.replyTitle(here(nil, "Sarah"), from: plain), "In reply to Sarah")
        XCTAssertEqual(words.replyTitle(here(DocumentItemAuthor(), ""), from: plain), "In reply to an earlier message")
        XCTAssertEqual(wording(noun: "call").replyTitle(here(nil, nil), from: plain), "In reply to an earlier call")
        XCTAssertEqual(wording(noun: nil).replyTitle(here(nil, nil), from: plain), "In reply to an earlier entry")
    }

    func testAReplyElsewhereNamesTheAuthorAndTheDocument() {
        let words = wording()
        let titled = DocumentRoute(documentId: "d", itemId: "i", title: "Crew — 2026-03-14")
        let untitled = DocumentRoute(documentId: "d", itemId: "i", title: "")
        XCTAssertEqual(
            words.replyTitle(.elsewhere(route: titled, authorName: "David Lin"), from: plain),
            "In reply to David Lin in Crew — 2026-03-14"
        )
        XCTAssertEqual(
            words.replyTitle(.elsewhere(route: titled, authorName: nil), from: plain),
            "In reply to an earlier message in Crew — 2026-03-14"
        )
        XCTAssertEqual(
            words.replyTitle(.elsewhere(route: titled, authorName: "Jamie"), from: toOwner),
            "In reply to you in Crew — 2026-03-14"
        )
        XCTAssertEqual(words.replyTitle(.elsewhere(route: untitled, authorName: "David Lin"), from: plain), "In reply to David Lin")
        XCTAssertEqual(words.replyTitle(.elsewhere(route: untitled, authorName: nil), from: toOwner), "In reply to you")
        XCTAssertEqual(
            wording(noun: "comment").replyTitle(.elsewhere(route: DocumentRoute(documentId: "d"), authorName: nil), from: plain),
            "In reply to an earlier comment"
        )
    }

    func testAReplyToSomethingGoneSaysSoWithTheNoun() {
        XCTAssertEqual(wording().replyTitle(.unavailable, from: plain), "In reply to an earlier message · Not available here")
        XCTAssertEqual(wording(noun: nil).replyTitle(.unavailable, from: plain), "In reply to an earlier entry · Not available here")
    }

    // MARK: - The edit marker

    func testTheAppMarksAnEditOnlyWhenTheSourceWroteNothingAfterTheWords() throws {
        let body = ItemizedBody()
        body.item("bare", lead: "Maya: ", words: "a", flags: [.edited], author: maya)
            .text("\n")
            .item("written", lead: "Maya: ", words: "b", trail: " _(edited)_", flags: [.edited], author: maya)
            .text("\n")
            .item("reactions", lead: "Maya: ", words: "c", trail: " [👍 2]", flags: [.edited], author: maya)
            .text("\n")
            .item("blank-trail", lead: "Maya: ", words: "d", trail: " \n", flags: [.edited], author: maya)
            .text("\n")
            .item("unedited", lead: "Maya: ", words: "e", author: maya)
            .text("\n")
            .item("whole", lead: "**08:41** Maya: [Image: plot.jpg]", flags: [.edited], author: maya)
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map(wording().marksEdited), [true, false, false, true, false, false])
    }

    // MARK: - VoiceOver

    func testARowReadsAuthorTimeAndWordsThenMarkers() throws {
        let body = ItemizedBody()
        body.item(
            "m1",
            minute: 496,
            lead: "> quoted\n**08:16** Maya: ",
            words: "See you *there* at [the gate](https://example.com)",
            trail: " _(edited)_ [👍 2]",
            flags: [.edited, .mentionsSelf],
            author: maya
        )
        .text("\n")
        .item("m2", minute: 497, lead: "**08:17 · You**\n\n```\n", words: "- [ ] *literal*", trail: "\n```", author: owner)
        .text("\n")
        .item("m3", minute: 498, lead: "**08:18** _David Lin joined_", flags: [.system])
        .text("\n")
        .item(
            "m4",
            minute: 499,
            lead: "**08:19** Bot: ",
            words: "ありがとう 🙏🏽 شكرا",
            flags: [.automated],
            author: DocumentItemAuthor(isAgent: true)
        )
        let blocks = try XCTUnwrap(body.layout).blocks
        let labels = blocks.map { wording().accessibilityLabel(for: $0) }
        XCTAssertEqual(
            labels[0],
            "Maya, \(wording().time(instant)), See you there at the gate, Mentions you, (edited) [👍 2]"
        )
        XCTAssertEqual(labels[1], "You, \(wording().time(instant.addingTimeInterval(60))), - [ ] *literal*")
        XCTAssertEqual(labels[2], "\(wording().time(instant.addingTimeInterval(120))), 08:18 David Lin joined")
        XCTAssertEqual(labels[3], "Agent, \(wording().time(instant.addingTimeInterval(180))), ありがとう 🙏🏽 شكرا, Automated")
    }

    func testAVoiceNoteIsAnnouncedBeforeItsWords() throws {
        let items = [
            DocumentItem(id: "typed", at: instant, start: 0, end: 5, textRange: 0 ..< 5, author: maya),
            DocumentItem(id: "spoken", at: instant, start: 6, end: 11, textRange: 6 ..< 11, isTranscribed: true, author: maya),
        ]
        let layout = try XCTUnwrap(DocumentBodyLayout.make(content: "Hello there", items: items))
        XCTAssertEqual(layout.blocks.map { wording().accessibilityLabel(for: $0) }, [
            "Maya, \(wording().time(instant)), Hello",
            "Maya, \(wording().time(instant)), Voice note, there",
        ])
    }

    func testSpokenTextDropsMarkupAndKeepsWhatDoesNotParse() {
        XCTAssertEqual(DocumentItemWording.spoken("**08:02** _joined_ `code`"), "08:02 joined code")
        XCTAssertEqual(DocumentItemWording.spoken("first\nsecond"), "first\nsecond")
        XCTAssertEqual(DocumentItemWording.spoken(""), "")
    }
}
