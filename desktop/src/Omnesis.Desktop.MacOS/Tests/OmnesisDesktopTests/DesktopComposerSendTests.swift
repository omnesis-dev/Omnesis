// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// What the composer holds while a message is on its way to the library, and after the library answers.
@MainActor
final class DesktopComposerSendTests: XCTestCase {
    private var fixture: ScriptedAgentFixture!
    private var chat: DesktopChat!
    private var api: DesktopAPI!
    private let question = "Which draft reports need proofreading?"

    override func setUp() async throws {
        fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        try await script()
        let data = try JSONSerialization.data(withJSONObject: ["url": fixture.url.absoluteString, "token": "gui-fixture-token"])
        api = try DesktopAPI(connection: JSONDecoder().decode(DesktopConnection.self, from: data))
        chat = DesktopChat()
        chat.attach(api)
        await chat.checkModel(api)
        await chat.open("first-session")
        XCTAssertEqual(chat.sessionId, "first-session")
    }

    override func tearDown() async throws {
        await chat.stopAndJoin()
        chat = nil
        api = nil
        fixture.stop()
        fixture = nil
    }

    func testSentWordsLeaveTheComposerAtOnceAndReturnWhenRefused() async throws {
        try await script(messageHeld: true, messageStatus: 503)
        chat.input = question
        chat.deepResearchArmed = true
        let sending = Task { await chat.send() }
        try await waitForRequests(1, to: "/agent/sessions/first-session/messages")
        XCTAssertEqual(chat.input, "")
        XCTAssertFalse(chat.deepResearchArmed)
        XCTAssertEqual(chat.visibleTurns.count, 1)
        try await release()
        await sending.value
        XCTAssertEqual(chat.input, question)
        XCTAssertTrue(chat.deepResearchArmed)
        XCTAssertTrue(chat.visibleTurns.isEmpty)
        XCTAssertNotNil(chat.failure)
    }

    /// A library that answered leaves no doubt about the message, so nothing suggests it may have arrived.
    func testARefusalSaysWhatTheLibrarySaid() async throws {
        for (status, sentence) in [(409, DesktopChat.stillAnswering), (500, DesktopChat.notSent)] {
            try await script(messageStatus: status)
            chat.input = question
            await chat.send()
            XCTAssertEqual(chat.failure, sentence, "\(status)")
            XCTAssertTrue(chat.canDismissFailure)
            XCTAssertEqual(chat.input, question)
        }
    }

    func testAQuestionWaitsForAModelAndIsSentOnce() async throws {
        try await script(modelAvailable: false)
        await chat.checkModel(api)
        XCTAssertTrue(chat.needsModel)
        XCTAssertFalse(chat.canHold, "Nothing to keep yet")
        chat.input = question
        XCTAssertTrue(chat.canHold)
        let held = try XCTUnwrap(chat.sendPreparedDraft(in: nil))
        XCTAssertTrue(chat.waitingToSend)
        XCTAssertFalse(chat.canHold, "Already waiting")
        chat.input = question + " Today?"
        XCTAssertFalse(chat.waitingToSend, "Changed words no longer wait")
        chat.input = question
        let before = try await requests(to: "/agent/sessions/first-session/messages")
        XCTAssertEqual(before, 0)
        try await script()
        await chat.checkModel(api)
        await held.value
        let sent = try await requests(to: "/agent/sessions/first-session/messages")
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(chat.input, "")
    }

    func testAcceptedWordsStayGoneAndWordsTypedMeanwhileStay() async throws {
        try await script(messageHeld: true)
        chat.input = question
        let sending = Task { await chat.send() }
        try await waitForRequests(1, to: "/agent/sessions/first-session/messages")
        XCTAssertEqual(chat.input, "")
        chat.input = "And when"
        try await release()
        await sending.value
        XCTAssertEqual(chat.input, "And when")
    }

    func testRefusedWordsDoNotReplaceWordsTypedMeanwhile() async throws {
        try await script(messageHeld: true, messageStatus: 503)
        chat.input = question
        let sending = Task { await chat.send() }
        try await waitForRequests(1, to: "/agent/sessions/first-session/messages")
        chat.input = "Another thought"
        try await release()
        await sending.value
        XCTAssertEqual(chat.input, "Another thought")
    }

    func testAnAcceptedEditBringsBackTheWordsItSetAside() async throws {
        try await script(messageHeld: true)
        chat.input = "Set aside for later"
        chat.beginEditing(question)
        let sending = Task { await chat.send() }
        try await waitForRequests(1, to: "/agent/sessions/first-session/messages")
        XCTAssertEqual(chat.input, "")
        XCTAssertNil(chat.editingRestore)
        try await release()
        await sending.value
        XCTAssertEqual(chat.input, "Set aside for later")
        XCTAssertNil(chat.editingRestore)
    }

    func testARefusedEditIsStillAnEdit() async throws {
        try await script(messageStatus: 503)
        chat.input = "Set aside for later"
        chat.beginEditing(question)
        await chat.send()
        XCTAssertEqual(chat.input, question)
        XCTAssertEqual(chat.editingRestore, "Set aside for later")
    }

    func testAFollowUpLeavesTheComposerAtOnceAndReturnsWhenRefused() async throws {
        await startAnswer()
        for status in [503, 200] {
            try await script(submissionHeld: true, submissionStatus: status)
            chat.input = "Include their owners"
            let sent = try await requests(to: "/agent/sessions/first-session/submissions")
            let sending = Task { await chat.send() }
            try await waitForRequests(sent + 1, to: "/agent/sessions/first-session/submissions")
            XCTAssertEqual(chat.input, "")
            try await release()
            await sending.value
            XCTAssertEqual(chat.input, status == 200 ? "" : "Include their owners")
        }
    }

    func testAnsweringWithAChoiceKeepsTheWordsInTheComposer() async {
        chat.input = "Unrelated words"
        await chat.requestAnswer("This week", in: nil)?.value
        XCTAssertEqual(chat.input, "Unrelated words")
    }

    func testLeavingMidSendKeepsTheWordsWithTheirOwnConversationUntilAccepted() async throws {
        for status in [503, 200] {
            try await script(messageHeld: true, messageStatus: status)
            chat.busy = false
            chat.input = question
            let key = chat.engine.composerDraftKey
            let sent = try await requests(to: "/agent/sessions/first-session/messages")
            let sending = Task { await chat.send() }
            try await waitForRequests(sent + 1, to: "/agent/sessions/first-session/messages")
            try await script(session: "second-session")
            await chat.open("second-session")
            XCTAssertEqual(chat.sessionId, "second-session")
            XCTAssertEqual(chat.input, "", "Sent words must not follow the person into another conversation")
            XCTAssertEqual(chat.engine.draft(for: key), question)
            try await release()
            await sending.value
            XCTAssertEqual(chat.input, "")
            XCTAssertEqual(chat.engine.draft(for: key), status == 200 ? "" : question)
            try await script()
            await chat.open("first-session")
            XCTAssertEqual(chat.input, status == 200 ? "" : question)
        }
    }

    func testWordsNotSentStayWithTheConversationTheyWereTypedIn() async throws {
        chat.input = "Set aside for later"
        chat.beginEditing(question)
        try await script(session: "second-session")
        await chat.open("second-session")
        XCTAssertEqual(chat.sessionId, "second-session")
        XCTAssertEqual(chat.input, "")
        XCTAssertNil(chat.editingRestore)
        chat.input = "Words of the second conversation"
        try await script()
        await chat.open("first-session")
        XCTAssertNotEqual(chat.input, "Words of the second conversation")
    }

    func testDetachingMidSendReturnsTheWords() async throws {
        try await script(messageHeld: true)
        chat.input = question
        let sending = Task { await chat.send() }
        try await waitForRequests(1, to: "/agent/sessions/first-session/messages")
        chat.detach()
        XCTAssertEqual(chat.input, question)
        try await release()
        await sending.value
    }

    /// Leaves an answer being written, so the next message is a follow-up.
    private func startAnswer() async {
        chat.input = question
        await chat.send()
        // The Ask page reads these controls when it shows a conversation; there is no page here.
        _ = await chat.engine.refreshConversationControls()
        XCTAssertTrue(chat.busy)
        XCTAssertTrue(chat.acceptsFollowUp)
    }

    private func script(
        session: String = "first-session", messageHeld: Bool = false, messageStatus: Int = 200,
        submissionHeld: Bool = false, submissionStatus: Int = 200, modelAvailable: Bool = true
    ) async throws {
        let path = "/agent/sessions/\(session)"
        let routes: [String: Any] = [
            "GET /agent/model": ["body": [
                "providerId": "fixture", "providerLabel": "Scripted provider", "modelName": "Fictional model",
                "configured": true, "available": modelAvailable,
            ]],
            "GET /agent/conversations": ["body": ["conversations": [], "nextCursor": NSNull()]],
            "POST /agent/sessions": ["body": [
                "sessionId": session, "conversationId": session, "model": "fictional-scripted", "backend": "fixture",
                "title": "Fictional conversation", "busy": false, "eventCursor": 0, "messages": [],
            ]],
            "GET \(path)/controls": ["body": ["busy": false, "queuedMessages": []]],
            "POST \(path)/messages": ["hold": messageHeld, "status": messageStatus, "body": ["messageId": "fictional-answer"]],
            "POST \(path)/submissions": ["hold": submissionHeld, "status": submissionStatus, "body": [:]],
        ]
        _ = try await control("fixture-config", body: ["routes": routes])
    }

    private func release() async throws {
        _ = try await control("fixture-release", body: [:])
    }

    private func requests(to path: String) async throws -> Int {
        struct Reply: Decodable {
            struct Request: Decodable { let method: String
                let path: String
            }

            let requests: [Request]
        }
        let reply = try await JSONDecoder().decode(Reply.self, from: control("fixture-context-status", body: nil))
        return reply.requests.count(where: { $0.method == "POST" && $0.path == path })
    }

    private func waitForRequests(_ count: Int, to path: String) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while ContinuousClock.now < deadline {
            if try await requests(to: path) >= count { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw URLError(.timedOut)
    }

    private func control(_ path: String, body: [String: Any]?) async throws -> Data {
        var request = URLRequest(url: fixture.url.appendingPathComponent(path))
        request.httpMethod = body == nil ? "GET" : "POST"
        request.httpBody = try body.map { try JSONSerialization.data(withJSONObject: $0) }
        request.timeoutInterval = 3
        request.setValue("Bearer gui-fixture-token", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return data
    }
}
