// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Item ranges count UTF-16 code units; a Swift string does not. These cases
/// hold the conversion to its two promises: the words come out exactly as the
/// source wrote them, and a range that cannot be honoured gives up the whole
/// layout instead of cutting a character in half.
final class DocumentBodyLayoutOffsetTests: XCTestCase {
    private let stamp = ItemizedBody.dayStart

    /// One item's range, and the range of its words when it has any.
    private struct Span {
        let start: Int
        let end: Int
        var words: Range<Int>?
    }

    private func layout(_ content: String, _ spans: [Span]) -> DocumentBodyLayout? {
        let items = spans.enumerated().map { index, span in
            DocumentItem(
                id: "i\(index)",
                at: stamp,
                start: span.start,
                end: span.end,
                textRange: span.words,
                author: ItemizedBody.maya
            )
        }
        return DocumentBodyLayout.make(content: content, items: items, calendar: ItemizedBody.utc)
    }

    // MARK: - Words survive the conversion

    func testWordsInEveryScriptComeOutAsWritten() throws {
        let samples = [
            "plain ascii",
            "🙂",
            "🔑 keys 🔑",
            "👨‍👩‍👧‍👦 family",
            "🇫🇷🇩🇪 flags",
            "👍🏽 skin tone",
            "ありがとうございます",
            "你好，世界",
            "한국어 텍스트",
            "شكرا جزيلا",
            "שלום עולם",
            "mixed עברית and English",
            "e\u{301}cole with a combining accent",
            "𝒳 astral letter",
            "zero\u{200B}width",
            "line one\nline two\r\nline three",
        ]
        let body = ItemizedBody()
        body.text("# 表題 🙂\n")
        for (index, sample) in samples.enumerated() {
            body.text("\n").item(
                "s\(index)",
                lead: "**08:16** Mäyä 🙂 مايا: ",
                words: sample,
                trail: " ✅ שלום",
                author: ItemizedBody.maya
            )
        }
        let blocks = try XCTUnwrap(body.layout).blocks
        XCTAssertEqual(blocks.map { $0.words ?? "<no words>" }, samples)
        for block in blocks {
            XCTAssertEqual(block.trail, ["✅ שלום"])
        }
    }

    func testAWholeBlockInEveryScriptComesOutAsWritten() throws {
        let lines = ["**08:16** Mäyä 🙂: [画像: 🔑.jpg]", "**08:17** مايا: [صورة]", "👨‍👩‍👧‍👦 🇫🇷 e\u{301}", "08:18 שלום ← עולם"]
        let body = ItemizedBody()
        for (index, line) in lines.enumerated() {
            body.text("\n表題 🙂\n").item("w\(index)", lead: line)
        }
        let layout = try XCTUnwrap(body.layout)
        XCTAssertEqual(layout.blocks.map(\.whole), lines)
        XCTAssertEqual(layout.texts, Array(repeating: "表題 🙂", count: lines.count))
    }

    func testOffsetsCountUtf16UnitsNotCharacters() throws {
        // "🙂" is two units and one character; "é" written with a combining
        // accent is two units and one character.
        let content = "🙂e\u{301}: hi"
        XCTAssertEqual(content.utf16.count, 8)
        XCTAssertEqual(content.count, 6)
        let block = try XCTUnwrap(layout(content, [Span(start: 0, end: 8, words: 6 ..< 8)])?.blocks.first)
        XCTAssertEqual(block.words, "hi")
        // The same range for an item nobody is named for is shown whole.
        let unnamed = DocumentItem(id: "u", at: stamp, start: 0, end: 8, textRange: 6 ..< 8)
        XCTAssertEqual(DocumentBodyLayout.make(content: content, items: [unnamed])?.blocks.first?.whole, content)
    }

    func testRangesMayTouchBothEndsOfTheBody() throws {
        let content = "🙂🙂"
        let whole = try XCTUnwrap(layout(content, [Span(start: 0, end: 4, words: 0 ..< 4)]))
        XCTAssertEqual(whole.blocks.map(\.words), ["🙂🙂"])
        XCTAssertEqual(whole.texts, [])
        let halves = try XCTUnwrap(layout(content, [Span(start: 0, end: 2, words: 0 ..< 2), Span(start: 2, end: 4, words: 2 ..< 4)]))
        XCTAssertEqual(halves.blocks.map(\.words), ["🙂", "🙂"])
        XCTAssertNotNil(layout("", [Span(start: 0, end: 0)]))
    }

    // MARK: - Ranges that cannot be honoured

    func testOutOfBoundsReversedAndOverlappingRangesGiveUp() {
        let content = "0123456789"
        XCTAssertNil(layout(content, [Span(start: 0, end: 11)]), "end past the body")
        XCTAssertNil(layout(content, [Span(start: 11, end: 12)]), "start past the body")
        XCTAssertNil(layout(content, [Span(start: -1, end: 4)]), "negative start")
        XCTAssertNil(layout(content, [Span(start: 6, end: 4)]), "end before start")
        XCTAssertNil(layout(content, [Span(start: 0, end: 6), Span(start: 4, end: 8)]), "overlap")
        XCTAssertNil(layout(content, [Span(start: 4, end: 8), Span(start: 0, end: 2)]), "out of body order")
        XCTAssertNil(layout(content, [Span(start: 2, end: 6, words: 1 ..< 4)]), "words start before the item")
        XCTAssertNil(layout(content, [Span(start: 2, end: 6, words: 4 ..< 7)]), "words end after the item")
        XCTAssertNil(layout(content, [Span(start: 0, end: Int.max)]), "absurd end")
        XCTAssertNotNil(layout(content, [Span(start: 0, end: 5), Span(start: 5, end: 10, words: 5 ..< 10)]), "adjacent ranges are fine")
    }

    func testARangeInsideASurrogatePairGivesUp() {
        let content = "a🙂b"
        XCTAssertNil(layout(content, [Span(start: 0, end: 2)]), "end between the surrogates")
        XCTAssertNil(layout(content, [Span(start: 2, end: 4)]), "start between the surrogates")
        XCTAssertNil(layout(content, [Span(start: 0, end: 4, words: 2 ..< 4)]), "words start between the surrogates")
        XCTAssertNil(layout(content, [Span(start: 0, end: 4, words: 1 ..< 2)]), "words end between the surrogates")
        XCTAssertNotNil(layout(content, [Span(start: 0, end: 1), Span(start: 1, end: 3, words: 1 ..< 3), Span(start: 3, end: 4)]))
    }

    func testARangeInsideACharacterOfSeveralScalarsGivesUp() {
        XCTAssertNil(layout("e\u{301}x", [Span(start: 0, end: 1)]), "between a letter and its combining accent")
        XCTAssertNil(layout("🇫🇷x", [Span(start: 0, end: 2)]), "between the two halves of a flag")
        XCTAssertNil(layout("👍🏽x", [Span(start: 0, end: 2)]), "between an emoji and its skin tone")
        XCTAssertNil(layout("👨‍👩‍👧x", [Span(start: 0, end: 3)]), "after a joiner inside a family")
        XCTAssertNil(layout("a\r\nb", [Span(start: 0, end: 2)]), "between a carriage return and its line feed")
        XCTAssertNotNil(layout("e\u{301}x", [Span(start: 0, end: 2)]))
        XCTAssertNotNil(layout("🇫🇷x", [Span(start: 0, end: 4)]))
        XCTAssertNotNil(layout("👍🏽x", [Span(start: 0, end: 4)]))
        XCTAssertNotNil(layout("👨‍👩‍👧x", [Span(start: 0, end: 8)]))
    }

    func testOneBadRangeGivesUpTheWholeLayout() {
        let body = ItemizedBody()
        body.item("good", words: "fine", author: ItemizedBody.maya).text("\n").item("also-good", words: "fine 🙂", author: ItemizedBody.maya)
        var items = body.items
        XCTAssertNotNil(DocumentBodyLayout.make(content: body.content, items: items))
        let last = items[1]
        items[1] = DocumentItem(id: last.id, at: last.at, start: last.start, end: last.end - 1, textRange: nil)
        XCTAssertNil(DocumentBodyLayout.make(content: body.content, items: items))
    }

    func testABodyThatChangedUnderItsItemsGivesUpOrStaysWhole() {
        let body = ItemizedBody()
        body.item("a", lead: "**08:16** Maya: ", words: "On my way 🙂", author: ItemizedBody.maya)
        XCTAssertNil(DocumentBodyLayout.make(content: String(body.content.dropLast()), items: body.items))
        XCTAssertNil(DocumentBodyLayout.make(content: "", items: body.items))
    }
}
