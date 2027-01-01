// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window while an answer is written, when one ends early, and with conversations of before.
@MainActor
final class DesktopGalleryAskLiveTests: XCTestCase {
    private typealias Library = DesktopGalleryLibrary
    private typealias Ask = DesktopGalleryAskAnswers
    private typealias Object = DesktopGalleryAskAnswers.Object

    /// Opens one of the sidebar's conversations, which the library answers with `reply`.
    private func photograph(
        _ name: String, opening id: String = "conversation-1", _ reply: PortalFixture.Reply, _ extra: DesktopGalleryLibrary.Answers = [:],
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-ask-" + name, activityHeld: true) {
            try await Library([Ask.open: reply].merging(Library.colours) { $1 }.merging(extra) { $1 }).at(.ask)
        } prepare: { page in
            try await page.open(conversation: id)
            try await prepare(page)
        }
    }

    /// The budget conversation at some point of its answer.
    private func live(_ events: [Object], busy: Bool = true) -> PortalFixture.Reply {
        Ask.conversation(
            "conversation-1", "Q4 budget review", messages: [Ask.question(Ask.budgetQuestion)], busy: busy,
            events: [Ask.event("message.start")] + events
        )
    }

    // MARK: At work

    func testThinking() async throws {
        try await photograph("thinking", live([
            Ask.event(
                "thinking.delta",
                ["delta": "The budget was discussed in a meeting and by mail. Looking at both, and at who decided."]
            ),
        ])) { page in
            try await page.shows("Looking at both")
        }
    }

    /// The short-lived rows of tools at work: what each looks for, and the documents rolling past as they are found.
    func testToolsAtWork() async throws {
        try await photograph("tool", live([
            Ask.uses("search_documents", "search-1", ["query": "Q4 budget", "filters": ["sourceIds": ["mail:maya"]]]),
        ])) { page in
            try await page.shows(id: "ask-tool-activity")
        }
        try await photograph("tool-found", live([
            Ask.says("I’ll look at the meeting, and at what was written since.\n\n"),
            Ask.uses("search_documents", "search-1", ["query": "Q4 budget"]),
            Ask.finds("search-1", "Q4 budget", Ask.many),
        ])) { page in
            try await page.shows(id: "ask-tool-activity")
        }
        func child(_ index: Int, _ query: String, _ found: [Object]? = nil) -> [Object] {
            let start = Ask.event("tool.child.start", [
                "toolCallId": "many-1", "childIndex": index, "tool": "search_documents", "argsSummary": query,
            ])
            guard let found else { return [start] }
            return [start, Ask.event("tool.child.result", [
                "toolCallId": "many-1", "childIndex": index, "result": Ask.found(query, found),
            ])]
        }
        let queries = ["Q4 budget decision", "laptops for the studio", "travel next year", "training in January"]
        let every = Ask.many
        try await photograph("tools-together", live([
            Ask.says("The meeting of 27 November settled most of it. I’m checking what changed afterwards.\n\n"),
            Ask.uses("search_many", "many-1", ["queries": queries.map { ["query": $0] }]),
        ] + child(0, queries[0], every) + child(1, queries[1], every.reversed()) + child(2, queries[2], Array(every[6...] + every[..<6]))
            + child(3, queries[3]))) { page in
                try await page.shows("settled most of it")
                try await page.shows(id: "ask-tool-activity")
            }
    }

    func testRecallContext() async throws {
        let question = Ask.budgetQuestion
        let documents: [Object] = [
            ["kind": "document", "ref": Ask.notes, "document": ["content": "Travel stays flat next year. Training moves to January."]],
            ["kind": "document", "ref": Ask.mail, "document": ["content": "The planning group agreed the Q4 budget."]],
        ]
        let states: [(String, Object?)] = [
            ("running", nil),
            ("opened", ["kind": "document.batch", "items": documents]),
            ("survey", Ask.found(question, [Ask.notes, Ask.mail])),
            ("empty", ["kind": "document.batch", "items": []]),
            ("failed", ["kind": "error", "code": "recall_unavailable", "message": "Unavailable"]),
        ]
        for (name, result) in states {
            var events = [Ask.uses("knowledge_recall", "recall", ["question": question, "survey": name == "survey"])]
            if let result {
                events.append(Ask.event("tool.result", ["toolCallId": "recall", "durationMs": 38, "result": result]))
            }
            try await photograph("recall-" + name, live(events)) { page in
                try await page.shows(id: "ask-tool-activity")
                try await page.shows("Recall context")
            }
        }
    }

    func testDeepResearch() async throws {
        func plan(_ done: Int) -> Object {
            let steps = ["Find the venues that were discussed", "Compare prices and dates", "Check who can come", "Write the report"]
            let items = steps.enumerated().map { index, label in
                ["id": "\(index)", "label": label, "status": index < done ? "done" : index == done ? "in_progress" : "pending"]
            }
            let result: Object = ["kind": "plan.updated", "items": items]
            return Ask.event("tool.result", ["toolCallId": "plan-1", "durationMs": 4, "result": result])
        }
        func researcher(_ id: String, _ title: String, _ documents: [Object], done: Bool = false)
            -> [Object] {
            let who: Object = ["subagentId": id, "specialist": "researcher"]
            let payload: Object = ["toolCallId": "s-" + id, "durationMs": 20, "result": Ask.found(title, documents)]
            let step: Object = ["type": "agent.tool.result", "payload": payload]
            let events = [
                Ask.event("subagent.spawned", who.merging(["title": title, "task": title]) { $1 }),
                Ask.event("subagent.event", who.merging(["event": step]) { $1 }),
            ]
            return done ? events + [Ask.event("subagent.result", who.merging(["status": "complete", "summary": ""]) { $1 })] : events
        }
        try await photograph("deep-research", Ask.conversation(
            "conversation-1", "Q4 budget review", messages: [Ask.question("Compare what we planned for 2027 with what we spent this year")],
            busy: true, events: [Ask.event("message.start"), plan(1)]
                + researcher("r1", "Read the figures", [Ask.sheet, Ask.notes, Ask.mail], done: true)
                + researcher("r2", "Follow the discussion", [Ask.chat, Ask.meeting])
                + researcher("r3", "Check the offers", [Ask.offer])
        )) { page in
            try await page.shows(id: "chat-research")
            try await page.shows(id: "chat-plan")
            try await page.shows("Done · 3 documents")
        }
        let report = """
        ## Summary

        Spending in 2026 stayed **4% under** what was planned. The plan for 2027 keeps the total and moves training to the first quarter.

        ## By category

        | Category | Planned 2027 | Spent 2026 |
        | --- | --- | --- |
        | Travel | 12,000 | 11,400 |
        | Equipment | 6,500 | 4,900 |
        | Training | 5,000 | 5,200 |

        ## Still open

        1. David Lin confirms the figures for travel.
        2. The offer for two laptops ends on **18 December**.

        > The notes give no figure for events, so none is compared here.
        """
        try await photograph("report", Ask.conversation(
            "conversation-1", "Q4 budget review",
            messages: [Ask.question("Compare what we planned for 2027 with what we spent this year")] + Ask.citing(Ask.budgetCitations)
                + [Ask.answer(report)]
        )) { page in
            try await page.shows("no figure for events")
            try await page.shows(id: "chat-document-doc-4")
        }
    }

    func testAnswering() async throws {
        let partial = Ask.says("""
        The planning group **agreed the Q4 budget on 27 November**. Three points changed since the first draft:

        - Travel stays flat next year.
        - The studio gets two new
        """)
        try await photograph("writing", live([partial])) { page in
            try await page.shows("Travel stays flat")
            try await page.shows(id: "chat-stop")
        }
        let controls = "GET /agent/sessions/conversation-1/controls"
        try await photograph("follow-up", live([partial]), [controls: .json("""
        {"busy":true,"queuedMessages":[{"id":"q1","text":"And who confirms the figures?","status":"queued"}],
         "capabilities":{"coalescedQueue":true,"queueSendNow":true}}
        """)]) { page in
            try await page.shows("And who confirms the figures?")
            try await page.type("Is there a date for that?", into: "chat-input")
            try await page.shows(id: "chat-send")
        }
        try await photograph("cannot-stop", live([partial]), [
            "POST /agent/sessions/conversation-1/cancel": .status(500, #"{"error":"unavailable"}"#),
        ]) { page in
            try await page.shows("Travel stays flat")
            try await page.press("chat-stop")
            try await page.shows("be stopped")
        }
        try await photograph("interrupted", live([partial]), ["GET /agent/events": .status(500, #"{"error":"unavailable"}"#)]) { page in
            try await page.shows("Travel stays flat")
            try await page.shows("Reconnecting")
        }
    }

    func testTheAssistantAsksBack() async throws {
        let asked = Ask.conversation("conversation-1", "Q4 budget review", messages: [
            Ask.question("Send me the budget"), Ask.answer("There are two budgets in your library."),
        ])
        try await photograph("choice", asked, ["GET /agent/sessions/conversation-1/controls": .json("""
        {"busy":false,"queuedMessages":[],"capabilities":{"coalescedQueue":true,"queueSendNow":true},
         "pendingClarification":{"id":"k1","question":"Which budget do you mean?",
          "choices":[{"label":"The Q4 budget"},{"label":"The plan for 2027"}]}}
        """)]) { page in
            try await page.shows("Which budget do you mean?")
        }
    }

    func testAnAnswerThatMadeAWatch() async throws {
        let made: Object = [
            "kind": "watch.upserted", "watchId": "watch-1", "name": "Laptop offer", "action": "created", "enabled": true,
            "summary": "When the studio’s offer for two laptops changes or is about to end",
        ]
        let call: Object = ["kind": "tool_use", "toolCallId": "w1", "tool": "watch_create", "args": Object()]
        try await photograph("watch", Ask.conversation("conversation-1", "Q4 budget review", messages: [
            Ask.question("Tell me if the offer for the laptops changes"),
            ["role": "assistant", "parts": [call]], [
                "role": "user",
                "parts": [["kind": "tool_result", "toolCallId": "w1", "result": made] as Object],
            ],
            Ask.answer("I’ll tell you when the offer changes, and two days before it ends."),
        ])) { page in
            try await page.shows("Laptop offer")
            try await page.shows("two days before it ends")
        }
    }

    // MARK: An answer that ended early

    private func ended(_ reason: String, _ failure: Object? = nil, after text: String? = nil) -> PortalFixture
        .Reply {
        let said = text.map { [Ask.says($0)] } ?? []
        let error = failure.map { [Ask.event("error", ["message": "refused"].merging($0) { $1 })] } ?? []
        return live(said + error + [Ask.event("message.end", ["stopReason": reason])], busy: false)
    }

    func testAnAnswerThatEndedEarly() async throws {
        let start = "The planning group **agreed the Q4 budget on 27 November**. Three points changed"
        try await photograph("stopped", ended("canceled", after: start)) { page in
            try await page.shows("This answer is incomplete.")
        }
        try await photograph("failed", ended("error", ["code": "http_api_error", "message": "upstream overloaded"])) { page in
            try await page.shows(id: "chat-ask-again")
        }
        try await photograph("failed-model", ended("error", ["code": "model_unavailable"])) { page in
            try await page.shows(id: "chat-failure-remedy")
        }
        let long: Object = [
            "code": "context_window_exceeded", "message": "too long", "retryable": false, "backend": "home", "model": "fictional-chat",
            "failedAt": "2026-12-04T09:00:00Z",
        ]
        try await photograph("too-long", Ask.conversation("conversation-1", "Q4 budget review", messages: [
            Ask.question(Ask.budgetQuestion), Ask.answer(Ask.budgetAnswer), Ask.question("And everything before that?"),
        ], ["terminalFailure": long])) { page in
            try await page.shows(id: "chat-start-new")
        }
    }

    // MARK: Conversations of before

    func testEditingAnEarlierQuestion() async throws {
        try await photograph("editing", Ask.budget) { page in
            try await page.shows("confirm the figures for travel")
            page.store.askChat(for: page.store.apiContext).beginEditing(Ask.budgetQuestion)
            try await page.shows("Editing as a new message")
        }
    }

    func testOpeningAConversation() async throws {
        try await photograph("loading", .held) { page in
            try await page.shows(id: "chat-history-loading")
        }
        try await photograph("retrying", .status(500, #"{"error":"unavailable"}"#)) { page in
            try await page.shows("Omnesis keeps trying")
        }
        try await photograph("gone", .status(404, #"{"error":"not_found"}"#)) { page in
            try await page.shows("no longer in your library")
            try await page.shows(id: "chat-start-new")
        }
        let messages = "GET /agent/conversations/conversation-1/messages"
        let exchange = [Ask.question("And who confirms the figures?"), Ask.answer("David Lin confirms them on Friday.")]
        try await photograph("earlier", Ask.conversation("conversation-1", "Q4 budget review", messages: exchange, [
            "messageCount": 6, "messagePageInfo": ["hasMore": true, "limit": 25, "nextCursor": "older"] as Object,
        ]), [messages: .held]) { page in
            try await page.shows("David Lin confirms them on Friday.")
            try await page.shows("Loading earlier messages")
        }
        let stored: Object = [
            "messages": [Ask.question(Ask.budgetQuestion), Ask.answer(Ask.budgetAnswer)], "messageCount": 2, "messagesAreVisible": true,
            "messagePageInfo": ["hasMore": false, "limit": 25] as Object,
        ]
        try await photograph(
            "no-model", .status(503, #"{"error":"unavailable"}"#),
            Library.withoutModel.merging([messages: .json(Ask.json(stored))]) { $1 }
        ) { page in
            try await page.shows("You can still read this conversation.")
        }
        let task: Object = ["title": "Finish the Q4 budget", "state": "open", "due": "2026-12-18", "sourceCount": 2]
        try await photograph("task", Ask.conversation("conversation-1", "Q4 budget review", messages: [
            Ask.question("What is left to do here?"),
            Ask.answer("Two things: David Lin confirms the figures for travel, and someone orders the laptops before 18 December."),
        ], ["origin": ["kind": "task", "taskId": "task-1", "runId": "run-1", "task": task] as Object])) { page in
            try await page.shows("Finish the Q4 budget")
            try await page.shows("orders the laptops")
        }
    }
}
