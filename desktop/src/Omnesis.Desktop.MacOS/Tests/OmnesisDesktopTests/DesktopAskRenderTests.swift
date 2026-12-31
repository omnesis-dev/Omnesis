// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Renders the Ask page in the states people see most, in light and dark, from conversations fed through the
/// shared engine exactly as the gateway sends them. Every name, document and source here is invented.
@MainActor
final class DesktopAskRenderTests: XCTestCase {
    private static let session = "fixture-session"
    private static let size = CGSize(width: 1080, height: 740)

    /// Each family's accent colour, which tints its stretch of the citation timeline.
    private static let accents = ["example-mail": "#3467C5", "example-chat": "#297D62", "example-notes": "#B8860B"]

    /// Three invented source families, each with its own drawn mark in the format descriptors ship: an SVG data URI.
    private static let marks = [
        "example-mail": mark("#3467C5", #"<rect x="5" y="7" width="14" height="10" rx="1.5"/><path d="M5 8.5l7 5 7-5"/>"#),
        "example-chat": mark(
            "#297D62",
            #"<path d="M6 7h12a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 18 16h-7l-4 3v-3H6a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 6 7z"/>"#
        ),
        "example-notes": mark("#B8860B", #"<rect x="6.5" y="5" width="11" height="14" rx="1.5"/><path d="M9 9h6M9 12h6M9 15h4"/>"#),
    ]

    private static func mark(_ tint: String, _ glyph: String) -> String {
        let svg = """
        <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">\
        <rect width="24" height="24" rx="6" fill="\(tint)"/>\
        <g fill="none" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">\(glyph)</g></svg>
        """
        return "data:image/svg+xml;base64," + Data(svg.utf8).base64EncodedString()
    }

    private func store() throws -> DesktopStore {
        let store = DesktopStore.preview()
        let descriptors = [("example-mail", "Example Mail"), ("example-chat", "Example Chat"), ("example-notes", "Example Notes")]
            .map { id, name in
                #"{"id":"\#(id)","name":"\#(name)","description":"Invented","hasAuthFlow":false,"hasDiscover":false,"icon":{"imageDataUri":"\#(Self.marks[id]!)","color":"\#(Self.accents[id]!)"}}"#
            }
        store.descriptors = try JSONDecoder().decode([DesktopDescriptor].self, from: Data("[\(descriptors.joined(separator: ","))]".utf8))
        return store
    }

    /// The marks decode, so the renders below show each source's own icon rather than the generic fallback.
    func testSourceMarksDecode() {
        for (id, uri) in Self.marks {
            XCTAssertNotNil(DesktopIdentityImageCache.image(for: uri), id)
        }
    }

    private static let refs = #"""
    [
      {"documentId":"doc-mail","sourceType":"example-mail","sourceId":"example-mail:maya","title":"Re: Draft review on Thursday",
       "snippet":"Maya Reeves moved the review to Thursday at 15:00.","ts":1767600000000},
      {"documentId":"doc-chat","sourceType":"example-chat","sourceId":"example-chat:team","title":"Planning group",
       "snippet":"Jamie Lopez: I can take the first draft.","ts":1767686400000},
      {"documentId":"doc-notes","sourceType":"example-notes","sourceId":"example-notes:work","title":"Project outline",
       "snippet":"Open questions for the planning session.","ts":1767772800000}
    ]
    """#

    private func messages(_ json: String) throws -> [ChatMessage] {
        try JSONDecoder().decode([ChatMessage].self, from: Data(json.utf8))
    }

    private func event(_ type: String, _ payload: String) throws -> AgentEvent {
        try JSONDecoder().decode(AgentEvent.self, from: Data(#"{"type":"\#(type)","payload":\#(payload)}"#.utf8))
    }

    private func conversation(_ history: [ChatMessage]) async -> DesktopChat {
        let chat = DesktopChat()
        chat.sessionId = Self.session
        await chat.engine.applyHostedSession(CreateSessionResponse(
            sessionId: Self.session, model: "fictional-model", backend: "fixture", title: "Latest messages", messages: history
        ))
        return chat
    }

    private func render(_ chat: DesktopChat, name: String, validate: ((NSView) throws -> Void)? = nil) async throws {
        try await DesktopSnapshotRenderer.render(
            DesktopAskView(initialChat: chat).environment(store()).environment(\.askActivityFrozen, true),
            name: name, size: Self.size, validate: validate
        )
    }

    func testSelectingAnotherConversationReplacesThePreviousTranscriptImmediately() async throws {
        let chat = try await conversation(messages(#"[{"role":"user","parts":[{"kind":"text","text":"Previous question"}]}]"#))
        chat.show(conversation: "another-thread", in: nil)
        try await render(chat, name: "ask-history-loading") { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("chat-history-loading", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Previous question", in: view))
            for id in ["chat-input", "chat-transcript", "chat-empty-title", "chat-evidence"] {
                XCTAssertNil(try? DesktopAccessibilityDriver.element(id, in: view))
            }
        }
    }

    func testLiveToolRowsMidAnswer() async throws {
        let chat =
            try await conversation(
                messages(#"[{"role":"user","parts":[{"kind":"text","text":"What are the latest messages I received?"}]}]"#)
            )
        let live = #""sessionId":"\#(Self.session)","messageId":"a-live""#
        for (type, payload) in [
            ("agent.message.start", "{\(live)}"),
            ("agent.thinking.delta", #"{\#(live),"delta":"Looking for messages from the last few days across mail and chat."}"#),
            ("agent.tool.input_start", #"{\#(live),"toolCallId":"search-1","tool":"search_documents"}"#),
            (
                "agent.tool.start",
                #"{\#(live),"toolCallId":"search-1","tool":"search_documents","args":{"query":"messages received this week","filters":{"sourceIds":["example-chat:team"]}}}"#
            ),
            (
                "agent.tool.result",
                #"{\#(live),"toolCallId":"search-1","durationMs":38,"result":{"kind":"search.results","query":"messages received this week","durationMs":38,"results":\#(Self.refs)}}"#
            ),
        ] {
            try await chat.engine.receiveHostedEvent(event(type, payload))
        }
        chat.busy = true
        try await render(chat, name: "ask-live-tools") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("ask-tool-activity", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("chat-working", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("messages received this week", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chat-stop", in: view))
        }
    }

    func testFinishedAnswerWithCitations() async throws {
        let quote = "Maya Reeves moved the review to Thursday at 15:00."
        let chat = try await conversation(messages(#"""
        [
          {"role":"user","parts":[{"kind":"text","text":"What are the latest messages I received?"}]},
          {"role":"assistant","parts":[{"kind":"tool_use","toolCallId":"search-1","tool":"search_documents","args":{"query":"messages received this week"}}]},
          {"role":"user","parts":[{"kind":"tool_result","toolCallId":"search-1","result":{"kind":"search.results","query":"messages received this week","durationMs":38,"results":\#(
              Self
                  .refs
        )}}]},
          {"role":"assistant","parts":[
            {"kind":"tool_use","toolCallId":"cite-1","tool":"annotate","args":{"documentId":"doc-mail","quote":"\#(quote)"}},
            {"kind":"tool_use","toolCallId":"cite-2","tool":"annotate","args":{"documentId":"doc-chat","quote":"I can take the first draft."}}
          ]},
          {"role":"user","parts":[
            {"kind":"tool_result","toolCallId":"cite-1","result":{"kind":"annotate.recorded","documentId":"doc-mail","ref":\#(Self
            .ref(0)),"quote":"\#(quote)"}},
            {"kind":"tool_result","toolCallId":"cite-2","result":{"kind":"annotate.recorded","documentId":"doc-chat","ref":\#(Self
            .ref(1)),"quote":"I can take the first draft."}}
          ]},
          {"role":"assistant","parts":[{"kind":"text","text":"You received two messages that need you this week.\n\n- **Maya Reeves** moved the draft review to **Thursday at 15:00**.\n- **Jamie Lopez** offered to write the first draft.\n\n| From | About | When |\n| --- | --- | --- |\n| Maya Reeves | Draft review | Mon |\n| Jamie Lopez | First draft | Tue |\n\nNothing else asks for a reply."}]}
        ]
        """#))
        try await render(chat, name: "ask-answer-citations") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Answer from Omnesis", in: view))
            XCTAssertEqual(try DesktopAccessibilityDriver.element("chat-citations", in: view).accessibilityLabel(), "2 citations")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Nothing else asks for a reply.", in: view))
        }
    }

    /// The citations dock beside the answer as the same timeline the portal and phone apps show: day headings,
    /// a rail in each source's colour, the agent's note, a barred passage from a file and chat bubbles from a
    /// conversation, with the person's own words on the right.
    func testCitationTimelineBesideTheAnswer() async throws {
        let refs = #"""
        [
          {"documentId":"doc-plan","sourceType":"example-notes","sourceId":"example-notes:work","documentType":"file",
           "title":"Spring plan.pdf","mimeType":"application/pdf","ts":1756728000000},
          {"documentId":"doc-mail","sourceType":"example-mail","sourceId":"example-mail:maya","documentType":"email",
           "title":"Re: Draft review on Thursday","ts":1756729200000},
          {"documentId":"doc-chat","sourceType":"example-chat","sourceId":"example-chat:team","documentType":"conversation",
           "title":"Planning group","ts":1757764800000}
        ]
        """#
        let all = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(refs.utf8)) as? [[String: Any]])
        func ref(_ index: Int) throws -> String {
            try XCTUnwrap(String(bytes: JSONSerialization.data(withJSONObject: all[index]), encoding: .utf8))
        }
        let chat = try await conversation(messages(#"""
        [
          {"role":"user","parts":[{"kind":"text","text":"Is the spring plan on track?"}]},
          {"role":"assistant","parts":[
            {"kind":"tool_use","toolCallId":"cite-1","tool":"annotate","args":{"documentId":"doc-plan"}},
            {"kind":"tool_use","toolCallId":"cite-2","tool":"annotate","args":{"documentId":"doc-mail"}},
            {"kind":"tool_use","toolCallId":"cite-3","tool":"annotate","args":{"documentId":"doc-chat"}},
            {"kind":"tool_use","toolCallId":"cite-4","tool":"annotate","args":{"documentId":"doc-chat"}}
          ]},
          {"role":"user","parts":[
            {"kind":"tool_result","toolCallId":"cite-1","result":{"kind":"annotate.recorded","documentId":"doc-plan","ref":\#(ref(0)),
             "quote":"Three milestones: outline, first draft, review."}},
            {"kind":"tool_result","toolCallId":"cite-2","result":{"kind":"annotate.recorded","documentId":"doc-mail","ref":\#(ref(1)),
             "note":"Maya moved the review, which sets the new date"}},
            {"kind":"tool_result","toolCallId":"cite-3","result":{"kind":"annotate.recorded","documentId":"doc-chat","ref":\#(ref(2)),
             "quote":"I can take the first draft this week.","quoteAuthor":"Jamie Lopez"}},
            {"kind":"tool_result","toolCallId":"cite-4","result":{"kind":"annotate.recorded","documentId":"doc-chat","ref":\#(ref(2)),
             "quote":"Thanks, that keeps us on plan.","quoteAuthor":"Sarah Mendez","quoteIsSelf":true,"note":"The plan's owner agreed"}}
          ]},
          {"role":"assistant","parts":[{"kind":"text","text":"**On track.** The outline is done, Jamie Lopez has the first draft and the review moved to Thursday."}]}
        ]
        """#))
        try await render(chat, name: "ask-citation-timeline") { view in
            // Wide enough to dock: the timeline stands beside the answer without being opened, with no close button.
            XCTAssertNil(try? DesktopAccessibilityDriver.element("chat-sources-close", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chat-document-doc-plan", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chat-document-doc-chat", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("MON · SEP 1, 2025", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("I can take the first draft this week.", in: view))
            XCTAssertEqual(try DesktopAccessibilityDriver.element("chat-citations", in: view).accessibilityLabel(), "4 citations")
        }
    }

    /// Day headings read the same as on the portal; times as this Mac writes them.
    func testTimelineDatesMatchThePortal() throws {
        // Midday UTC is the same calendar day in every time zone a test host runs in.
        XCTAssertEqual(AskTimelineFormat.dayLabel("2025-09-13T12:00:00.000Z"), "SAT · SEP 13, 2025")
        XCTAssertEqual(AskTimelineFormat.dayLabel("2025-09-13T12:00:00Z"), "SAT · SEP 13, 2025")
        XCTAssertEqual(AskTimelineFormat.dayKey("2025-09-13T10:10:00.000Z"), "2025-09-13")
        XCTAssertEqual(AskTimelineFormat.dayLabel(nil), "—")
        XCTAssertNil(AskTimelineFormat.time("not a date"))
        // One moment, in a zone away from UTC, on a 12-hour and a 24-hour clock of the same language.
        let zone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        var clock = Locale.Components(identifier: "en_US")
        for (cycle, expected) in [(Locale.HourCycle.oneToTwelve, "2:05 PM"), (.zeroToTwentyThree, "14:05")] {
            clock.hourCycle = cycle
            let shown = AskTimelineFormat.time("2026-03-14T18:05:00Z", timeZone: zone, locale: Locale(components: clock))
            XCTAssertEqual(shown?.replacingOccurrences(of: "\u{202F}", with: " "), expected)
        }
    }

    func testDeepResearchReport() async throws {
        let chat = try await conversation(messages(#"""
        [
          {"role":"user","parts":[{"kind":"text","text":"Where does the planning project stand?"}]},
          {"role":"assistant","parts":[
            {"kind":"tool_use","toolCallId":"cite-1","tool":"annotate","args":{"documentId":"doc-notes"}},
            {"kind":"tool_use","toolCallId":"cite-2","tool":"annotate","args":{"documentId":"doc-mail"}},
            {"kind":"tool_use","toolCallId":"cite-3","tool":"annotate","args":{"documentId":"doc-chat"}}
          ]},
          {"role":"user","parts":[
            {"kind":"tool_result","toolCallId":"cite-1","result":{"kind":"annotate.recorded","documentId":"doc-notes","ref":\#(Self
            .ref(2)),"quote":"Open questions for the planning session."}},
            {"kind":"tool_result","toolCallId":"cite-2","result":{"kind":"annotate.recorded","documentId":"doc-mail","ref":\#(Self
            .ref(0)),"quote":"Maya Reeves moved the review to Thursday at 15:00."}},
            {"kind":"tool_result","toolCallId":"cite-3","result":{"kind":"annotate.recorded","documentId":"doc-chat","ref":\#(Self
            .ref(1)),"quote":"I can take the first draft."}}
          ]},
          {"role":"assistant","parts":[{"kind":"text","text":"## Summary\n\nThe planning project is on track for a first review this week. The outline is settled, the review is booked and a first draft has an owner.\n\n## What is decided\n\n1. The review moves to **Thursday at 15:00**.\n2. Jamie Lopez writes the first draft.\n   - It covers the confirmed decisions only.\n   - Open questions stay in the outline.\n\n## Still open\n\n| Question | Raised in | Owner |\n| --- | --- | --- |\n| Final deadline | Project outline | Not set |\n| Wider group invite | Planning group | Maya Reeves |\n\n> The notes do not record a final deadline, so confirm one before treating it as fixed.\n\n```text\nNext step: review on Thursday\n```"}]}
        ]
        """#))
        try await render(chat, name: "ask-deep-research-report") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Still open", in: view))
            XCTAssertEqual(try DesktopAccessibilityDriver.element("chat-citations", in: view).accessibilityLabel(), "3 citations")
        }
    }

    func testDeepResearchWorkspaceWhileResearching() async throws {
        let chat = await conversation([])
        let placeholder = chat.engine.presentHostedSend(text: "Where does the planning project stand?", deepResearch: true)
        chat.engine.confirmHostedSend(placeholderId: placeholder, userMessageId: "u-1")
        chat.busy = true
        let live = #""sessionId":"\#(Self.session)","messageId":"a-live""#
        try await chat.engine.receiveHostedEvent(event("agent.message.start", "{\(live)}"))
        let researchers = [
            ("r-mail", "Mail", "Read the review thread", "Find every message about the draft review"),
            ("r-chat", "Chat", "Follow the planning group", "Summarise who offered to do what"),
            ("r-notes", "Notes", "Check the outline", "List the questions still open"),
        ]
        for (index, researcher) in researchers.enumerated() {
            let (id, specialist, title, task) = researcher
            try await chat.engine.receiveHostedEvent(event("agent.subagent.spawned", #"""
            {"sessionId":"\#(Self.session)","subagentId":"\#(id)","specialist":"\#(specialist)","title":"\#(title)","task":"\#(task)"}
            """#))
            try await chat.engine.receiveHostedEvent(event("agent.subagent.event", #"""
            {"sessionId":"\#(Self
                .session)","subagentId":"\#(id)","specialist":"\#(specialist)","event":{"type":"agent.tool.result","payload":
              {"sessionId":"\#(id)","messageId":"m-\#(id)","toolCallId":"s-\#(id)","durationMs":20,
               "result":{"kind":"search.results","query":"\#(task)","durationMs":20,"results":[\#(Self.ref(index))]}}}}
            """#))
        }
        try await render(chat, name: "ask-deep-research-working") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chat-research", in: view))
        }
    }

    /// The model header draws the provider's monochrome mark in the text colour of each appearance.
    func testModelHeaderShowsProviderMark() async throws {
        let artwork = DesktopSourceArtwork()
        artwork.setProviderMark(
            #"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2l9 5v10l-9 5-9-5V7z"/></svg>"#,
            for: "example-ai"
        )
        XCTAssertNotNil(artwork.providerMark("example-ai", dark: false))
        let model = ModelDisplay(
            providerId: "example-ai",
            providerLabel: "Example AI",
            modelName: "Fictional Model",
            available: true,
            configured: true,
            confidential: true
        )
        try await DesktopSnapshotRenderer.render(
            VStack {
                AskModelHeader(model: model, centered: true)
                AskModelHeader(model: model, next: true)
            }
            .padding(12).environment(artwork).omnesisTheme()
                .background(DesktopTheme.canvas),
            name: "ask-model-header", size: CGSize(width: 380, height: 88)
        )
    }

    private static func ref(_ index: Int) -> String {
        let all = try? JSONSerialization.jsonObject(with: Data(refs.utf8)) as? [[String: Any]]
        let data = try? JSONSerialization.data(withJSONObject: all?[index] ?? [:])
        return data.flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }
}
