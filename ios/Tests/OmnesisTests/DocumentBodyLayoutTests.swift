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

final class DocumentBodyLayoutTests: XCTestCase {
    private typealias Line = DocumentBodyLayout.ContextLine

    private func plain(_ text: String) -> Line {
        Line(kind: .plain, text: text)
    }

    private func quote(_ text: String) -> Line {
        Line(kind: .quote, text: text)
    }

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
            .item("m1", minute: 496, lead: "**08:16** Maya: ", words: "On my way")
            .text("\n")
            .item("m2", minute: 499, lead: "**08:19** You: ", words: "See you *there*", trail: " _(edited)_ [👍 2]", flags: [.edited])
            .text("\n\n_End of day_\n")
        let layout = try XCTUnwrap(body.layout)
        XCTAssertEqual(layout.segments.map(\.id), ["text:0", "item:m1", "item:m2", "text:2"])
        XCTAssertEqual(layout.texts, ["# Crew — 2026-03-14", "_End of day_"])
        let blocks = layout.blocks
        XCTAssertEqual(blocks[0].lead, [plain("**08:16** Maya")])
        XCTAssertEqual(blocks[0].words, "On my way")
        XCTAssertEqual(blocks[0].trail, [])
        XCTAssertNil(blocks[0].whole)
        XCTAssertFalse(blocks[0].wordsAreLiteral)
        XCTAssertEqual(blocks[1].lead, [plain("**08:19** You")])
        XCTAssertEqual(blocks[1].words, "See you *there*")
        XCTAssertEqual(blocks[1].trail, [plain("_(edited)_ [👍 2]")])
        XCTAssertEqual(blocks[1].item.id, "m2")
    }

    func testWhitespaceBetweenItemsIsNotARow() throws {
        let body = ItemizedBody()
        body.item("a", words: "One").text("\n \n\t\n").item("b", words: "Two").text("\n")
        let layout = try XCTUnwrap(body.layout)
        XCTAssertEqual(layout.segments.map(\.id), ["item:a", "item:b"])
    }

    func testAnItemWithoutLeadOrTrailIsOnlyItsWords() throws {
        let body = ItemizedBody()
        body.item("a", words: "Just the words")
        let block = try XCTUnwrap(body.layout?.blocks.first)
        XCTAssertEqual(block.lead, [])
        XCTAssertEqual(block.words, "Just the words")
        XCTAssertEqual(block.trail, [])
    }

    func testAnItemWithAnEmptyRangeHasNoRowButStillAnchorsReplies() throws {
        let body = ItemizedBody()
        body.item("ghost").item("b", words: "Reply", parent: DocumentItemParent(id: "ghost"))
        let layout = try XCTUnwrap(body.layout)
        XCTAssertEqual(layout.blocks.map(\.item.id), ["b"])
        XCTAssertEqual(layout.anchor(forItem: "ghost"), "item:ghost")
        guard case .here(let anchor, _, _, let excerpt)? = layout.blocks[0].reply else { return XCTFail("expected a reply here") }
        XCTAssertEqual(anchor, "item:ghost")
        XCTAssertNil(excerpt)
    }

    func testEmptyWordsStayAnItemWithWords() throws {
        let body = ItemizedBody()
        body.item("a", lead: "**08:16** Maya: ", words: "", trail: "[Sticker]")
        let block = try XCTUnwrap(body.layout?.blocks.first)
        XCTAssertEqual(block.words, "")
        XCTAssertEqual(block.trail, [plain("[Sticker]")])
    }

    // MARK: - What the source wrote around the words

    func testHeadingAndQuoteMarkersSetTheLineWithoutBeingItsText() throws {
        let body = ItemizedBody()
        body.item("note", lead: "## 08:16 · iPhone · Riverside Estate\n\n", words: "Call the venue")
            .text("\n\n")
            .item(
                "reply",
                lead: "> Call the venue\n>second line\n**08:20** Sam: ",
                words: "Done",
                trail: "\n  → ❤️ Maya"
            )
            .text("\n")
            .item("tags", lead: "#hashtag is not a heading: ", words: "ok")
            .text("\n")
            .item("deep", lead: "####### seven hashes\n", words: "ok")
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks[0].lead, [plain("08:16 · iPhone · Riverside Estate")])
        XCTAssertEqual(blocks[1].lead, [quote("Call the venue"), quote("second line"), plain("**08:20** Sam")])
        XCTAssertEqual(blocks[1].trail, [plain("→ ❤️ Maya")])
        XCTAssertEqual(blocks[2].lead, [plain("#hashtag is not a heading")])
        XCTAssertEqual(blocks[3].lead, [plain("####### seven hashes")])
    }

    func testFencedWordsAreLiteralAndTheFenceLinesGo() throws {
        let body = ItemizedBody()
        body.item("turn", lead: "**08:16 · You**\n\n```text\n", words: "- [ ] *not* markdown\n```nested", trail: "\n````")
            .text("\n\n")
            .item("tilde", lead: "~~~\n", words: "x", trail: "\n~~~\nafter")
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertTrue(blocks[0].wordsAreLiteral)
        XCTAssertEqual(blocks[0].lead, [plain("**08:16 · You**")])
        XCTAssertEqual(blocks[0].words, "- [ ] *not* markdown\n```nested")
        XCTAssertEqual(blocks[0].trail, [])
        XCTAssertTrue(blocks[1].wordsAreLiteral)
        XCTAssertEqual(blocks[1].lead, [])
        XCTAssertEqual(blocks[1].trail, [plain("after")])
    }

    func testAFenceWithoutItsMatchStaysVisible() throws {
        let body = ItemizedBody()
        body.item("open-only", lead: "```\n", words: "x", trail: " (edited)")
            .text("\n")
            .item("shorter-close", lead: "````\n", words: "x", trail: "\n```")
            .text("\n")
            .item("other-marker", lead: "```\n", words: "x", trail: "\n~~~")
            .text("\n")
            .item("inline-code", lead: "```a``` said: ", words: "x", trail: "\n```")
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map(\.wordsAreLiteral), [false, false, false, false])
        XCTAssertEqual(blocks[0].lead, [plain("```")])
        XCTAssertEqual(blocks[1].trail, [plain("```")])
        XCTAssertEqual(blocks[2].trail, [plain("~~~")])
        XCTAssertEqual(blocks[3].lead, [plain("```a``` said")])
    }

    func testAnItemWithoutWordsKeepsItsWholeLine() throws {
        let body = ItemizedBody()
        body.text("# Calls\n")
            .item("call", lead: "- 09:12 Incoming phone ← Maya Reeves (3m)")
            .text("\n")
            .item("star", lead: "* 09:30 Missed")
            .text("\n")
            .item("system", lead: "**08:02** _David joined_\n", flags: [.system])
            .text("\n")
            .item("two-lines", lead: "- first\n- second")
            .text("\n")
            .item("dash-word", lead: "-not a list marker")
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map(\.whole), [
            "09:12 Incoming phone ← Maya Reeves (3m)",
            "09:30 Missed",
            "**08:02** _David joined_",
            "- first\n- second",
            "-not a list marker",
        ])
        XCTAssertEqual(blocks.map(\.words), [nil, nil, nil, nil, nil])
        XCTAssertEqual(blocks[0].lead, [])
    }

    // MARK: - Replies

    func testRepliesResolveHereElsewhereOrNowhere() throws {
        let maya = DocumentItemAuthor(name: "Maya", personId: "p-1", personName: "Maya Reeves")
        let long = String(repeating: "word ", count: 40)
        let body = ItemizedBody()
        body.item("root", minute: 10, lead: "Maya: ", words: "\n  \nFirst real line\nsecond line", author: maya)
            .text("\n")
            .item("long", minute: 11, words: long)
            .text("\n")
            .item("here", minute: 12, words: "a", parent: DocumentItemParent(id: "root"))
            .text("\n")
            .item("long-reply", minute: 13, words: "b", parent: DocumentItemParent(id: "long"))
            .text("\n")
            .item("elsewhere", minute: 14, words: "c", parent: DocumentItemParent(
                id: "old", documentId: "doc-0", title: "Yesterday", at: ItemizedBody.dayStart
            ))
            .text("\n")
            .item("gone", minute: 15, words: "d", parent: DocumentItemParent(id: "missing"))
            .text("\n")
            .item("forward", minute: 16, words: "e", parent: DocumentItemParent(id: "later"))
            .text("\n")
            .item("later", minute: 17, lead: "- call line")
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertNil(blocks[0].reply)
        XCTAssertEqual(blocks[2].reply, .here(
            anchor: "item:root",
            author: maya,
            at: ItemizedBody.dayStart.addingTimeInterval(600),
            excerpt: "First real line"
        ))
        guard case .here(_, _, _, let excerpt)? = blocks[3].reply else { return XCTFail("expected a reply here") }
        XCTAssertEqual(excerpt?.count, 81)
        XCTAssertEqual(excerpt?.hasSuffix("…"), true)
        XCTAssertEqual(blocks[4].reply, .elsewhere(
            route: DocumentRoute(documentId: "doc-0", itemId: "old", title: "Yesterday"),
            at: ItemizedBody.dayStart
        ))
        XCTAssertEqual(blocks[5].reply, .unavailable)
        XCTAssertEqual(blocks[6].reply, .here(
            anchor: "item:later",
            author: nil,
            at: ItemizedBody.dayStart.addingTimeInterval(1020),
            excerpt: nil
        ))
    }

    func testAParentInAnotherDocumentWinsOverAnItemHereWithTheSameId() throws {
        let body = ItemizedBody()
        body.item("same", words: "a")
            .text("\n")
            .item("b", words: "b", parent: DocumentItemParent(id: "same", documentId: "doc-0"))
        let reply = try XCTUnwrap(body.layout?.blocks.last?.reply)
        XCTAssertEqual(reply, .elsewhere(route: DocumentRoute(documentId: "doc-0", itemId: "same"), at: nil))
    }

    func testRepeatedIdsKeepTheirRowsAndLinksResolveToTheFirst() throws {
        let body = ItemizedBody()
        body.item("dup", words: "first")
            .text("\n")
            .item("dup", words: "second")
            .text("\n")
            .item("c", words: "c", parent: DocumentItemParent(id: "dup"))
        let layout = try XCTUnwrap(body.layout)
        XCTAssertEqual(layout.segments.map(\.id), ["item:dup", "item:dup#1", "item:c"])
        XCTAssertEqual(Set(layout.segments.map(\.id)).count, 3)
        XCTAssertEqual(layout.anchor(forItem: "dup"), "item:dup")
        XCTAssertNil(layout.anchor(forItem: "nobody"))
        guard case .here(let anchor, _, _, let excerpt)? = layout.blocks[2].reply else { return XCTFail("expected a reply here") }
        XCTAssertEqual(anchor, "item:dup")
        XCTAssertEqual(excerpt, "first")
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
