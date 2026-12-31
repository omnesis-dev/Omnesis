// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of what waits for the owner: the sidebar's row, the page that lists it, and one answer.
@MainActor
final class DesktopGalleryApprovalsTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    static let agent = #"{"displayName":"Desk helper","narrativeName":"Desk helper","clientName":"claude-code","source":"principal"}"#

    private static func answer(status: String = "pending") -> String {
        #"""
        "id":"answer-1","taskId":"t1","workflowId":"trip","conversationId":"c1","workflowName":"Trip","externalAgent":\#(agent),
        "status":"\#(status)","createdAt":\#(Access.millis(-120)),"expiresAt":\#(Access.millis(3000)),"resolvedAt":null
        """#
    }

    private static func detail(status: String = "pending", answer text: String = "At noon.") -> PortalFixture.Reply {
        .json(#"""
        {"approval":{\#(answer(status: status)),"workflowPurpose":"Plan the trip","question":"When does the ferry leave?",
          "candidateAnswer":"\#(text) [See the timetable](https://ferry.example.com/t).",
          "candidateCitations":[{"documentId":"d1","sourceType":"notes","title":"Trip plan","sourceUrl":"https://notes.example.com/1"}],
          "review":{"recipeVersion":"1","policyRevision":"r1","policyFamilyId":"balanced","policyFamilyName":"Balanced","findings":[],
            "rationale":"Travel plans need your approval."}}}
        """#)
    }

    /// Everything that can wait: an assistant to connect, an answer, two watches and a phone.
    private static func fill(_ store: DesktopStore) throws {
        store.approvals.features.watches = true
        try store.approvals.apply(
            answers: [Access.decode(PrivacyApprovalSummary.self, "{\(answer())}")],
            connections: [Access.decode(AccessPendingRequest.self, Access.request("codex"))],
            deviceRequests: [DesktopGalleryDevicesTests.request()],
            watchRequests: [Access.decode(PrivacySubscriptionApprovalSummary.self, "{\(DesktopGalleryWatchesTests.request())}")],
            watchChanges: [DesktopGalleryWatchesTests.change]
        )
    }

    private static func waits(_ store: DesktopStore) throws {
        try store.approvals.apply(answers: [Access.decode(PrivacyApprovalSummary.self, "{\(answer())}")])
    }

    private func photograph(
        _ name: String, _ answers: Access.Answers = [:], at place: DesktopStore.Destination = .approvals,
        setUp: @escaping (DesktopStore) throws -> Void = waits,
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Access.photograph(
            "approvals-" + name, ["GET /admin/privacy/approvals/answer-1": Self.detail()].merging(answers) { $1 },
            at: place, setUp: setUp, prepare: prepare
        )
    }

    func testTheSidebar() async throws {
        try await photograph("sidebar", at: .ask) { page, _ in
            try await page.shows("Approvals waiting")
        }
        try await photograph("sidebar-none", at: .ask) { _ in } prepare: { page, _ in
            try await page.shows("Assistants")
            try await page.hides("Approvals waiting")
        }
    }

    func testTheListOfWhatWaits() async throws {
        try await photograph("all", setUp: Self.fill) { page, _ in
            try await page.shows(id: "approval-answer-answer-1")
            try await page.shows("4821-1937")
        }
        try await photograph("none") { _ in } prepare: { page, _ in
            try await page.shows(id: "approvals-none")
        }
        let failing: Access.Answers = ["GET /admin/privacy/approvals": .status(500), "GET /admin/access": .status(500)]
        try await photograph("unchecked", failing) { _ in } prepare: { page, library in
            try await library.store.approvals.refresh(context: XCTUnwrap(library.store.apiContext))
            try await page.shows("Omnesis keeps trying")
        }
    }

    func testOneAnswer() async throws {
        try await photograph("answer") { page, _ in
            try await page.press("approval-answer-answer-1")
            try await page.shows(id: "held-answer-candidate")
        }
        try await photograph("answer-decided", ["GET /admin/privacy/approvals/answer-1": Self.detail(status: "approved")]) { page, _ in
            try await page.press("approval-answer-answer-1")
            try await page.shows("This request was already decided.")
            try await page.shows("Desk helper asked a question")
        }
        try await photograph("answer-changed") { page, library in
            try await page.press("approval-answer-answer-1")
            try await page.shows("At noon.")
            library.answer("GET /admin/privacy/approvals/answer-1", Self.detail(answer: "At one."))
            try await page.press("held-answer-approve")
            try await page.shows("This request changed while you were reading it.")
            try await page.shows("At one.")
            XCTAssertFalse(library.wasAsked("POST /admin/privacy/approvals/answer-1/approve"), "Only the text that was read is sent")
        }
        try await photograph("answer-gone") { page, library in
            try await page.press("approval-answer-answer-1")
            try await page.shows(id: "held-answer-candidate")
            library.store.approvals.apply(answers: [])
            try await page.shows(id: "request-gone")
        }
        try await photograph("answer-unread", ["GET /admin/privacy/approvals/answer-1": .status(500)]) { page, library in
            try await page.press("approval-answer-answer-1")
            try await page.shows("This request could not be opened.")
            library.answer("GET /admin/privacy/approvals/answer-1", Self.detail())
            try await page.press(titled: "Try Again")
            try await page.shows(id: "held-answer-candidate")
        }
        try await photograph("answer-refused") { page, library in
            try await page.press("approval-answer-answer-1")
            try await page.shows(id: "held-answer-candidate")
            library.answer("POST /admin/privacy/approvals/answer-1/approve", .status(409, #"{"error":"The answer changed."}"#))
            library.answer(
                "GET /admin/privacy/approvals",
                .json("{\"approvals\":[{\(Self.answer())}],\"nextCursor\":null,\"totalCount\":1}")
            )
            try await page.press("held-answer-approve")
            try await page.shows("This answer could not be approved")
        }
    }
}
