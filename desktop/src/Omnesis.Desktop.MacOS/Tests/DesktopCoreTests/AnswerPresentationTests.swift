// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import XCTest

final class AnswerPresentationTests: XCTestCase {
    func testReadableBlocksRetainEvidenceAndIncompleteStreamingCode() {
        XCTAssertEqual(
            DesktopAnswerBlock
                .parse(
                    "## Summary\n\nFirst **finding**.\n\n- [Source](https://example.com/source)\n2. Next\n> Note\n```text\nnot executed"
                ),
            [
                .heading("Summary"), .paragraph("First **finding**."), .bullet("[Source](https://example.com/source)"),
                .numbered("2", "Next"), .quote("Note"), .code("not executed", language: "text"),
            ]
        )
        XCTAssertEqual(
            DesktopAnswerBlock.parse("```swift\nlet x = 1\n```\n\nDone"),
            [.code("let x = 1", language: "swift"), .paragraph("Done")]
        )
    }

    func testTablesNestedListsMultiLineQuotesAndRules() {
        let source = """
        | Item | Owner | Due |
        | --- | :---: | ---: |
        | Draft outline | Maya Reeves | 3 March |
        | Review | Jamie Lopez |

        - Budget
          - Venue estimate
            1. Confirm the date
        > The outline is ready
        > for the planning session.

        ---
        """
        XCTAssertEqual(DesktopAnswerBlock.parse(source), [
            .table(
                header: ["Item", "Owner", "Due"],
                rows: [["Draft outline", "Maya Reeves", "3 March"], ["Review", "Jamie Lopez", ""]]
            ),
            .bullet("Budget"), .bullet("Venue estimate", depth: 1), .numbered("1", "Confirm the date", depth: 2),
            .quote("The outline is ready\nfor the planning session."), .rule,
        ])
    }

    func testOnlyABareFenceAsLongAsTheOpeningOneClosesACodeBlock() {
        XCTAssertEqual(
            DesktopAnswerBlock.parse("````markdown\nExample:\n```swift\nlet x = 1\n```\n````\nAfter"),
            [.code("Example:\n```swift\nlet x = 1\n```", language: "markdown"), .paragraph("After")]
        )
        XCTAssertEqual(
            DesktopAnswerBlock.parse("```\nfirst\n```python\nsecond\n~~~\n```  \nDone"),
            [.code("first\n```python\nsecond\n~~~"), .paragraph("Done")]
        )
        XCTAssertEqual(DesktopAnswerBlock.parse("~~~\ncode\n~~~"), [.code("code")])
        XCTAssertEqual(DesktopAnswerBlock.parse("``inline`` is prose"), [.paragraph("``inline`` is prose")])
    }

    func testACompactDividerStillMakesATable() {
        XCTAssertEqual(
            DesktopAnswerBlock.parse("|Item|Owner|\n|--|:-:|\n|Outline|Maya Reeves|"),
            [.table(header: ["Item", "Owner"], rows: [["Outline", "Maya Reeves"]])]
        )
        XCTAssertEqual(DesktopAnswerBlock.parse("| Item |\n| :: |"), [.paragraph("| Item |\n| :: |")])
    }

    func testAPipeLineWithoutASeparatorStaysProseWhileItStreams() {
        XCTAssertEqual(DesktopAnswerBlock.parse("| Item | Owner |"), [.paragraph("| Item | Owner |")])
    }

    /// Anyone may have written the text around a link, so it opens a site, a mail or a call and nothing else.
    func testLinksInTextOpenNoOtherApplication() throws {
        for value in [
            "file:///tmp/example", "javascript:alert(1)", "https://user:secret@example.com", "omnesis://delete",
            "notes://show?id=1", "smb://example.com/share", "https:",
        ] {
            XCTAssertFalse(try ItemAddress.isFollowed(XCTUnwrap(URL(string: value))), value)
        }
        for value in ["https://example.com/evidence", "http://example.com", "mailto:maya@example.com", "tel:+15550100123"] {
            XCTAssertTrue(try ItemAddress.isFollowed(XCTUnwrap(URL(string: value))), value)
        }
    }
}
