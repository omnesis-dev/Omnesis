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

    /// Three invented source families, each with its own colours, so rows show distinct icons.
    private func store() throws -> DesktopStore {
        let store = DesktopStore.preview()
        store.descriptors = try JSONDecoder().decode([DesktopDescriptor].self, from: Data(#"""
        [
          {"id":"example-mail","name":"Example Mail","description":"Invented mail","hasAuthFlow":false,"hasDiscover":false,
           "icon":{"color":"#FFFFFF","bgColor":"#3467C5"}},
          {"id":"example-chat","name":"Example Chat","description":"Invented chat","hasAuthFlow":false,"hasDiscover":false,
           "icon":{"color":"#FFFFFF","bgColor":"#297D62"}},
          {"id":"example-notes","name":"Example Notes","description":"Invented notes","hasAuthFlow":false,"hasDiscover":false,
           "icon":{"color":"#20242B","bgColor":"#E8C66A"}}
        ]
        """#.utf8))
        return store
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
                #"{\#(live),"toolCallId":"search-1","tool":"search_documents","args":{"query":"messages received this week"}}"#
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
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chat-citation-doc-mail", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chat-citation-doc-chat", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Nothing else asks for a reply.", in: view))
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
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chat-citation-doc-notes", in: view))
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

    private static func ref(_ index: Int) -> String {
        let all = try? JSONSerialization.jsonObject(with: Data(refs.utf8)) as? [[String: Any]]
        let data = try? JSONSerialization.data(withJSONObject: all?[index] ?? [:])
        return data.flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }
}
