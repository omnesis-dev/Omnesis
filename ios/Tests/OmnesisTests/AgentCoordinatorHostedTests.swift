// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Hosted mode: a host that supervises its own connection (the Mac app) feeds
/// the coordinator snapshots and streamed events, and the coordinator renders
/// them exactly as it does for its own stream. All fixture data is invented.
@available(iOS 17.0, *)
@MainActor
final class AgentCoordinatorHostedTests: XCTestCase {
    private func client() throws -> AgentClient {
        try AgentClient(baseURL: XCTUnwrap(URL(string: "https://gateway.example.com")), token: "fixture-token")
    }

    private func session(_ messages: [ChatMessage] = []) -> CreateSessionResponse {
        CreateSessionResponse(sessionId: "s_hosted", model: "m", backend: "b", title: "Planning notes", messages: messages)
    }

    func testAttachingStartsNothingAndAppliedSessionsRenderOneTurnPerQuestion() async throws {
        let coord = AgentCoordinator()
        try coord.attachHosted(client: client())
        XCTAssertNil(coord.sessionId)
        XCTAssertTrue(coord.turns.isEmpty)

        await coord.applyHostedSession(session([
            .user(parts: [.text("What is in the outline?")]),
            .assistant(parts: [.text("It lists two decisions.")]),
        ]))

        XCTAssertEqual(coord.sessionId, "s_hosted")
        XCTAssertEqual(coord.title, "Planning notes")
        XCTAssertEqual(coord.turns.count, 2)
    }

    func testAHostedSendIsShownAtOnceAndReconciledWithTheStreamedMessage() async throws {
        let coord = AgentCoordinator()
        try coord.attachHosted(client: client())
        await coord.applyHostedSession(session())

        let placeholder = coord.presentHostedSend(text: "When is the review?", deepResearch: false)
        XCTAssertTrue(coord.busy)
        XCTAssertEqual(coord.turns.map(\.id), [placeholder])

        coord.confirmHostedSend(placeholderId: placeholder, userMessageId: "u_1")
        await coord.receiveHostedEvent(.userMessage(sessionId: "s_hosted", userMessageId: "u_1", text: "When is the review?"))
        await coord.receiveHostedEvent(.messageStart(sessionId: "s_hosted", messageId: "a_1"))
        await coord.receiveHostedEvent(.textDelta(sessionId: "s_hosted", messageId: "a_1", delta: "On Thursday."))
        await coord.receiveHostedEvent(.messageEnd(sessionId: "s_hosted", messageId: "a_1", stopReason: "end_turn", usage: nil))

        XCTAssertEqual(coord.turns.map(\.id), ["u_1", "a_1"])
        XCTAssertFalse(coord.busy)
    }

    func testAStreamedMessageThatArrivesBeforeTheSendResponseLeavesOneBubble() async throws {
        let coord = AgentCoordinator()
        try coord.attachHosted(client: client())
        await coord.applyHostedSession(session())

        let placeholder = coord.presentHostedSend(text: "Summarise the notes", deepResearch: false)
        await coord.receiveHostedEvent(.userMessage(sessionId: "s_hosted", userMessageId: "u_2", text: "Summarise the notes"))
        coord.confirmHostedSend(placeholderId: placeholder, userMessageId: "u_2")

        XCTAssertEqual(coord.turns.map(\.id), ["u_2"])
    }

    func testAWithdrawnSendRemovesTheBubbleAndEndsTheWorkingState() async throws {
        let coord = AgentCoordinator()
        try coord.attachHosted(client: client())
        await coord.applyHostedSession(
            CreateSessionResponse(sessionId: "s_hosted", model: "m", backend: "b", title: "", messages: [])
        )

        let placeholder = coord.presentHostedSend(text: "A question that never arrived", deepResearch: true)
        XCTAssertTrue(coord.deepResearch)
        XCTAssertFalse(coord.title.isEmpty, "The first question titles an untitled conversation")
        coord.withdrawHostedSend(placeholderId: placeholder)

        XCTAssertTrue(coord.turns.isEmpty)
        XCTAssertFalse(coord.busy)
        XCTAssertFalse(coord.deepResearch)
        XCTAssertEqual(coord.title, "", "The title made up from the withdrawn question goes with it")
    }

    func testAWithdrawnSendKeepsATitleTheConversationAlreadyHad() async throws {
        let coord = AgentCoordinator()
        try coord.attachHosted(client: client())
        await coord.applyHostedSession(session())

        let placeholder = coord.presentHostedSend(text: "A question that never arrived", deepResearch: false)
        coord.withdrawHostedSend(placeholderId: placeholder)

        XCTAssertEqual(coord.title, "Planning notes")
    }

    func testAStoredTranscriptStaysReadableWithoutALiveSession() throws {
        let coord = AgentCoordinator()
        try coord.attachHosted(client: client())
        coord.applyHostedStoredTranscript(
            ConversationMessagePage(messages: [
                .user(parts: [.text("What changed?")]),
                .assistant(parts: [.text("The schedule moved by a week.")]),
            ]),
            conversationId: "c_stored"
        )

        XCTAssertEqual(coord.turns.count, 2)
        XCTAssertFalse(coord.canComposeMessage)
        XCTAssertNotNil(coord.liveSessionMissingReason)
    }

    func testEventsForAnotherSessionAreIgnored() async throws {
        let coord = AgentCoordinator()
        try coord.attachHosted(client: client())
        await coord.applyHostedSession(session())

        await coord.receiveHostedEvent(.messageStart(sessionId: "s_other", messageId: "a_other"))

        XCTAssertTrue(coord.turns.isEmpty)
    }

    func testReattachingClearsTheConversationSearch() async throws {
        let coord = AgentCoordinator()
        await coord.searchConversations("  budget  ")
        XCTAssertEqual(coord.conversationQuery, "budget")
        await coord.searchConversations("   ")
        XCTAssertNil(coord.conversationQuery)
        await coord.searchConversations("budget")
        try coord.attachHosted(client: client())
        XCTAssertNil(coord.conversationQuery)
    }
}
