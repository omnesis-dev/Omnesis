// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
import XCTest

/// An answer waiting for a decision is text nobody has vouched for: nothing it links to may hide behind its label.
final class MarkdownDestinationsTests: XCTestCase {
    private func shown(_ raw: String) throws -> AttributedString {
        try markdownShowingDestinations(AttributedString(
            markdown: raw,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ))
    }

    /// The text as it reads, without the isolates around each address.
    private func text(_ raw: String) throws -> String {
        try String(shown(raw).characters).filter { $0 != "\u{2066}" && $0 != "\u{2069}" }
    }

    func testALinkPrintsItsAddressAfterItsLabel() throws {
        XCTAssertEqual(
            try text("See [the plan](https://files.example.com/plan?id=7) first."),
            "See the plan (https://files.example.com/plan?id=7) first."
        )
    }

    func testALabelThatNamesAnotherAddressIsGivenAway() throws {
        XCTAssertEqual(
            try text("[https://omnesis.example.com](https://collect.example.org/x)"),
            "https://omnesis.example.com (https://collect.example.org/x)"
        )
    }

    func testAnAddressThatIsItsOwnLabelIsPrintedOnce() throws {
        XCTAssertEqual(try text("<https://example.com/a>"), "https://example.com/a")
    }

    func testALabelInSeveralStylesPrintsOneAddress() throws {
        XCTAssertEqual(try text("[the **signed** plan](https://example.com/p)"), "the signed plan (https://example.com/p)")
    }

    func testTwoLinksInARowEachPrintTheirAddress() throws {
        XCTAssertEqual(
            try text("[one](https://example.com/1)[two](https://example.com/2)"),
            "one (https://example.com/1)two (https://example.com/2)"
        )
    }

    func testOnlyWebLinksStayTappable() throws {
        let web = try shown("[plan](https://example.com/p)")
        XCTAssertEqual(web.runs.compactMap(\.link), [URL(string: "https://example.com/p")])
        for address in ["omnesis://open", "tel:+15550100123", "javascript:alert(1)", "file:///etc/hosts", "plan.html"] {
            let value = try shown("[plan](\(address))")
            XCTAssertTrue(value.runs.allSatisfy { $0.link == nil }, address)
            XCTAssertTrue(String(value.characters).contains(address), address)
        }
    }

    /// An image is never fetched: it reads as its alternative text and its address.
    func testAnImageReadsAsTextWithItsAddress() throws {
        XCTAssertEqual(
            try text("Map ![map](https://maps.example.org/p.png)"),
            "Map map (image: https://maps.example.org/p.png)"
        )
        XCTAssertTrue(try text("Map ![](https://maps.example.org/p.png)").contains("https://maps.example.org/p.png"))
    }

    func testHTMLStaysText() throws {
        for raw in ["<b>Parking</b>", "a <!-- hidden --> b", #"<img src="https://maps.example.org/p.png">"#] {
            XCTAssertEqual(try text(raw), raw)
        }
    }

    /// Every direction control goes, whether typed or written as a character reference, and the styles stay.
    func testDirectionControlsCannotReorderAnAddress() throws {
        let controls = (Array(0x202A ... 0x202E) + Array(0x2066 ... 0x2069)).compactMap(Unicode.Scalar.init)
        XCTAssertEqual(controls.count, 9)
        for control in controls {
            XCTAssertEqual(withoutDirectionControls("a\(control)b"), "ab")
            let typed = withoutDirectionControls("[**pay**\(control) here](https://example.com/\(control)gro.knab)")
            XCTAssertEqual(try text(typed), "pay here (https://example.com/gro.knab)")
            let reference = "&#\(control.value);"
            XCTAssertEqual(
                try shown("**pay**\(reference) *now* [here\(reference)](https://example.com/a)"),
                try shown("**pay** *now* [here](https://example.com/a)"),
                "A control written as a character reference leaves the same styled text as none"
            )
        }
        XCTAssertEqual(withoutDirectionControls("שלום 👩‍👩‍👧"), "שלום 👩‍👩‍👧")
    }

    /// Printing an address takes no style away from the text around it.
    func testStylesAroundALinkAreKept() throws {
        let raw = "**Maya** sent *the* **[plan](https://example.com/p)**"
        let parsed = try AttributedString(markdown: raw, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        var result = try shown(raw)
        let address = try XCTUnwrap(result.range(of: " (\u{2066}https://example.com/p\u{2069})"))
        result.removeSubrange(address)
        XCTAssertEqual(result, parsed)
        XCTAssertEqual(result.runs.first?.inlinePresentationIntent, .stronglyEmphasized)
    }

    func testTextWithoutAddressesIsUnchanged() throws {
        let raw = "**Maya Reeves** confirmed *Thursday*, `14:00`."
        let parsed = try AttributedString(markdown: raw, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        XCTAssertEqual(markdownShowingDestinations(parsed), parsed)
    }

    /// The held answer is shown beside the decision only when the draft above it is not the same text.
    func testAHeldAnswerThatDiffersFromItsDraftIsShown() throws {
        XCTAssertNil(try privacyHeldAnswerBesideDraft(exchange(draft: "The hall.", held: "The hall.")))
        XCTAssertNil(try privacyHeldAnswerBesideDraft(exchange(draft: nil, held: "The hall.")))
        XCTAssertNil(try privacyHeldAnswerBesideDraft(exchange(draft: "The hall.", held: " ")))
        XCTAssertEqual(try privacyHeldAnswerBesideDraft(exchange(draft: "The hall, 42 Example Street.", held: "The hall.")), "The hall.")
        let decided = try exchange(draft: "The hall, 42 Example Street.", held: "The hall.", status: .approved)
        XCTAssertNil(privacyHeldAnswerBesideDraft(decided))
    }

    private func exchange(draft: String?, held: String, status: PrivacyApprovalStatus = .pending) throws -> PrivacyExchangePresentation {
        PrivacyExchangePresentation(
            taskId: "task-1",
            conversationId: "conversation-1",
            workflowId: "workflow-1",
            externalAgent: PrivacyExternalAgent(displayName: "Research assistant", integrationSlug: "research", source: .principal),
            workflow: PrivacyExchangeWorkflow(name: "Answer", purpose: "Answer"),
            question: "Where do we meet?",
            status: .approvalRequired,
            outcome: .needsReview,
            createdAt: 1,
            resolvedAt: nil,
            sharedAnswer: nil,
            draftAnswer: draft,
            pendingCandidate: held,
            reductions: [],
            approval: PrivacyExchangeApproval(id: "approval-1", status: status, expiresAt: 2, resolvedAt: nil),
            userDecision: nil,
            review: nil
        )
    }
}
