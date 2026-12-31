// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class PrivacyPolicyDiffTests: XCTestCase {
    private typealias Diff = PrivacyPolicyDiff

    func testKeepsLineNumbersWhileMarkingAddedAndRemovedLines() {
        let rows = Diff.lines(before: "first\nold\nlast", after: "first\nnew\nlast")
        XCTAssertEqual(rows.map(\.kind), [.same, .remove, .add, .same])
        XCTAssertEqual(rows.map(\.oldLine), [1, 2, nil, 3])
        XCTAssertEqual(rows.map(\.newLine), [1, nil, 2, 3])
        XCTAssertEqual(rows.map(\.text), ["first", "old", "new", "last"])
        XCTAssertNotNil(rows[1].spans, "a replaced line carries its character comparison")
        XCTAssertNil(rows[0].spans)
    }

    func testUnpairedLinesAreOnlyAddedOrRemoved() {
        let rows = Diff.lines(before: "a\nb", after: "a\nb\nc\nd")
        XCTAssertEqual(rows.map(\.kind), [.same, .same, .add, .add])
        XCTAssertEqual(rows.last?.newLine, 4)
        XCTAssertNil(rows.last?.spans)
        let removed = Diff.lines(before: "a\nb\nc", after: "a")
        XCTAssertEqual(removed.map(\.kind), [.same, .remove, .remove])
        XCTAssertEqual(removed.map(\.oldLine), [1, 2, 3])
    }

    func testIdenticalTextsHaveNoChanges() {
        let page = Diff.page(before: "one\ntwo", after: "one\ntwo")
        XCTAssertEqual(page.added, 0)
        XCTAssertEqual(page.removed, 0)
        XCTAssertEqual(page.totalPages, 1)
    }

    func testMarksTheWordsThatChangedInsideAReplacedLine() {
        let spans = Diff.words(before: "exact detail", after: "summary detail")
        XCTAssertTrue(spans.contains { $0.kind == .remove })
        XCTAssertTrue(spans.contains { $0.kind == .add })
        XCTAssertEqual(spans.filter { $0.kind != .add }.map(\.value).joined(), "exact detail")
        XCTAssertEqual(spans.filter { $0.kind != .remove }.map(\.value).joined(), "summary detail")
        XCTAssertEqual(spans.last, Diff.Span(kind: .same, value: " detail"), "unchanged words are one run")
    }

    func testTwoDifferentWordsNeverShareAMarkedLetter() {
        let spans = Diff.words(before: "Approval required: health, home.", after: "Allowed when asked: wealth, home.")
        XCTAssertEqual(spans.filter { $0.kind == .same }.map(\.value), [" ", ": ", ", home."])
        XCTAssertEqual(Set(spans.filter { $0.kind == .remove }.map(\.value)), ["Approval", "required", "health"])
        XCTAssertEqual(
            Diff.words(before: "don’t share it", after: "do share it").filter { $0.kind == .same }.map(\.value),
            [" share it"],
            "a word with an apostrophe is one word"
        )
    }

    func testRowsShowOnlyTheirOwnSideOfAReplacement() {
        let rows = Diff.lines(before: "share the city", after: "share the country")
        let removed = rows[0].visibleSpans ?? []
        let added = rows[1].visibleSpans ?? []
        XCTAssertEqual(removed.map(\.value).joined(), "share the city")
        XCTAssertEqual(added.map(\.value).joined(), "share the country")
        XCTAssertFalse(removed.contains { $0.kind == .add })
        XCTAssertFalse(added.contains { $0.kind == .remove })
    }

    func testFallsBackSafelyForLargeDissimilarDocuments() {
        let before = (0 ..< 1000).map { "before \($0)" }.joined(separator: "\n")
        let after = (0 ..< 1000).map { "after \($0)" }.joined(separator: "\n")
        let rows = Diff.lines(before: before, after: after)
        XCTAssertEqual(rows.filter { $0.kind == .remove }.count, 1000)
        XCTAssertEqual(rows.filter { $0.kind == .add }.count, 1000)
    }

    func testCollapsesLongUnchangedRunsButKeepsContext() {
        let common = (1 ... 20).map { "line \($0)" }
        let before = (common + ["old"] + common).joined(separator: "\n")
        let after = (common + ["new"] + common).joined(separator: "\n")
        let rows = Diff.compact(before: before, after: after)
        let omitted = rows.compactMap { row -> Int? in if case .omitted(let count) = row { count } else { nil } }
        XCTAssertEqual(omitted, [16, 16])
        let lines = rows.compactMap { row -> Diff.Line? in if case .line(let line) = row { line } else { nil } }
        XCTAssertEqual(
            lines.map(\.text),
            ["line 1", "line 2", "line 19", "line 20", "old", "new", "line 1", "line 2", "line 19", "line 20"]
        )
        XCTAssertEqual(rows[2], .omitted(count: 16), "the collapsed run sits between its context lines")
        let short = Diff.compact(before: "a\nb\nc\nold", after: "a\nb\nc\nnew")
        XCTAssertFalse(short.contains { if case .omitted = $0 { true } else { false } }, "a short run stays whole")
    }

    func testPagesA64kDiffWithoutHidingChangedRows() {
        let before = String((0 ..< 16000).map { "before \($0)" }.joined(separator: "\n").prefix(64000))
        let after = String((0 ..< 16000).map { "after \($0)" }.joined(separator: "\n").prefix(64000))
        let compact = Diff.compact(before: before, after: after)
        let first = Diff.page(before: before, after: after)
        XCTAssertGreaterThan(first.totalPages, 1)
        let all = (0 ..< first.totalPages).flatMap { Diff.page(before: before, after: after, page: $0).rows }
        XCTAssertEqual(all, compact)
        XCTAssertEqual(first.added, Diff.lines(before: before, after: after).filter { $0.kind == .add }.count)
        XCTAssertEqual(Diff.page(before: before, after: after, page: 999).page, first.totalPages - 1, "a page past the end is clamped")
        XCTAssertEqual(Diff.words(before: String(repeating: "a", count: 32000), after: String(repeating: "b", count: 32000)).count, 2)
    }

    func testPreservesUnicodeInTheBoundedFallback() {
        let before = String(repeating: "🙂", count: 250) + "old" + String(repeating: "🚀", count: 250)
        let after = String(repeating: "🙂", count: 250) + "new" + String(repeating: "🚀", count: 250)
        let spans = Diff.words(before: before, after: after)
        XCTAssertEqual(spans.filter { $0.kind != .add }.map(\.value).joined(), before)
        XCTAssertEqual(spans.filter { $0.kind != .remove }.map(\.value).joined(), after)
    }
}
