// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopChatSessionTests: XCTestCase {
    private func makeAPI(_ fixture: ScriptedAgentFixture) throws -> DesktopAPI {
        let data = try JSONSerialization.data(withJSONObject: ["url": fixture.url.absoluteString, "token": "gui-fixture-token"])
        return try DesktopAPI(connection: JSONDecoder().decode(DesktopConnection.self, from: data))
    }

    private func wait(_ predicate: () async throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while ContinuousClock.now < deadline {
            if try await predicate() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw URLError(.timedOut)
    }

    func testPersistedConversationIdentityAndCitationsSurviveReloadWithoutRepeatedAnnouncement() async throws {
        let fixture = try await ScriptedAgentFixture.start()
        defer { fixture.stop() }
        let chat = DesktopChat(), api = try makeAPI(fixture)
        chat.attach(api)
        defer { chat.detach() }
        await chat.checkModel(api)
        try await wait { try await fixture.status().streams == 1 }
        chat.input = "A fictional question"
        await chat.send()
        try await wait { chat.latestAnswerText == "The fictional" }
        try await fixture.complete()
        try await wait { !chat.busy && chat.references.count == 1 && chat.latestAnswerText?.contains("saved answer") == true }
        XCTAssertEqual(chat.sessionId, "fixture-session")
        XCTAssertEqual(chat.conversationId, "fixture-conversation")
        XCTAssertEqual(chat.references.first?.documentId, "fictional-document")
        XCTAssertEqual(chat.announcementRevision, 1)
        await chat.open(chat.conversationId)
        XCTAssertEqual(chat.references.count, 1)
        XCTAssertEqual(chat.announcementRevision, 1, "Reading saved history must not re-announce a completed turn")
        await chat.cancel()
        XCTAssertFalse(chat.lastAnswerStopped, "An idle cancel acknowledgment does not prove a completed answer was interrupted")
    }

    func testAnIdleStreamReconnectingClearsTheWarningBeforeAnyQuestion() async throws {
        let fixture = try await ScriptedAgentFixture.start()
        defer { fixture.stop() }
        let api = try makeAPI(fixture), chat = DesktopChat()
        try await fixture.setStreamsOpen(false)
        chat.attach(api)
        defer { chat.detach() }
        try await wait { chat.failure == DesktopChat.interrupted }
        // The library accepts the retry with just an SSE comment. No event will arrive until a question is sent.
        try await fixture.setStreamsOpen(true)
        try await wait { chat.failure == nil }
        let status = try await fixture.status()
        XCTAssertEqual(status.streams, 1)
        XCTAssertEqual(status.creates, 0)
        XCTAssertEqual(status.sends, 0)
        await chat.stopAndJoin()
    }

    func testAStoppedAnswerRemainsMarkedIncompleteWhenReopenedInAnotherChat() async throws {
        let fixture = try await ScriptedAgentFixture.start()
        defer { fixture.stop() }
        let api = try makeAPI(fixture), first = DesktopChat()
        first.attach(api)
        defer { first.detach() }
        await first.checkModel(api)
        try await wait { try await fixture.status().streams == 1 }
        first.input = "A fictional question"
        await first.send()
        try await wait { first.latestAnswerText == "The fictional" }
        await first.cancel()
        try await wait { !first.busy && first.lastAnswerStopped }
        let id = try XCTUnwrap(first.conversationId)
        first.detach()
        let reopened = DesktopChat()
        reopened.attach(api)
        defer { reopened.detach() }
        await reopened.open(id)
        XCTAssertTrue(reopened.lastAnswerStopped)
        guard case .assistant(let answer) = reopened.engine.turns.last else { return XCTFail("Expected the stopped answer") }
        XCTAssertEqual(answer.stopReason, "canceled")
        XCTAssertNotNil(answer.stopped)
        XCTAssertNil(answer.failure, "A reopened stop must not show a failure alongside its incomplete answer")
        XCTAssertEqual(reopened.latestAnswerText, "The fictional")
        XCTAssertNil(reopened.terminalFailure, "A stopped answer must not permanently lock the conversation")
        XCTAssertEqual(reopened.announcementRevision, 0)
    }

    private func answered(_ fixture: ScriptedAgentFixture, api: DesktopAPI) async throws -> DesktopChat {
        let chat = DesktopChat()
        chat.attach(api)
        await chat.checkModel(api)
        try await wait { try await fixture.status().streams == 1 }
        chat.input = "A fictional question"
        await chat.send()
        try await wait { chat.latestAnswerText == "The fictional" }
        try await fixture.complete()
        try await wait { !chat.busy }
        return chat
    }

    func testAQuestionReachesAConversationTheLibraryLetGoOf() async throws {
        let fixture = try await ScriptedAgentFixture.start()
        defer { fixture.stop() }
        let chat = try await answered(fixture, api: makeAPI(fixture))
        defer { chat.detach() }
        try await fixture.setConversation("released")
        chat.input = "Another fictional question"
        await chat.send()
        XCTAssertNil(chat.failure)
        XCTAssertNil(chat.terminalFailure)
        XCTAssertEqual(chat.input, "")
        let sends = try await fixture.status().sends
        XCTAssertEqual(sends, 2, "The question goes out once more after the conversation is resumed")
    }

    func testAConversationNoLongerInTheLibraryKeepsTheQuestionForANewOne() async throws {
        let fixture = try await ScriptedAgentFixture.start()
        defer { fixture.stop() }
        let chat = try await answered(fixture, api: makeAPI(fixture))
        defer { chat.detach() }
        try await fixture.setConversation("deleted")
        chat.input = "Another fictional question"
        await chat.send()
        XCTAssertEqual(
            chat.terminalFailure,
            "This conversation is no longer in your library. Start a new conversation to keep asking."
        )
        XCTAssertNil(chat.failure)
        XCTAssertFalse(chat.busy)
        XCTAssertFalse(chat.opening)
        XCTAssertEqual(chat.input, "Another fictional question")
        XCTAssertTrue(chat.hasTranscript, "What was read of it stays on the page")
        chat.prepareLocalDraft(question: chat.input)
        XCTAssertNil(chat.terminalFailure)
        XCTAssertEqual(chat.input, "Another fictional question")
    }

    func testOpeningAConversationNoLongerInTheLibraryEndsInsteadOfRetrying() async throws {
        let fixture = try await ScriptedAgentFixture.start()
        defer { fixture.stop() }
        let api = try makeAPI(fixture), chat = DesktopChat()
        try await fixture.setConversation("deleted")
        chat.attach(api)
        defer { chat.detach() }
        chat.show(conversation: "fixture-conversation", in: nil)
        await chat.requestOpen("fixture-conversation", in: nil)?.value
        XCTAssertEqual(chat.terminalFailure, DesktopChat.gone)
        XCTAssertNil(chat.sidebarRequest, "The page explains instead of loading for ever")
        XCTAssertFalse(chat.opening)
    }

    func testAFirstQuestionSaysWhetherTheLibraryRefusedItOrIsOutOfReach() {
        XCTAssertFalse(DesktopChat.answered(URLError(.cannotConnectToHost)))
        XCTAssertFalse(DesktopChat.answered(URLError(.timedOut)))
        XCTAssertTrue(DesktopChat.answered(GatewayClient.Error.serverError(status: 500, body: "")))
        XCTAssertTrue(DesktopChat.answered(GatewayClient.Error.forbidden))
    }

    func testAFirstQuestionStaysWhileTheLibraryIsOutOfReach() async throws {
        let fixture = try await ScriptedAgentFixture.start()
        let api = try makeAPI(fixture), chat = DesktopChat()
        chat.attach(api)
        defer { chat.detach() }
        await chat.checkModel(api)
        fixture.stop()
        chat.input = "A fictional question"
        await chat.send()
        XCTAssertEqual(
            chat.failure,
            "Omnesis can’t reach your library right now. Your question is still here, so send it again once the library is back."
        )
        XCTAssertEqual(chat.input, "A fictional question")
    }
}
