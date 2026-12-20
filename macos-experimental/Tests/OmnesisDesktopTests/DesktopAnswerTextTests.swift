// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopAnswerTextTests: XCTestCase {
    func testPreparedLinksKeepTheirDestinationsAndAllOtherMarkdownAttributes() throws {
        let raw = "The **important outline** and [planning note](https://example.org/fictional-plan) retain *careful wording* and [another note](https://example.com/fictional-note)."
        let prepared = try XCTUnwrap(DesktopPreparedAnswer(raw).inline[raw])
        let baseline = try AttributedString(markdown: raw, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        XCTAssertEqual(String(prepared.characters), String(baseline.characters))
        XCTAssertEqual(prepared.runs.compactMap(\.link), try [
            XCTUnwrap(URL(string: "https://example.org/fictional-plan")),
            XCTUnwrap(URL(string: "https://example.com/fictional-note")),
        ])
        XCTAssertTrue(prepared.runs.contains { $0.inlinePresentationIntent?.contains(.stronglyEmphasized) == true })
        XCTAssertTrue(prepared.runs.contains { $0.inlinePresentationIntent?.contains(.emphasized) == true })
        for run in prepared.runs {
            if run.link != nil { XCTAssertEqual(run.underlineStyle, .single) }
            else { XCTAssertNil(run.underlineStyle) }
        }
        // Undo only the visual cue, proving every other parsed attribute is retained.
        var withoutUnderlines = prepared
        for run in prepared.runs where run.link != nil {
            withoutUnderlines[run.range].underlineStyle = nil
        }
        XCTAssertEqual(withoutUnderlines, baseline)
    }

    func testEveryProseBlockStylesLinksWhileFencedCodeRemainsLiteral() {
        let code = "[literal code](https://example.com/fictional-code)"
        let raw =
            "# [Heading](https://example.com/heading)\n\n[Paragraph](https://example.com/paragraph)\n\n- [Bullet](https://example.com/bullet)\n1. [Numbered](https://example.com/numbered)\n> [Quote](https://example.com/quote)\n\n```text\n" +
            code + "\n```"
        let prepared = DesktopPreparedAnswer(raw)
        XCTAssertEqual(prepared.blocks, [
            .heading("[Heading](https://example.com/heading)"),
            .paragraph("[Paragraph](https://example.com/paragraph)"),
            .bullet("[Bullet](https://example.com/bullet)"),
            .numbered("1", "[Numbered](https://example.com/numbered)"),
            .quote("[Quote](https://example.com/quote)"),
            .code(code, language: "text"),
        ])
        XCTAssertEqual(prepared.inline.count, 5)
        for value in prepared.inline.values {
            let links = value.runs.filter { $0.link != nil }
            XCTAssertEqual(links.count, 1)
            XCTAssertTrue(links.allSatisfy { $0.underlineStyle == .single })
        }
        XCTAssertNil(prepared.inline[code], "Code is not parsed or styled as an actionable Markdown link")
    }

    /// A stream's last deltas can arrive in one burst just before the turn ends: every intermediate text is asked
    /// for at once, and what is shown must be the final text, link included.
    func testParseCatchesUpToTheLastTextOfABurst() async throws {
        let parse = DesktopAnswerParse()
        let final = "Maya's notes cover the plan. [Open the note](https://example.com/fictional-note)"
        var text = ""
        for character in final {
            text.append(character)
            parse.want(text)
        }
        await parse.settled()
        XCTAssertEqual(parse.parsed, final)
        XCTAssertEqual(parse.blocks, [.paragraph(final)])
        let value = try XCTUnwrap(parse.inline[final])
        XCTAssertEqual(String(value.characters), "Maya's notes cover the plan. Open the note")
        XCTAssertEqual(value.runs.compactMap(\.link), [try XCTUnwrap(URL(string: "https://example.com/fictional-note"))])
    }

    func testStreamingKeepsFormattedPrefixUntilLatestFrameAndFlushesAfterReattachment() async throws {
        let parse = DesktopAnswerParse()
        let lead = "A **stable** [reference](https://example.org/guide)"
        parse.want(lead, streaming: true)
        await parse.settled()
        let formatted = try XCTUnwrap(parse.inline[lead])
        let end = lead + "\n\n- First entry\n- Second entry"
        for length in lead.count ... end.count {
            parse.want(String(end.prefix(length)), streaming: true)
            XCTAssertEqual(parse.inline[lead], formatted)
        }
        await parse.settled()
        XCTAssertEqual(parse.parsed, end)
        XCTAssertEqual(parse.blocks, [.paragraph(lead), .bullet("First entry"), .bullet("Second entry")])
        XCTAssertEqual(parse.inline[lead], formatted)
        parse.want(end + " incomplete", streaming: true)
        parse.cancel()
        parse.want(end + " complete", streaming: true)
        await parse.settled()
        XCTAssertEqual(parse.blocks.last, .bullet("Second entry complete"))
        XCTAssertNil(parse.inline["Second entry"])
    }

    func testCachedInlineRunsRespectDestinationVisibilityEvenWhenTextDoesNotChange() async throws {
        let parse = DesktopAnswerParse()
        let link = "[Reference](https://example.org/guide)"
        parse.want(link)
        await parse.settled()
        let plain = try XCTUnwrap(parse.inline[link])
        XCTAssertEqual(String(plain.characters), "Reference")
        parse.want(link, showsDestinations: true)
        await parse.settled()
        let disclosed = try XCTUnwrap(parse.inline[link])
        XCTAssertTrue(String(disclosed.characters).contains("https://example.org/guide"))
    }

    func testANewerTextAskedForWhileParsingIsParsedAfterIt() async {
        let parse = DesktopAnswerParse()
        parse.want("The first half")
        parse.want("The first half and the end.")
        await parse.settled()
        XCTAssertEqual(parse.parsed, "The first half and the end.")
        parse.want("The first half and the end.")
        await parse.settled()
        XCTAssertEqual(parse.blocks, [.paragraph("The first half and the end.")])
    }

    /// A deep link to a note the app does not open reads as its text, never as raw Markdown or a dead link.
    func testALinkTheAppDoesNotOpenReadsAsItsText() throws {
        let raw = "See [Open the note](notes://showNote?identifier=FICTIONAL-0001) for details."
        let value = try XCTUnwrap(DesktopPreparedAnswer(raw).inline[raw])
        XCTAssertEqual(String(value.characters), "See Open the note for details.")
        XCTAssertTrue(value.runs.allSatisfy { $0.link == nil && $0.underlineStyle == nil })
    }

    /// An answer waiting for approval prints every address, and one the app does not open still reads.
    func testAnUnvouchedAnswerPrintsEveryAddress() throws {
        let raw = "Reply on [omnesis.example.com](https://collect.example.org/x) or [call](tel:+15550100123)."
        let value = try XCTUnwrap(DesktopPreparedAnswer(raw, showsDestinations: true).inline[raw])
        XCTAssertEqual(
            String(value.characters).filter { $0 != "\u{2066}" && $0 != "\u{2069}" },
            "Reply on omnesis.example.com (https://collect.example.org/x) or call (tel:+15550100123)."
        )
        XCTAssertEqual(value.runs.compactMap(\.link), [URL(string: "https://collect.example.org/x")])
    }

    /// Direction controls leave an answer under review, code included, and stay in an ordinary one.
    func testAnUnvouchedAnswerLosesItsDirectionControls() {
        let raw = "Pay \u{202E}knab\u{2069}\n\n```\n\u{2066}code\n```"
        XCTAssertEqual(DesktopPreparedAnswer(raw, showsDestinations: true).blocks, DesktopAnswerBlock.parse("Pay knab\n\n```\ncode\n```"))
        XCTAssertEqual(DesktopPreparedAnswer(raw).blocks, DesktopAnswerBlock.parse(raw))
    }

    func testPlainAndIncompleteMarkdownDoesNotInventLinkedOrUnderlinedRuns() throws {
        for raw in ["A fictional plain note.", "An unfinished [draft label]", "A literal `example` remains code."] {
            let value = try XCTUnwrap(DesktopPreparedAnswer(raw).inline[raw])
            let baseline = try AttributedString(markdown: raw, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
            XCTAssertEqual(value, baseline)
            XCTAssertTrue(value.runs.allSatisfy { $0.link == nil && $0.underlineStyle == nil })
        }
    }

    /// Prepared inline Text only: paired component rasters, not native chrome or the asynchronous answer lifecycle.
    func testPreparedInlineLinkCueRendersInBothComponentAppearances() async throws {
        let raw = "The [planning note](https://example.org/fictional-plan) retains **important context** beside ordinary text."
        let value = try XCTUnwrap(DesktopPreparedAnswer(raw).inline[raw])
        var appearances = 0
        try await DesktopSnapshotRenderer.render(
            Text(value).font(DesktopDesignTokens.Typography.body)
                .foregroundStyle(DesktopTheme.ink).tint(DesktopTheme.primary)
                .accessibilityIdentifier("prepared-answer-link-cue").padding(24),
            name: "prepared-answer-inline-link-cue", size: CGSize(width: 640, height: 160)
        ) { hosting in
            let text = try DesktopAccessibilityDriver.element("prepared-answer-link-cue", in: hosting)
            XCTAssertEqual(text.accessibilityTextValue() ?? text.accessibilityLabel(), String(value.characters))
            let frame = text.accessibilityFrame()
            let window = try XCTUnwrap(hosting.window)
            XCTAssertTrue([frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite))
            XCTAssertGreaterThan(frame.width, 0)
            XCTAssertGreaterThan(frame.height, 0)
            XCTAssertTrue(window.convertToScreen(hosting.convert(hosting.bounds, to: nil)).contains(frame))
            appearances += 1
        }
        XCTAssertEqual(appearances, 2)
    }
}
