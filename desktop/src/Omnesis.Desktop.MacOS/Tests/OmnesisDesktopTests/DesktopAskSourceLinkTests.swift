// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// A cited document's open-in-source mark: shown only when the citation carries a link an app can open, and
/// opening exactly that link. Every document here is invented.
@MainActor
final class DesktopAskSourceLinkTests: XCTestCase {
    func testOnlyLinksAnAppCanOpenCount() {
        XCTAssertEqual(ItemAddress.original("https://notes.example.com/plan")?.absoluteString, "https://notes.example.com/plan")
        XCTAssertNotNil(ItemAddress.original("notion://www.notion.so/example-page"))
        XCTAssertNotNil(ItemAddress.original("things:///show?id=example"))
        XCTAssertNotNil(ItemAddress.original("message:%3Cexample@example.com%3E"))
        for refused in [nil, "", "plain words", "file:///Users/example/plan.pdf", "data:text/plain,hi",
                        "javascript:alert(1)", "about:blank", "https://example.com/a b", "1https://example.com"] {
            XCTAssertNil(ItemAddress.original(refused), refused ?? "nil")
        }
    }

    func testACardWithALinkOpensItAndOneWithoutShowsNoMark() async throws {
        let events = try JSONDecoder().decode([AgentTrailEvent].self, from: Data(#"""
        [
          {"eventId":"event-plan","at":"2025-09-01T12:00:00.000Z","kind":"document","attachments":[],"people":[],"related":[],
           "doc":{"documentId":"doc-plan","title":"Spring plan","sourceId":"example-notes:work",
                  "sourceUrl":"https://notes.example.com/plan","documentType":"note"}},
          {"eventId":"event-chat","at":"2025-09-02T12:00:00.000Z","kind":"document","attachments":[],"people":[],"related":[],
           "doc":{"documentId":"doc-chat","title":"Planning group","sourceId":"example-chat:team","documentType":"conversation"}},
          {"eventId":"event-file","at":"2025-09-03T12:00:00.000Z","kind":"document","attachments":[],"people":[],"related":[],
           "doc":{"documentId":"doc-file","title":"Budget.xlsx","sourceId":"example-notes:work",
                  "sourceUrl":"file:///Users/example/Budget.xlsx","documentType":"note"}}
        ]
        """#.utf8))
        var opened: [URL] = []
        let timeline = AskTimeline(
            events: events, annotations: AgentTrailAnnotations(), accent: { _ in .gray }, open: { _ in },
            openSource: { opened.append($0) }
        )
        try await DesktopSnapshotRenderer.render(
            timeline.padding(12).environment(DesktopSourceArtwork()).environment(DesktopStore.preview()).omnesisTheme()
                .background(DesktopTheme.canvas),
            name: "ask-timeline-open-in-source", size: CGSize(width: 420, height: 320)
        ) { view in
            XCTAssertNil(try? DesktopAccessibilityDriver.element("chat-document-source-doc-chat", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("chat-document-source-doc-file", in: view))
            let mark = try DesktopAccessibilityDriver.element("chat-document-source-doc-plan", in: view)
            XCTAssertEqual(mark.accessibilityLabel(), "Open Spring plan in source")
            let title = try DesktopAccessibilityDriver.element("chat-document-doc-plan", in: view)
            // Right after the title, never pinned to the far edge.
            XCTAssertLessThan(mark.accessibilityFrame().minX - title.accessibilityFrame().maxX, 24)
            XCTAssertLessThan(abs(mark.accessibilityFrame().midY - title.accessibilityFrame().midY), 10)
            try DesktopAccessibilityDriver.press("chat-document-source-doc-plan", in: view)
        }
        // Pressed once in each appearance the renderer draws.
        XCTAssertFalse(opened.isEmpty)
        XCTAssertEqual(Set(opened.map(\.absoluteString)), ["https://notes.example.com/plan"])
    }
}
