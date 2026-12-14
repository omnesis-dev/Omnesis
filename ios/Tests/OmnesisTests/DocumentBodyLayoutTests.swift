// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Writes a body and the items describing it together, counting offsets in
/// UTF-16 code units as the gateway does.
final class ItemizedBody {
    private(set) var content = ""
    private(set) var items: [DocumentItem] = []

    static let dayStart = Date(timeIntervalSince1970: 1_773_446_400)
    static let maya = DocumentItemAuthor(name: "Maya", personId: "p-1", personName: "Maya Reeves")
    static let owner = DocumentItemAuthor(name: "Jamie", isSelf: true)

    private var offset: Int {
        content.utf16.count
    }

    @discardableResult
    func text(_ text: String) -> ItemizedBody {
        content += text
        return self
    }

    @discardableResult
    func item(
        _ id: String,
        minute: Int = 0,
        lead: String = "",
        words: String? = nil,
        trail: String = "",
        flags: Set<DocumentItemFlag> = [],
        author: DocumentItemAuthor? = nil,
        parent: DocumentItemParent? = nil
    )
        -> ItemizedBody {
        let start = offset
        content += lead
        var textRange: Range<Int>?
        if let words {
            let textStart = offset
            content += words
            textRange = textStart ..< offset
        }
        content += trail
        items.append(DocumentItem(
            id: id,
            at: Self.dayStart.addingTimeInterval(TimeInterval(minute * 60)),
            start: start,
            end: offset,
            textRange: textRange,
            flags: flags,
            author: author,
            parent: parent
        ))
        return self
    }

    var layout: DocumentBodyLayout? {
        DocumentBodyLayout.make(content: content, items: items, calendar: Self.utc)
    }

    static var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .gmt
        return calendar
    }
}

extension DocumentBodyLayout {
    var blocks: [ItemBlock] {
        segments.compactMap { if case .item(let block) = $0 { block } else { nil } }
    }

    var texts: [String] {
        segments.compactMap { if case .text(_, let markdown) = $0 { markdown } else { nil } }
    }
}

extension DocumentBodyLayout.ItemBlock {
    var words: String? {
        if case .words(let words, _, _) = content { words } else { nil }
    }

    var trail: [String]? {
        if case .words(_, _, let trail) = content { trail } else { nil }
    }

    var isLiteral: Bool {
        if case .words(_, true, _) = content { true } else { false }
    }

    var whole: String? {
        if case .whole(let whole) = content { whole } else { nil }
    }
}

final class DocumentBodyLayoutTests: XCTestCase {
    private let maya = ItemizedBody.maya
    private let owner = ItemizedBody.owner

    // MARK: - Nothing to cut along

    func testNoItemsMeansNoLayout() {
        XCTAssertNil(DocumentBodyLayout.make(content: "Body", items: nil))
        XCTAssertNil(DocumentBodyLayout.make(content: "Body", items: []))
        XCTAssertNil(DocumentBodyLayout.make(content: "", items: nil))
    }

    // MARK: - Cutting

    func testChatDayIsCutIntoTextAndItemsInBodyOrder() throws {
        let body = ItemizedBody()
        body.text("# Crew — 2026-03-14\n\n")
            .item("m1", minute: 496, lead: "**08:16** Maya: ", words: "On my way", author: maya)
            .text("\n")
            .item(
                "m2",
                minute: 499,
                lead: "**08:19** You: ",
                words: "See you *there*",
                trail: " _(edited)_ [👍 2]",
                flags: [.edited],
                author: owner
            )
            .text("\n\n_End of day_\n")
        let layout = try XCTUnwrap(body.layout)
        XCTAssertEqual(layout.segments.map(\.id), ["text:0", "item:m1", "item:m2", "text:2"])
        XCTAssertEqual(layout.texts, ["# Crew — 2026-03-14", "_End of day_"])
        let blocks = layout.blocks
        XCTAssertEqual(blocks[0].content, .words("On my way", literal: false, trail: []))
        XCTAssertEqual(blocks[1].content, .words("See you *there*", literal: false, trail: ["_(edited)_ [👍 2]"]))
        XCTAssertEqual(blocks[1].item.id, "m2")
    }

    func testWhitespaceBetweenItemsIsNotARow() throws {
        let body = ItemizedBody()
        body.item("a", words: "One", author: maya).text("\n \n\t\n").item("b", words: "Two", author: maya).text("\n")
        let layout = try XCTUnwrap(body.layout)
        XCTAssertEqual(layout.segments.map(\.id), ["item:a", "item:b"])
    }

    func testAnItemWithNothingToShowHasNoRowButStillAnchorsReplies() throws {
        let body = ItemizedBody()
        body.item("ghost")
            .item("blank", lead: " \n\t\n")
            .item("b", words: "Reply", author: maya, parent: DocumentItemParent(id: "ghost"))
        let layout = try XCTUnwrap(body.layout)
        XCTAssertEqual(layout.blocks.map(\.item.id), ["b"])
        XCTAssertEqual(layout.anchor(forItem: "ghost"), "item:ghost")
        XCTAssertEqual(layout.blocks[0].reply, .here(anchor: "item:ghost", author: nil, authorName: nil, excerpt: nil))
    }

    // MARK: - An item with a named author and words

    func testTheSourceLeadIsLeftOutWhateverItHolds() throws {
        let body = ItemizedBody()
        body.item("label", lead: "**08:16** Maya: ", words: "One", author: maya)
            .text("\n")
            .item("quoted", lead: "> One\n>second line\n**08:20** Maya: ", words: "Two", author: maya)
            .text("\n")
            .item("heading", lead: "## 08:16 · iPhone · Riverside Estate\n\n", words: "Three", author: owner)
            .text("\n")
            .item("bare", words: "Four", author: maya)
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map(\.words), ["One", "Two", "Three", "Four"])
        XCTAssertEqual(blocks.map(\.trail), [[], [], [], []])
        XCTAssertEqual(blocks.map(\.whole), [nil, nil, nil, nil])
    }

    func testTheOwnerAndAgentsAreNamedWithoutAName() throws {
        let body = ItemizedBody()
        body.item("flag", lead: "**08:16** You: ", words: "By flag", flags: [.fromSelf])
            .text("\n")
            .item("self", lead: "**08:17** You: ", words: "By author", author: DocumentItemAuthor(isSelf: true))
            .text("\n")
            .item("agent", lead: "**08:18** Bot: ", words: "By kind", author: DocumentItemAuthor(isAgent: true))
            .text("\n")
            .item("resolved", lead: "**08:19** +1 555 010 0142: ", words: "By person", author: DocumentItemAuthor(personName: "David Lin"))
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map(\.words), ["By flag", "By author", "By kind", "By person"])
    }

    func testTheTrailIsEachLineTrimmedAndNothingWhenBlank() throws {
        let body = ItemizedBody()
        body.item("edited", words: "a", trail: " _(edited)_ [👍 2]", author: maya)
            .text("\n")
            .item("lines", words: "b", trail: "\n  → ❤️ Maya\n\n  [Image: plot.jpg]  \n", author: maya)
            .text("\n")
            .item("blank", words: "c", trail: " \n\t \n", author: maya)
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map(\.trail), [["_(edited)_ [👍 2]"], ["→ ❤️ Maya", "[Image: plot.jpg]"], []])
    }

    func testFencedWordsAreLiteralAndTheFenceLinesGo() throws {
        let body = ItemizedBody()
        body.item(
            "turn",
            lead: "**08:16 · You**\n\n```text\n",
            words: "- [ ] *not* markdown\n```nested",
            trail: "\n````",
            author: owner
        )
        .text("\n\n")
        .item("tilde", lead: "~~~\n", words: "x", trail: "\n~~~\nafter", author: maya)
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks[0].content, .words("- [ ] *not* markdown\n```nested", literal: true, trail: []))
        XCTAssertEqual(blocks[1].content, .words("x", literal: true, trail: ["after"]))
    }

    func testAFenceWithoutItsMatchLeavesTheWordsMarkdown() throws {
        let body = ItemizedBody()
        body.item("open-only", lead: "```\n", words: "x", trail: " (edited)", author: maya)
            .text("\n")
            .item("shorter-close", lead: "````\n", words: "x", trail: "\n```", author: maya)
            .text("\n")
            .item("other-marker", lead: "```\n", words: "x", trail: "\n~~~", author: maya)
            .text("\n")
            .item("inline-code", lead: "```a``` said: ", words: "x", trail: "\n```", author: maya)
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map(\.isLiteral), [false, false, false, false])
        XCTAssertEqual(blocks.map(\.trail), [["(edited)"], ["```"], ["~~~"], ["```"]])
    }

    // MARK: - An item without a named author, or without words

    func testAnItemWithoutAnAuthorKeepsItsWholeBlock() throws {
        let body = ItemizedBody()
        body.item("nobody", lead: "**08:16** Maya: ", words: "On my way", trail: " _(edited)_")
            .text("\n")
            .item("nameless", lead: "**08:17** ~: ", words: "Hello", author: DocumentItemAuthor())
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map(\.whole), ["**08:16** Maya: On my way _(edited)_", nil])
        // An author the source could not name is still an author: the byline is the time alone.
        XCTAssertEqual(blocks.map(\.words), [nil, "Hello"])
    }

    func testWordsThatStartMidLineStayAParagraph() throws {
        let samples: [(written: String, shown: String)] = [
            ("# not a heading", "\\# not a heading"),
            ("###### six", "\\###### six"),
            ("####### seven hashes", "####### seven hashes"),
            ("#hashtag", "#hashtag"),
            ("- not a list", "\\- not a list"),
            ("* star", "\\* star"),
            ("+ plus", "\\+ plus"),
            ("-dash", "-dash"),
            ("> not a quote", "\\> not a quote"),
            ("1. not ordered", "1\\. not ordered"),
            ("12) either", "12\\) either"),
            ("3.14 is a number", "3.14 is a number"),
            ("  \t- indented", "\\- indented"),
            ("plain *words*\n- a real list on its own line", "plain *words*\n- a real list on its own line"),
            ("#", "\\#"),
        ]
        let midLine = ItemizedBody()
        let ownLine = ItemizedBody()
        for (index, sample) in samples.enumerated() {
            midLine.item("m\(index)", lead: "**08:16** Maya: ", words: sample.written, author: maya).text("\n")
            ownLine.item("o\(index)", lead: "## 08:16 · iPhone\n\n", words: sample.written, author: owner).text("\n")
        }
        XCTAssertEqual(try XCTUnwrap(midLine.layout).blocks.map(\.words), samples.map(\.shown))
        XCTAssertEqual(try XCTUnwrap(ownLine.layout).blocks.map(\.words), samples.map(\.written))
        let first = ItemizedBody()
        first.item("f", words: "# at the very start of the body", author: maya)
        XCTAssertEqual(first.layout?.blocks.first?.words, "# at the very start of the body")
    }

    func testAFenceMustBeTheLeadsLastLineAndTheTrailsFirst() throws {
        let body = ItemizedBody()
        body.item("blank-after-open", lead: "```\n\n", words: "x", trail: "\n```", author: maya)
            .text("\n")
            .item("blank-before-close", lead: "```\n", words: "x", trail: "\n\n```", author: maya)
            .text("\n")
            .item("text-after-close", lead: "```\n", words: "x", trail: "\n``` no", author: maya)
            .text("\n")
            .item("deep-indent", lead: "    ```\n", words: "x", trail: "\n```", author: maya)
            .text("\n")
            .item("indented", lead: "   ```swift\n", words: "- [ ] x", trail: "\n   ```` \t\n_(edited)_", author: maya)
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map(\.isLiteral), [false, false, false, false, true])
        XCTAssertEqual(blocks[4].content, .words("- [ ] x", literal: true, trail: ["_(edited)_"]))
    }

    func testAnItemWithoutWordsKeepsItsWholeBlock() throws {
        let body = ItemizedBody()
        body.text("# Calls\n")
            .item("call", lead: "- 09:12 Incoming phone ← Maya Reeves (3m)", author: maya)
            .text("\n")
            .item("star", lead: "* 09:30 Missed")
            .text("\n")
            .item("system", lead: "**08:02** _David joined_\n", flags: [.system])
            .text("\n")
            .item("attachment", lead: "**08:41** Maya: [Image: stage-plot.jpg]", author: maya)
            .text("\n")
            .item("sticker", lead: "**08:42** Maya: ", words: "", trail: "[Sticker]", author: maya)
            .text("\n")
            .item("two-lines", lead: "- first\n- second")
            .text("\n")
            .item("dash-word", lead: "-not a list marker")
            .text("\n")
            .item("heading", lead: "## 18:05 · Studio laptop\n\nNo words declared")
            .text("\n")
            .item("hashtag", lead: "#hashtag stays, ####### too")
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map(\.whole), [
            "09:12 Incoming phone ← Maya Reeves (3m)",
            "09:30 Missed",
            "**08:02** _David joined_",
            "**08:41** Maya: [Image: stage-plot.jpg]",
            "**08:42** Maya: [Sticker]",
            "- first\n- second",
            "-not a list marker",
            "18:05 · Studio laptop\n\nNo words declared",
            "#hashtag stays, ####### too",
        ])
        XCTAssertEqual(blocks.map(\.words), [String?](repeating: nil, count: 9))
    }

    // MARK: - Replies

    func testRepliesResolveHereElsewhereOrNowhere() throws {
        let long = String(repeating: "word ", count: 40)
        let body = ItemizedBody()
        body.item("root", minute: 10, lead: "Maya: ", words: "\n  \nFirst real line\nsecond line", author: maya)
            .text("\n")
            .item("long", minute: 11, words: long, author: owner)
            .text("\n")
            .item("here", minute: 12, words: "a", author: owner, parent: DocumentItemParent(id: "root", authorName: "Maya"))
            .text("\n")
            .item("long-reply", minute: 13, words: "b", author: maya, parent: DocumentItemParent(id: "long"))
            .text("\n")
            .item("elsewhere", minute: 14, words: "c", author: maya, parent: DocumentItemParent(
                id: "old", documentId: "doc-0", title: "Yesterday", at: ItemizedBody.dayStart, authorName: "David Lin"
            ))
            .text("\n")
            .item("gone", minute: 15, words: "d", author: maya, parent: DocumentItemParent(id: "missing", authorName: "Sarah"))
            .text("\n")
            .item("forward", minute: 16, words: "e", author: maya, parent: DocumentItemParent(id: "later"))
            .text("\n")
            .item("later", minute: 17, lead: "- call line")
            .text("\n")
            .item("itself", minute: 18, words: "f", author: maya, parent: DocumentItemParent(id: "itself"))
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertNil(blocks[0].reply)
        XCTAssertEqual(
            blocks[2].reply,
            .here(anchor: "item:root", author: maya, authorName: "Maya", excerpt: "First real line second line")
        )
        guard case .here(_, let author, _, let excerpt)? = blocks[3].reply else { return XCTFail("expected a reply here") }
        XCTAssertEqual(author, owner)
        XCTAssertEqual(excerpt, String(repeating: "word ", count: 27) + "word…")
        XCTAssertEqual(blocks[4].reply, .elsewhere(
            route: DocumentRoute(documentId: "doc-0", itemId: "old", title: "Yesterday"),
            authorName: "David Lin"
        ))
        XCTAssertEqual(blocks[5].reply, .unavailable)
        XCTAssertEqual(blocks[6].reply, .here(anchor: "item:later", author: nil, authorName: nil, excerpt: nil))
        XCTAssertEqual(blocks[8].reply, .unavailable)
    }

    func testTheExcerptIsTheParentsOwnWordsOnOneLine() throws {
        let body = ItemizedBody()
        body.item("unnamed", lead: "**08:16** ~: ", words: "Words\t nobody  is\n\nnamed 🔑 for")
            .text("\n")
            .item("attachment", lead: "**08:17** Maya: [Image: plot.jpg]", author: maya)
            .text("\n")
            .item("b", words: "b", author: maya, parent: DocumentItemParent(id: "unnamed"))
            .text("\n")
            .item("c", words: "c", author: maya, parent: DocumentItemParent(id: "attachment"))
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks[2].reply, .here(anchor: "item:unnamed", author: nil, authorName: nil, excerpt: "Words nobody is named 🔑 for"))
        XCTAssertEqual(blocks[3].reply, .here(anchor: "item:attachment", author: maya, authorName: nil, excerpt: nil))
    }

    func testAParentInAnotherDocumentWinsOverAnItemHereWithTheSameId() throws {
        let body = ItemizedBody()
        body.item("same", words: "a", author: maya)
            .text("\n")
            .item("b", words: "b", author: maya, parent: DocumentItemParent(id: "same", documentId: "doc-0"))
        let reply = try XCTUnwrap(body.layout?.blocks.last?.reply)
        XCTAssertEqual(reply, .elsewhere(route: DocumentRoute(documentId: "doc-0", itemId: "same"), authorName: nil))
    }

    func testRepeatedIdsKeepTheirRowsAndLinksResolveToTheFirst() throws {
        let body = ItemizedBody()
        body.item("dup", words: "first", author: maya)
            .text("\n")
            .item("dup", words: "second", author: maya)
            .text("\n")
            .item("c", words: "c", author: maya, parent: DocumentItemParent(id: "dup"))
        let layout = try XCTUnwrap(body.layout)
        XCTAssertEqual(layout.segments.map(\.id), ["item:dup", "item:dup#1", "item:c"])
        XCTAssertEqual(Set(layout.segments.map(\.id)).count, 3)
        XCTAssertEqual(layout.anchor(forItem: "dup"), "item:dup")
        XCTAssertNil(layout.anchor(forItem: "nobody"))
        XCTAssertEqual(layout.blocks[2].reply, .here(anchor: "item:dup", author: maya, authorName: nil, excerpt: "first"))
    }

    // MARK: - Facts about the whole

    func testSingleDayAndMixedAuthorship() throws {
        let oneDay = ItemizedBody()
        oneDay.item("a", minute: 0, words: "a", flags: [.fromSelf])
            .item("b", minute: 1439, words: "b", author: DocumentItemAuthor(isSelf: true))
        let own = try XCTUnwrap(oneDay.layout)
        XCTAssertTrue(own.singleDay)
        XCTAssertFalse(own.mixedAuthorship)

        let twoDays = ItemizedBody()
        twoDays.item("a", minute: 1439, words: "a", flags: [.fromSelf]).item("b", minute: 1440, words: "b")
        let mixed = try XCTUnwrap(twoDays.layout)
        XCTAssertFalse(mixed.singleDay)
        XCTAssertTrue(mixed.mixedAuthorship)
    }

    func testTheDayAnItemFallsOnIsTheReadersOwn() throws {
        // 23:30 and 00:30 UTC: two days in UTC, one day five hours west.
        let body = ItemizedBody()
        body.item("a", minute: 1410, words: "a", author: maya).item("b", minute: 1470, words: "b", author: maya)
        var west = ItemizedBody.utc
        west.timeZone = try XCTUnwrap(TimeZone(secondsFromGMT: -5 * 3600))
        XCTAssertEqual(DocumentBodyLayout.make(content: body.content, items: body.items, calendar: ItemizedBody.utc)?.singleDay, false)
        XCTAssertEqual(DocumentBodyLayout.make(content: body.content, items: body.items, calendar: west)?.singleDay, true)
    }

    func testAVeryLongDayKeepsEveryItemInOrder() throws {
        let body = ItemizedBody()
        body.text("# Day\n")
        for index in 0 ..< 2000 {
            body.text("\n").item(
                "m\(index)",
                minute: index % 1440,
                lead: "**08:16** Maya 🙂: ",
                words: "Message \(index) — ありがとう 👨‍👩‍👧 شكرا",
                trail: index.isMultiple(of: 7) ? " _(edited)_" : "",
                author: maya,
                parent: index > 0 ? DocumentItemParent(id: "m\(index - 1)") : nil
            )
        }
        let layout = try XCTUnwrap(body.layout)
        let blocks = layout.blocks
        XCTAssertEqual(blocks.count, 2000)
        XCTAssertEqual(layout.segments.count, 2001)
        for (index, block) in blocks.enumerated() {
            XCTAssertEqual(block.words, "Message \(index) — ありがとう 👨‍👩‍👧 شكرا")
            XCTAssertEqual(block.anchor, "item:m\(index)")
        }
        XCTAssertEqual(Set(layout.segments.map(\.id)).count, 2001)
        XCTAssertEqual(layout.anchor(forItem: "m1999"), "item:m1999")
    }
}
