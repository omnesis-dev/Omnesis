// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The running attempt of an answer, as the exchange detail follows it live:
/// the event stream's parsing, how each event changes the transcript held,
/// which refusals mean "nothing live", and how the attempt is titled.
final class PrivacyLiveAnswerTests: XCTestCase {
    private func toolUse(_ id: String, tool: String = "search_documents") -> PrivacyAgentTraceMessage {
        PrivacyAgentTraceMessage(role: "assistant", parts: [
            .object(["kind": .string("tool_use"), "toolCallId": .string(id), "tool": .string(tool)]),
        ])
    }

    private func toolResult(_ id: String) -> PrivacyAgentTraceMessage {
        PrivacyAgentTraceMessage(role: "user", parts: [
            .object([
                "kind": .string("tool_result"),
                "toolCallId": .string(id),
                "result": .object(["kind": .string("search.results"), "results": .array([])]),
            ]),
        ])
    }

    private func question(_ text: String) -> PrivacyAgentTraceMessage {
        PrivacyAgentTraceMessage(role: "user", parts: [
            .object(["kind": .string("text"), "text": .string(text)]),
        ])
    }

    private func result(of call: AgentTraceToolCall) -> JSONValue? {
        guard case .object(let fields) = call.record else { return nil }
        return fields["result"]
    }

    // MARK: - The event stream

    func testEventsParseAndUnknownOnesAreIgnored() {
        var parser = PrivacyLiveAnswerEventParser()
        let stream = [
            "event: snapshot",
            #"data: {"taskId":"task_1","state":"running","startedAt":1000,"finishedAt":null,"#
                + #""provider":null,"model":null,"messages":[],"omittedParts":0}"#,
            "",
            "event: beat",
            "data: {}",
            "",
            "event: begin\r",
            #"data: {"provider":"example-backend","model":"example-model"}"# + "\r",
            "\r",
            "event: messages",
            #"data: {"from":0,"omittedParts":2,"messages":["#
                + #"{"role":"user","parts":[{"kind":"text","text":"When does the desk close?"}]},"#
                + #""not a message","#
                + #"{"role":"assistant","parts":[{"kind":"tool_use","toolCallId":"call_1","#
                + #""tool":"search_documents","args":{"query":"desk hours"}}]}]}"#,
            "",
            "event: something-new",
            "data: {}",
            "",
            "event: messages",
            "data: not json",
            "",
            "event: done",
            #"data: {"finishedAt":5000}"#,
            "",
        ]
        let events = stream.compactMap { parser.consume(line: $0) }
        XCTAssertEqual(events.count, 4)
        guard case .snapshot(let transcript) = events[0] else { return XCTFail("expected a snapshot") }
        XCTAssertEqual(transcript, PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000))
        XCTAssertEqual(events[1], .begin(provider: "example-backend", model: "example-model"))
        guard case .messages(let from, let messages, let omittedParts) = events[2] else {
            return XCTFail("expected messages")
        }
        XCTAssertEqual(from, 0)
        XCTAssertEqual(omittedParts, 2)
        // The entry that is not a message is skipped; the others survive it.
        XCTAssertEqual(messages.map(\.role), ["user", "assistant"])
        XCTAssertEqual(agentTraceToolCalls(messages: messages).map(\.tool), ["search_documents"])
        XCTAssertEqual(events[3], .done(finishedAt: 5000))
    }

    func testSnapshotDecodesTheStoredMessageShapeAndToleratesGaps() throws {
        let json = #"""
        {"taskId":"task_1","state":"running","startedAt":1000,"provider":"example-backend","model":"",
         "messages":[{"role":"assistant","parts":[
            {"kind":"tool_use","toolCallId":"call_1","tool":"fetch_document","args":{"documentId":"doc_1"}},
            {"kind":"tool_result","toolCallId":"call_1","result":{"kind":"document"}}]}]}
        """#
        let transcript = try JSONDecoder().decode(PrivacyLiveAnswerTranscript.self, from: Data(json.utf8))
        XCTAssertEqual(transcript.provider, "example-backend")
        // An empty name is no name yet.
        XCTAssertNil(transcript.model)
        XCTAssertNil(transcript.finishedAt)
        XCTAssertEqual(transcript.omittedParts, 0)
        let calls = agentTraceToolCalls(messages: transcript.messages)
        XCTAssertEqual(calls.map(\.tool), ["fetch_document"])
        XCTAssertEqual(result(of: calls[0]), .object(["kind": .string("document")]))
    }

    func testADoneEventWithoutATimeStillEndsTheStream() {
        var parser = PrivacyLiveAnswerEventParser()
        let events = ["event: done", "data: {}", ""].compactMap { parser.consume(line: $0) }
        XCTAssertEqual(events, [.done(finishedAt: nil)])
    }

    // MARK: - Applying events

    func testEventsBeforeASnapshotChangeNothing() {
        XCTAssertNil(privacyLiveAnswerApplying(.begin(provider: "example-backend", model: "example-model"), to: nil))
        XCTAssertNil(privacyLiveAnswerApplying(.messages(from: 0, messages: [toolUse("call_1")], omittedParts: 0), to: nil))
        XCTAssertNil(privacyLiveAnswerApplying(.done(finishedAt: 5000), to: nil))
    }

    func testSnapshotReplacesWhateverWasHeld() {
        let held = PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000, messages: [toolUse("call_1")])
        let fresh = PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000, model: "example-model")
        XCTAssertEqual(privacyLiveAnswerApplying(.snapshot(fresh), to: held), fresh)
        XCTAssertEqual(privacyLiveAnswerApplying(.snapshot(fresh), to: nil), fresh)
    }

    func testBeginNamesTheModelAndKeepsANameItDoesNotCarry() {
        let held = PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000, provider: "example-backend")
        let next = privacyLiveAnswerApplying(.begin(provider: nil, model: "example-model"), to: held)
        XCTAssertEqual(next?.provider, "example-backend")
        XCTAssertEqual(next?.model, "example-model")
    }

    func testMessagesReplaceEverythingFromTheirIndex() {
        var held: PrivacyLiveAnswerTranscript? = PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000)
        let asked = question("When does the desk close?")

        // Grows from empty.
        held = privacyLiveAnswerApplying(.messages(from: 0, messages: [asked, toolUse("call_1")], omittedParts: 0), to: held)
        XCTAssertEqual(held?.messages, [asked, toolUse("call_1")])

        // Appends at the end.
        held = privacyLiveAnswerApplying(.messages(from: 2, messages: [toolResult("call_1")], omittedParts: 0), to: held)
        XCTAssertEqual(held?.messages, [asked, toolUse("call_1"), toolResult("call_1")])

        // Rewrites the tail, and the list shrinks.
        held = privacyLiveAnswerApplying(.messages(from: 1, messages: [toolUse("call_2")], omittedParts: 3), to: held)
        XCTAssertEqual(held?.messages, [asked, toolUse("call_2")])
        XCTAssertEqual(held?.omittedParts, 3)

        // An index past the end appends; one before the start replaces all.
        held = privacyLiveAnswerApplying(.messages(from: 9, messages: [toolResult("call_2")], omittedParts: 3), to: held)
        XCTAssertEqual(held?.messages, [asked, toolUse("call_2"), toolResult("call_2")])
        held = privacyLiveAnswerApplying(.messages(from: -1, messages: [], omittedParts: 0), to: held)
        XCTAssertEqual(held?.messages, [])
        XCTAssertEqual(held?.omittedParts, 0)
    }

    func testDoneMarksTheTranscriptEndedAndKeepsItsMessages() {
        let held = PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000, messages: [toolUse("call_1")])
        let next = privacyLiveAnswerApplying(.done(finishedAt: 5000), to: held)
        XCTAssertEqual(next?.state, "done")
        XCTAssertEqual(next?.finishedAt, 5000)
        XCTAssertEqual(next?.messages, held.messages)
    }

    // MARK: - Nothing live

    func testOnlyNotFoundAndTooManyStreamsMeanNothingLive() {
        XCTAssertTrue(privacyLiveAnswerIsUnavailable(.notFound))
        XCTAssertTrue(privacyLiveAnswerIsUnavailable(.serverError(status: 503, body: "")))
        XCTAssertFalse(privacyLiveAnswerIsUnavailable(.serverError(status: 500, body: "")))
        XCTAssertFalse(privacyLiveAnswerIsUnavailable(.unauthorized))
        XCTAssertFalse(privacyLiveAnswerIsUnavailable(.invalidResponse))
    }

    // MARK: - What the section shows

    func testNothingIsShownUntilTheModelOrAMessageIsKnown() {
        XCTAssertFalse(privacyLiveAnswerIsShown(nil))
        XCTAssertFalse(privacyLiveAnswerIsShown(PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000)))
        XCTAssertTrue(privacyLiveAnswerIsShown(
            PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000, model: "example-model")
        ))
        XCTAssertTrue(privacyLiveAnswerIsShown(
            PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000, messages: [question("Hello?")])
        ))
    }

    func testTheRunningAttemptIsTitledLikeAStoredOneWithoutAStopReason() {
        let named = PrivacyLiveAnswerTranscript(
            taskId: "task_1",
            startedAt: 1000,
            provider: "example-backend",
            model: "example-model"
        )
        XCTAssertEqual(
            privacyLiveAnswerAttemptTitle(named, attempt: 2),
            "Attempt 2 · example-backend / example-model"
        )
        let unnamed = PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000, messages: [question("Hello?")])
        XCTAssertEqual(privacyLiveAnswerAttemptTitle(unnamed, attempt: 1), "Attempt 1")
    }

    func testTheRunningAttemptIsNumberedPastEveryStoredOne() {
        func stored(_ attempt: Int) -> PrivacyAgentTrace {
            PrivacyAgentTrace(
                attempt: attempt,
                provider: "example-backend",
                model: "example-model",
                sessionId: "trace_session_\(attempt)",
                messages: [],
                createdAt: 1000
            )
        }
        XCTAssertEqual(privacyLiveAnswerAttemptNumber(after: [], omittedAttempts: 0), 1)
        XCTAssertEqual(privacyLiveAnswerAttemptNumber(after: [stored(1)], omittedAttempts: 0), 2)
        // Stored ordinals count the attempts a bounded view omits.
        XCTAssertEqual(privacyLiveAnswerAttemptNumber(after: [stored(2), stored(3)], omittedAttempts: 1), 4)
        // An attempt stored without its ordinal still counts.
        XCTAssertEqual(privacyLiveAnswerAttemptNumber(after: [stored(0)], omittedAttempts: 1), 3)
    }

    func testAToolCallWithoutItsResultYetStillEarnsItsCard() {
        let calls = agentTraceToolCalls(messages: [toolUse("call_1"), toolResult("call_1"), toolUse("call_2", tool: "fetch_document")])
        XCTAssertEqual(calls.map(\.tool), ["search_documents", "fetch_document"])
        XCTAssertNotNil(result(of: calls[0]))
        XCTAssertNil(result(of: calls[1]))
    }

    func testTheOmittedNoteCountsTheDroppedParts() {
        func live(_ omitted: Int) -> PrivacyLiveAnswerTranscript {
            PrivacyLiveAnswerTranscript(taskId: "task_1", startedAt: 1000, omittedParts: omitted)
        }
        XCTAssertNil(privacyLiveAnswerOmittedNote(live(0)))
        XCTAssertEqual(
            privacyLiveAnswerOmittedNote(live(1)),
            "1 observable transcript part was omitted from this live transcript."
        )
        XCTAssertEqual(
            privacyLiveAnswerOmittedNote(live(4)),
            "4 observable transcript parts were omitted from this live transcript."
        )
    }
}
