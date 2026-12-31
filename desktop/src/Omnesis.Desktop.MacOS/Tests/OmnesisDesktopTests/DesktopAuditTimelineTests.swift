// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopAuditTimelineTests: XCTestCase {
    private func exchange(
        _ id: String,
        _ outcome: PrivacyExchangeOutcome,
        at createdAt: Int64,
        held: Bool = false
    )
        -> PrivacyExchangePresentation {
        PrivacyExchangePresentation(
            taskId: id, conversationId: "c", workflowId: "w",
            externalAgent: PrivacyExternalAgent(displayName: "Invented assistant", integrationSlug: "invented", source: .principal),
            workflow: PrivacyExchangeWorkflow(name: "Answer", purpose: "Answer"),
            question: "An invented question \(id)", status: .released, outcome: outcome, createdAt: createdAt, resolvedAt: nil,
            sharedAt: nil, sharedAnswer: nil, pendingCandidate: nil, reductions: [],
            approval: held ? PrivacyExchangeApproval(id: "a-\(id)", status: .pending, expiresAt: createdAt + 60000, resolvedAt: nil) : nil,
            userDecision: nil, review: nil
        )
    }

    private func session(_ id: String, at lastEventAt: Int64) throws -> DirectAuditSessionSummary {
        try JSONDecoder().decode(DirectAuditSessionSummary.self, from: Data(#"""
        {"id":"\#(id)","ownerId":"o","principalId":"p","principalName":"Invented assistant","credentialId":"c","grantId":"g",
        "heuristicKey":"h","createdAt":\#(lastEventAt),"lastEventAt":\#(lastEventAt),"eventCount":3}
        """#.utf8))
    }

    private func timeline(_ exchanges: [PrivacyExchangePresentation], direct: [DirectAuditSessionSummary]) async -> AuditTimelineModel {
        let model = AuditTimelineModel(loaders: .init(
            answers: { _ in .init(items: exchanges, nextCursor: nil) },
            direct: { _ in direct }
        ))
        await model.refresh()
        return model
    }

    func testAnswersAndDirectReadsShareOneNewestFirstTimelineWithHeldAnswersPinned() async throws {
        let model = try await timeline(
            [exchange("e1", .shared, at: 3000), exchange("e2", .needsReview, at: 2000, held: true)],
            direct: [session("s1", at: 2500)]
        )
        let rows = DesktopAuditFeed.entries(model.window(for: .all), filter: AuditTimelineFilter())
        XCTAssertEqual(rows.map(\.source), [.answer, .direct], "Newest first, the held answer left out")
        XCTAssertEqual(DesktopAuditFeed.waiting(model).count, 1)
    }

    func testAnAnswerHeldBeforeTheLoadedOnesIsPinned() async throws {
        let loaded = [exchange("e1", .shared, at: 3000), exchange("e2", .needsReview, at: 2000, held: true)]
        let page = try JSONDecoder().decode(PrivacyApprovalPage.self, from: Data(#"""
        {"approvals":[{"id":"a-old","taskId":"old","workflowId":"w","conversationId":"c","workflowName":"Answer",
        "status":"pending","createdAt":1,"expiresAt":9000,"resolvedAt":null}],"nextCursor":null,"totalCount":2}
        """#.utf8))
        let model = AuditTimelineModel(loaders: .init(
            answers: { _ in .init(items: loaded, nextCursor: "older") },
            direct: { _ in [] },
            waiting: { page },
            held: { id in
                PrivacyApprovalDetail(
                    id: id, taskId: "old", workflowId: "w", conversationId: "c", workflowName: "Answer", status: .pending,
                    createdAt: 1, expiresAt: 9000, resolvedAt: nil, workflowPurpose: "Answer", question: "An older question",
                    candidateAnswer: "An invented answer",
                    review: PrivacyReviewRecord(
                        recipeVersion: "1", provider: nil, model: nil, confidence: nil, policyRevision: "1", findings: [], rationale: ""
                    )
                )
            }
        ))
        await model.refresh()
        // The oldest loaded row sits on the window's boundary; it waits all the same.
        XCTAssertEqual(DesktopAuditFeed.waiting(model).map(\.id), ["answer:e2", "answer:old"])
    }

    func testKindAndOutcomeFiltersNarrowTheTimeline() async throws {
        let model = try await timeline(
            [exchange("e1", .shared, at: 3000), exchange("e2", .notShared, at: 2000)],
            direct: [session("s1", at: 2500)]
        )
        let direct = DesktopAuditFeed.entries(model.window(for: .direct), filter: AuditTimelineFilter(kind: .direct))
        XCTAssertEqual(direct.map(\.source), [.direct])
        let shared = DesktopAuditFeed.entries(model.window(for: .answer), filter: AuditTimelineFilter(kind: .answer, outcome: .shared))
        XCTAssertEqual(shared.count, 1)
        XCTAssertEqual(model.kinds, [.all, .answer, .direct], "Watches is offered only when the library has it")
    }

    func testACallRecordShowsItsArgumentsAndResult() {
        let record = JSONValue.object([
            "tool": .string("search"),
            "args": .object(["query": .string("Q4 budget")]),
            "result": .object(["count": .int(2)]),
        ])
        guard case .call(let arguments, let result) = DesktopDirectSessionModel.record(record) else {
            return XCTFail("A call record shows its arguments and result")
        }
        XCTAssertTrue(arguments?.contains("Q4 budget") == true)
        XCTAssertTrue(result?.contains("\"count\"") == true)
    }

    func testARefusedCallHasNoResultAndAnOversizedRecordOnlyItsSize() {
        let refused = JSONValue.object(["tool": .string("read"), "args": .object([:]), "result": .null])
        guard case .call(_, let result) = DesktopDirectSessionModel.record(refused) else { return XCTFail("A call record") }
        XCTAssertNil(result)
        let sentinel = JSONValue.object(["truncated": .bool(true), "originalBytes": .int(900_000), "reason": .string("size")])
        XCTAssertEqual(DesktopDirectSessionModel.record(sentinel), .truncated(originalBytes: 900_000))
    }
}
