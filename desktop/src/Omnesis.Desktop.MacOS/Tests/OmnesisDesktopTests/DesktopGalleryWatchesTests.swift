// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of what assistants ask the owner about watches.
@MainActor
final class DesktopGalleryWatchesTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    static let change = DesktopWatchChange(watchId: "watch-1", changeId: "change-1", name: "Ferry news")

    static func request(status: String = "pending") -> String {
        let decided = status == "pending" ? "" : #","resolvedAt":\#(Access.millis(-5)),"resolvedBy":"owner""#
        return #"""
        "id":"request-1","subscriptionId":"subscription-1","workflowHandle":"ferry-news",
        "integration":{"displayName":"Desk helper","narrativeName":"Desk helper","clientName":"claude-code","source":"token"},
        "status":"\#(status)","interpretedCondition":{"summary":"Ferry times change","pushDetail":"existence"},
        "revisionId":"revision-1","revision":1,"createdAt":\#(Access.millis(-120)),"expiresAt":\#(Access.millis(7000))\#(decided)
        """#
    }

    private static func detail(status: String = "pending", check: String? = nil) -> PortalFixture.Reply {
        let review = check.map { "\"privacyReview\":\($0)," } ?? ""
        return .json(#"""
        {"approval":{\#(request(status: status)),"interpretation":{"summary":"Ferry times change","pushDetail":"existence"},
          "workflowId":"ferry-news","workflow":{"id":"ferry-news","name":"Ferry news","purpose":"Keep the trip to the coast on time"},
          "condition":{"kind":"natural-language","description":"Ferry times change"},
          "reaction":{"kind":"agent-workflow","instruction":"Tell the owner which crossing changed."},"categories":[],"policyRevision":"r1",
          \#(review)
          "connection":{"grantId":"c1","name":"Desk helper"},
          "deliverTo":{"kind":"claude_task","watchId":"watch-1","triggerId":"trig_0417","hookId":"hook-1","awaitingOwner":true,
            "askGrantId":"c1","askConnectionName":"Desk helper"},
          "instructions":{"instructions":"Tell the owner which crossing changed.","prefer":"same_conversation"},
          "firingEstimate":{"watchId":"watch-1","perDay":0.4,"basis":"history","requiresOwnerApproval":true,
            "samples":[{"seq":1,"docId":"d1","title":"Winter timetable","sourceId":"mail:maya"}]}}}
        """#)
    }

    private func photograph(
        _ name: String, _ answers: Access.Answers,
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Access.photograph("watches-" + name, answers, at: .approvals) { store in
            store.approvals.features.watches = true
            try store.approvals.apply(
                watchRequests: [Access.decode(PrivacySubscriptionApprovalSummary.self, "{\(Self.request())}")], watchChanges: [Self.change]
            )
        } prepare: { page, library in
            try await prepare(page, library)
        }
    }

    private static let path = "/admin/privacy/subscription-approvals/request-1"

    func testAnAssistantAsksForAWatch() async throws {
        try await photograph("request", ["GET " + Self.path: Self.detail()]) { page, _ in
            try await page.press("approval-watch-request-request-1")
            try await page.shows(id: "watch-request-condition")
        }
        try await photograph("request-gone", ["GET " + Self.path: Self.detail()]) { page, library in
            try await page.press("approval-watch-request-request-1")
            try await page.shows(id: "watch-request-condition")
            library.store.approvals.apply(watchRequests: [])
            try await page.shows(id: "request-gone")
        }
        try await photograph("request-decided", ["GET " + Self.path: Self.detail()]) { page, library in
            try await page.press("approval-watch-request-request-1")
            try await page.shows(id: "watch-request-approve")
            library.answer("POST " + Self.path + "/resolve", .json("{}"))
            library.answer("GET " + Self.path, Self.detail(status: "approved"))
            try await page.press("watch-request-approve")
            try await page.shows("its Claude task is not confirmed")
        }
    }

    /// A review that left the decision to the owner, because of `cause`.
    private static func check(_ cause: String, _ rationale: String) -> String {
        #"""
        {"recipeVersion":"1","provider":"example","model":"checker","policyRevision":"r1","policyFamilyId":"guarded",
         "policyFamilyName":"Guarded","findings":[],"rationale":"\#(rationale)","fallbackCause":"\#(cause)"}
        """#
    }

    func testThePrivacyCheckOfAWatchLeftTheDecisionToYou() async throws {
        for (name, check) in [
            ("request-check-unsure", Self.check("low_confidence", "The crossing may say where you are going.")),
            ("request-check-failed", Self.check("request_failed", "")),
        ] {
            try await photograph(name, ["GET " + Self.path: Self.detail(check: check)]) { page, _ in
                try await page.press("approval-watch-request-request-1")
                try await page.shows(id: "watch-request-check")
                try await page.reveal("watch-request-check")
            }
        }
    }

    func testAnAssistantAsksToChangeAWatch() async throws {
        let instructions = PortalFixture.Reply.json(#"""
        {"instructions":"Tell the owner","prefer":"same_conversation",
         "change":{"id":"change-1","instructions":"Book the next one","prefer":"same_conversation","requestedAt":\#(Access.millis(-120)),
           "stepUpRequired":false}}
        """#)
        try await photograph("change", ["GET /admin/watch/watches/watch-1/instructions": instructions]) { page, _ in
            try await page.press("approval-watch-change-watch-1")
            try await page.shows(id: "watch-change-proposed")
        }
        try await photograph("change-replaced", ["GET /admin/watch/watches/watch-1/instructions": instructions]) { page, library in
            try await page.press("approval-watch-change-watch-1")
            try await page.shows("Book the next one")
            library.answer("GET /admin/watch/watches/watch-1/instructions", .json(#"""
            {"instructions":"Tell the owner","prefer":"same_conversation",
             "change":{"id":"change-2","instructions":"Write to the port","prefer":"same_conversation","requestedAt":\#(Access.millis(-5)),
               "stepUpRequired":false}}
            """#))
            library.store.approvals.apply(watchChanges: [DesktopWatchChange(watchId: "watch-1", changeId: "change-2", name: "Ferry news")])
            try await page.shows("Write to the port")
            try await page.shows("This request changed while you were reading it.")
        }
    }
}
