// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class TextLinksTests: XCTestCase {
    func testFindsTheWebAddressesInPlainText() {
        let cases: [String: [String]] = [
            "https://example.com/a?s=12": ["https://example.com/a?s=12 -> https://example.com/a?s=12"],
            "See https://example.com/a. Then (www.example.org/b_(c)).": [
                "https://example.com/a -> https://example.com/a",
                "www.example.org/b_(c) -> https://www.example.org/b_(c)",
            ],
            "notes.md, maya@example.com, javascript:alert(1), www., https://": [],
            "https://example.com@example.org/login": [],
            "": [],
        ]
        for (text, expected) in cases {
            let found = TextLinks.links(in: text).map { "\(text[$0.range]) -> \($0.url.absoluteString)" }
            XCTAssertEqual(found, expected, text)
        }
    }

    func testAttributedTextKeepsEveryWordAndLinksOnlyTheAddress() {
        let text = "Watch https://example.com/video. 🎬 Then rest."
        let attributed = TextLinks.attributed(text)
        XCTAssertEqual(String(attributed.characters), text)
        let linked = attributed.runs.compactMap { run in
            run.link.map { ($0.absoluteString, String(attributed[run.range].characters)) }
        }
        XCTAssertEqual(linked.map(\.0), ["https://example.com/video"])
        XCTAssertEqual(linked.map(\.1), ["https://example.com/video"])
    }
}
