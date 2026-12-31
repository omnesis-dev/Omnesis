// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop

/// Conversations of the pictured library, as it answers them when one is opened. A conversation still being answered
/// comes with the events that bring its page to that point.
enum DesktopGalleryAskAnswers {
    typealias Object = [String: Any]

    static let open = "POST /agent/sessions"

    static func json(_ value: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { return "null" }
        return String(bytes: data, encoding: .utf8) ?? "null"
    }

    static func conversation(
        _ id: String, _ title: String = "", messages: [Object], busy: Bool = false, events: [Object] = [], _ more: Object = [:]
    )
        -> PortalFixture.Reply {
        let session: Object = [
            "sessionId": id, "conversationId": id, "model": "fictional-chat", "backend": "home", "title": title,
            "messageCount": messages.count, "messages": messages, "busy": busy, "replayEvents": events.map { event in
                var event = event
                var payload = event["payload"] as? Object ?? [:]
                payload["sessionId"] = id
                if payload["messageId"] == nil { payload["messageId"] = "answer-live" }
                event["payload"] = payload
                return event
            },
        ]
        return .json(json(session.merging(more) { $1 }))
    }

    // MARK: Messages

    static func question(_ text: String) -> Object {
        ["role": "user", "parts": [["kind": "text", "text": text]]]
    }

    static func answer(_ text: String) -> Object {
        ["role": "assistant", "parts": [["kind": "text", "text": text]]]
    }

    /// What the assistant cites, as the two messages that record it.
    static func citing(_ citations: [Object]) -> [Object] {
        let calls = citations.enumerated().map { index, citation -> Object in
            ["kind": "tool_use", "toolCallId": "cite-\(index)", "tool": "annotate", "args": ["documentId": citation["documentId"] ?? ""]]
        }
        let results = citations.enumerated().map { index, citation -> Object in
            ["kind": "tool_result", "toolCallId": "cite-\(index)", "result": citation]
        }
        return [["role": "assistant", "parts": calls], ["role": "user", "parts": results]]
    }

    static func citation(_ ref: Object, _ said: Object) -> Object {
        ["kind": "annotate.recorded", "documentId": ref["documentId"] ?? "", "ref": ref].merging(said) { $1 }
    }

    /// A document of the library. `at` is its time, in UTC.
    static func document(_ id: String, _ title: String, _ source: String, _ type: String, at: String, _ more: Object = [:]) -> Object {
        let time = ISO8601DateFormatter().date(from: at)?.timeIntervalSince1970 ?? 0
        return [
            "documentId": id, "title": title, "sourceId": source,
            "sourceType": source.split(separator: ":").first.map(String.init) ?? source,
            "documentType": type, "ts": time * 1000,
        ].merging(more) { $1 }
    }

    // MARK: Events of an answer being written

    static func event(_ type: String, _ payload: Object = [:]) -> Object {
        ["type": "agent." + type, "payload": payload]
    }

    static func says(_ text: String) -> Object {
        event("text.delta", ["delta": text])
    }

    static func uses(_ tool: String, _ id: String, _ args: Object) -> Object {
        event("tool.start", ["toolCallId": id, "tool": tool, "args": args])
    }

    static func finds(_ id: String, _ query: String, _ documents: [Object]) -> Object {
        event("tool.result", ["toolCallId": id, "durationMs": 38, "result": found(query, documents)])
    }

    static func found(_ query: String, _ documents: [Object]) -> Object {
        ["kind": "search.results", "query": query, "durationMs": 38, "results": documents]
    }

    // MARK: What the library holds about the budget

    static var notes: Object {
        document("doc-4", "Planning meeting notes", "notes:local", "note", at: "2026-11-27T14:00:00Z")
    }

    static var meeting: Object {
        document("doc-5", "Budget review with the planning group", "calendar:maya", "event", at: "2026-11-27T15:30:00Z")
    }

    static var mail: Object {
        document(
            "doc-7", "Q4 budget review", "mail:maya", "email", at: "2026-11-30T09:15:00Z",
            ["url": "https://mail.example.org/messages/entry-0007"]
        )
    }

    static var sheet: Object {
        document("doc-8", "budget-2027.xlsx", "files:projects", "file", at: "2026-11-30T16:40:00Z", [
            "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ])
    }

    static var chat: Object {
        document("doc-20", "Planning group", "messages:local", "conversation", at: "2026-12-02T11:30:00Z")
    }

    static var offer: Object {
        document(
            "doc-12", "Two laptops for the studio", "mail:maya", "email", at: "2026-12-04T08:20:00Z",
            ["url": "https://mail.example.org/messages/entry-0012"]
        )
    }

    /// More documents than an activity has time to show.
    static var many: [Object] {
        [notes, mail, meeting, sheet, chat, offer] + [
            document("doc-31", "Travel policy", "notes:local", "note", at: "2026-10-12T10:00:00Z"),
            document("doc-32", "Training plan for January", "files:projects", "file", at: "2026-10-20T10:00:00Z"),
            document("doc-33", "Re: Figures for the board", "mail:maya", "email", at: "2026-11-02T10:00:00Z"),
            document("doc-34", "Board meeting", "calendar:maya", "event", at: "2026-11-05T10:00:00Z"),
            document("doc-35", "Office supplies", "notes:local", "note", at: "2026-11-09T10:00:00Z"),
            document("doc-36", "Spending by quarter", "files:projects", "file", at: "2026-11-12T10:00:00Z"),
        ]
    }

    static let budgetQuestion = "What did we agree about the Q4 budget?"

    static let budgetAnswer = """
    The planning group **agreed the Q4 budget on 27 November**. Three points changed since the first draft:

    - Travel stays flat next year.
    - The studio gets **two new laptops**; the offer is valid until 18 December.
    - Training moves to January.

    David Lin still has to confirm the figures for travel.
    """

    static var budgetCitations: [Object] {
        [
            citation(notes, ["quote": "Travel stays flat next year. Training moves to January."]),
            citation(meeting, ["note": "The meeting in which the budget was agreed"]),
            citation(mail, ["quote": "The planning group agreed the Q4 budget. Maya Reeves owns the first draft."]),
            citation(sheet, ["note": "The figures by quarter, with travel unchanged"]),
            citation(chat, ["quote": "Can we still get the two laptops?", "quoteAuthor": "Jamie Lopez"]),
            citation(chat, ["quote": "Yes, they are in the budget.", "quoteAuthor": "Maya Reeves", "quoteIsSelf": true]),
            citation(offer, ["quote": "Our offer for two laptops is valid until 18 December.", "note": "The date by which to order"]),
        ]
    }

    static var budget: PortalFixture.Reply {
        conversation(
            "conversation-1", "Q4 budget review",
            messages: [question(budgetQuestion)] + citing(budgetCitations) + [answer(budgetAnswer)]
        )
    }
}

extension DesktopGalleryPage {
    /// Opens a conversation as the sidebar does, once the window has connected Ask to the library.
    func open(conversation id: String) async throws {
        try await waits(for: "Ask to open " + id) {
            let context = store.apiContext
            let chat = store.askChat(for: context)
            chat.show(conversation: id, in: context)
            return chat.selectedConversationId == id
        }
    }
}
