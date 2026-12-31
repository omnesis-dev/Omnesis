// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopAuditExchangeTests: XCTestCase {
    private let start: Int64 = 1_760_000_000_000

    private var trace: PrivacyAgentTrace {
        PrivacyAgentTrace(
            attempt: 1, provider: "Test provider", model: "Notebook", sessionId: "local",
            messages: [
                .init(role: "system", parts: [.object(["kind": .string("text"), "text": .string("Hidden system instruction")])]),
                .init(role: "user", parts: [.object(["kind": .string("text"), "text": .string("Find the workshop date")])]),
                .init(role: "assistant", parts: [
                    .object(["kind": .string("tool_use"), "tool": .string("search"), "toolCallId": .string("search-one")]),
                ]),
                .init(role: "user", parts: [
                    .object(["kind": .string("tool_result"), "toolCallId": .string("search-one"), "result": .string("Friday")]),
                ]),
                .init(role: "assistant", parts: [.object(["kind": .string("text"), "text": .string("The workshop is on Friday.")])]),
            ],
            createdAt: start + 2000, truncated: true, omittedParts: 2
        )
    }

    private func exchange(_ outcome: PrivacyExchangeOutcome) -> PrivacyExchangePresentation {
        PrivacyExchangePresentation(
            taskId: "selected", conversationId: "conversation", workflowId: "workflow",
            externalAgent: .init(displayName: "Workshop coordinator", connectionName: "Planning desk", source: .principal, clientName: "Claude"),
            workflow: .init(name: "Scheduling", purpose: "Plan workshop materials"),
            question: "When is the workshop?", status: outcome == .notShared ? .denied : .released, outcome: outcome,
            createdAt: start, resolvedAt: start + 4000, sharedAt: outcome == .sharedWithReductions ? start + 5000 : nil,
            sharedAnswer: "The workshop is on Friday.", draftAnswer: "The workshop is on Friday in room 42.",
            pendingCandidate: "Expired candidate",
            sharedCitations: [.init(documentId: "agenda", sourceType: "calendar")],
            draftCitations: [.init(documentId: "agenda", sourceType: "calendar", title: "Workshop agenda")],
            reductions: ["Room number"], approval: nil, userDecision: nil,
            review: .init(fallbackCause: nil, findings: [], rationale: "Keep room details private."),
            agentTraces: [trace]
        )
    }

    private func event(_ kind: PrivacyAuditEventKind, _ index: Int64, _ title: String) -> PrivacyAuditEventSummary {
        PrivacyAuditEventSummary(
            id: kind.rawValue, taskId: "selected", kind: kind, createdAt: start + index * 1000,
            display: .init(title: title, provider: "Test provider", model: "Notebook")
        )
    }

    func testTraceShowsOnlyObservablePartsAndPairsResultsAtTheToolCall() throws {
        let parts = DesktopAuditPart.parts(trace.messages)
        XCTAssertEqual(parts.count, 3)
        guard parts.count == 3, case .tool(let call) = parts[1], case .object(let fields) = call.record else {
            return XCTFail("The tool belongs between the question and the answer.")
        }
        XCTAssertEqual(fields["result"], .string("Friday"))
    }

    /// The attempt that runs is shown until the record stores it: an attempt more, or one it leaves out, replaces it.
    func testARunningAttemptGivesWayToTheRecord() {
        func record(_ status: PrivacyTaskAuditStatus, omitted: Int = 0) -> PrivacyExchangePresentation {
            PrivacyExchangePresentation(
                taskId: "selected", conversationId: "conversation", workflowId: "workflow",
                externalAgent: .init(displayName: "Workshop coordinator", source: .principal),
                workflow: .init(name: "Scheduling", purpose: ""), question: "When is the workshop?", status: status,
                outcome: status == .running ? .checking : .shared, createdAt: start, resolvedAt: nil,
                sharedAnswer: nil, pendingCandidate: nil, reductions: [], approval: nil, userDecision: nil, review: nil,
                agentTraces: [trace], agentTraceOmittedAttempts: omitted
            )
        }
        let live = DesktopAuditLiveAttempt(transcript: .init(taskId: "selected", startedAt: start), stored: 1)
        XCTAssertNotNil(live.shown(in: record(.running)))
        XCTAssertNil(live.shown(in: record(.running, omitted: 1)))
        XCTAssertNil(live.shown(in: record(.released)))
    }

    func testAuditExchangeShowsLocalAndReleasedContentSeparately() async throws {
        let exchange = exchange(.sharedWithReductions)
        let events = [
            event(.externalRequest, 0, "Received request"), event(.agentTrace, 1, "Agent activity"),
            event(.candidateGenerated, 2, "Drafted"), event(.privacyReview, 3, "Reviewed"),
            event(.released, 4, "Released answer"), event(.egress, 5, "Outbound response"),
        ]
        try await DesktopSnapshotRenderer.render(
            DesktopAuditExchangeView(exchange: exchange, events: events).environment(DesktopStore.preview()),
            name: "audit-exchange-detail", size: CGSize(width: 920, height: 2200)
        ) { view in
            for expected in ["Planning desk", "Plan workshop materials", "Agent activity", "Test provider / Notebook",
                             "Agent transcript", "Keep room details private.", "Withheld", "What Workshop coordinator received",
                             "Outbound response"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(expected, in: view), expected)
            }
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Hidden system instruction", in: view))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("audit-actions", in: view))
        }
    }

    func testAConversationCanBeDeletedFromAudit() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StoreRefreshFixtureProtocol.self]
        let session = URLSession(configuration: configuration)
        _ = StoreRefreshFixtureProtocol.take()
        defer {
            session.invalidateAndCancel()
            _ = StoreRefreshFixtureProtocol.take()
        }
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: Data(#"{"url":"http://localhost","token":"fixture-token"}"#.utf8))
        let context = try DesktopAPIContext(api: DesktopAPI(connection: connection, sessionOverride: session), id: 1)
        for (reply, status, failure) in [
            (#"{"deleted":true}"#, 200, nil),
            (#"{"error":"unavailable"}"#, 500, "This conversation could not be deleted. Try again."),
        ] as [(String, Int, String?)] {
            let deletion = Task { await DesktopAuditExchangeView.delete(conversation: "conversation", context: context) }
            let deadline = ContinuousClock.now + .seconds(3)
            while StoreRefreshFixtureProtocol.count < 1, ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            let request = try XCTUnwrap(StoreRefreshFixtureProtocol.take().first)
            XCTAssertEqual(request.request.httpMethod, "DELETE")
            XCTAssertEqual(request.request.url?.path, "/admin/privacy/conversations/conversation")
            request.reply(reply, status: status)
            let shown = await deletion.value
            XCTAssertEqual(shown, failure)
        }
    }

    func testDeniedExchangeDoesNotDisplayStaleReleaseOrCandidate() async throws {
        let exchange = exchange(.notShared)
        XCTAssertNil(exchange.externallyVisibleAnswer)
        XCTAssertNil(privacySharedCitationList(exchange))
        try await DesktopSnapshotRenderer.render(
            DesktopAuditExchangeView(exchange: exchange).environment(DesktopStore.preview()),
            name: "audit-exchange-denied", size: CGSize(width: 820, height: 1600)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Workshop agenda", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("What Workshop coordinator received", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Expired candidate", in: view))
        }
    }

    func testDetailWalksOlderPagesAndIncludesOnlySelectedTasksEventsAndTraces() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StoreRefreshFixtureProtocol.self]
        let session = URLSession(configuration: configuration)
        _ = StoreRefreshFixtureProtocol.take()
        defer {
            session.invalidateAndCancel()
            _ = StoreRefreshFixtureProtocol.take()
        }
        let client = PrivacyClient(baseURL: try XCTUnwrap(URL(string: "http://localhost")), token: "fixture-token", session: session)
        let selected = exchange(.sharedWithReductions)
        let task = Task { try await DesktopAuditRecord.load(client: client, exchange: selected) }
        defer { task.cancel() }
        for page in 0 ... 1 {
            let deadline = ContinuousClock.now + .seconds(3)
            while StoreRefreshFixtureProtocol.count < 2, ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            let requests = StoreRefreshFixtureProtocol.take()
            guard requests.count == 2 else { return XCTFail("Missing detail or event request") }
            for request in requests {
                let url = try XCTUnwrap(request.request.url)
                XCTAssertEqual(url.query?.contains("cursor=older"), page == 1)
                if url.lastPathComponent == "exchanges" {
                    XCTAssertTrue(url.query?.contains("includeAgentTracesTaskId=selected") == true)
                    request.reply(page == 0 ? #"{"exchanges":[],"previousCursor":"older"}"# : #"""
                    {"exchanges":[{"taskId":"selected","workflowId":"workflow","conversationId":"conversation","question":"Recorded question"}]}
                    """#)
                } else {
                    XCTAssertEqual(url.lastPathComponent, "events")
                    request.reply(page == 0 ? #"""
                    {"previousCursor":"older","events":[
                      {"id":"b","taskId":"selected","kind":"privacy_review","createdAt":2,"display":{"title":"Review"}},
                      {"id":"other","taskId":"unrelated","kind":"released","createdAt":3,"display":{"title":"Other task"}}
                    ]}
                    """# : #"""
                    {"events":[{"id":"a","taskId":"selected","kind":"external_request","createdAt":1,"display":{"title":"Request"}}]}
                    """#)
                }
            }
        }
        let detail = try await task.value
        XCTAssertEqual(detail.exchange.question, "Recorded question")
        XCTAssertEqual(detail.events.map(\.id), ["a", "b"])
    }
}
