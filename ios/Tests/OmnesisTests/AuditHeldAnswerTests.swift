// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Held answers older than the ones the Audit timeline loaded.
final class AuditHeldAnswerTests: XCTestCase {
    private static func held(_ number: Int, status: PrivacyApprovalStatus = .pending) -> PrivacyApprovalDetail {
        PrivacyApprovalDetail(
            id: "approval-\(number)",
            taskId: "held-\(number)",
            workflowId: "w",
            conversationId: "c",
            workflowName: "Answer",
            status: status,
            createdAt: Int64(number),
            expiresAt: Int64(number),
            resolvedAt: nil,
            workflowPurpose: "Answer",
            question: "Invented question \(number)",
            candidateAnswer: "An invented held answer.",
            review: PrivacyReviewRecord(
                recipeVersion: "1",
                provider: nil,
                model: nil,
                confidence: nil,
                policyRevision: "1",
                findings: [],
                rationale: ""
            )
        )
    }

    private static func waiting(_ numbers: [Int]) -> PrivacyApprovalPage {
        let approvals = numbers.map { number in
            PrivacyApprovalSummary(
                id: "approval-\(number)",
                taskId: "held-\(number)",
                workflowId: "w",
                conversationId: "c",
                workflowName: "Answer",
                status: .pending,
                createdAt: Int64(number),
                expiresAt: Int64(number),
                resolvedAt: nil
            )
        }
        return PrivacyApprovalPage(approvals: approvals, nextCursor: nil, totalCount: numbers.count)
    }

    @MainActor
    private func heldModel(
        loaded: [Int],
        waiting: @escaping @Sendable () async throws -> PrivacyApprovalPage,
        held: @escaping @Sendable (String) async throws -> PrivacyApprovalDetail
    ) async
        -> AuditTimelineModel {
        let exchanges = loaded.map { PrivacyExchangePresentation(held: Self.held($0)) }
        let model = AuditTimelineModel(loaders: AuditTimelineModel.Loaders(
            answers: { _ in AuditTimelineModel.Page(items: exchanges, nextCursor: "older") },
            direct: { _ in [] },
            waiting: waiting,
            held: held
        ))
        await model.refresh()
        return model
    }

    @MainActor
    func testAnAnswerHeldBeforeTheLoadedOnesIsPinnedOnce() async {
        let model = await heldModel(loaded: [1], waiting: { Self.waiting([1, 90]) }, held: { id in
            XCTAssertEqual(id, "approval-90", "A loaded one needs no second read")
            return Self.held(90)
        })
        XCTAssertEqual(model.pinnedAnswers.compactMap(\.approval?.id), ["approval-90", "approval-1"])
        XCTAssertEqual(model.waitingCount, 2)
        XCTAssertNil(model.heldError)
    }

    @MainActor
    func testTheSoonestToLapseArePinnedAndTheRestAreCounted() async {
        let model = await heldModel(loaded: [], waiting: { Self.waiting([7, 6, 5, 4, 3, 2]) }, held: { id in
            Self.held(Int(id.dropFirst("approval-".count)) ?? 0)
        })
        XCTAssertEqual(model.pinnedAnswers.compactMap(\.approval?.id), (2 ... 6).map { "approval-\($0)" })
        XCTAssertEqual(model.waitingCount, 6)
    }

    @MainActor
    func testAGatewayWithoutTheListPinsTheLoadedAnswersAndReportsNothing() async {
        for failure in [GatewayClient.Error.notFound, .decoding("no totalCount")] {
            let model = await heldModel(loaded: [1], waiting: { throw failure }, held: { _ in throw failure })
            XCTAssertEqual(model.pinnedAnswers.compactMap(\.approval?.id), ["approval-1"])
            XCTAssertNil(model.heldError)
        }
    }

    @MainActor
    func testAHeldAnswerThatCannotBeReadIsReportedAndOneAlreadyDecidedIsNot() async {
        let model = await heldModel(loaded: [], waiting: { Self.waiting([1, 2, 3]) }, held: { id in
            switch id {
            case "approval-1": throw GatewayClient.Error.notFound
            case "approval-2": throw GatewayClient.Error.serverError(status: 500, body: "")
            default: Self.held(3)
            }
        })
        XCTAssertEqual(model.pinnedAnswers.compactMap(\.approval?.id), ["approval-3"])
        XCTAssertEqual(model.heldError as? GatewayClient.Error, .serverError(status: 500, body: ""))
    }
}
