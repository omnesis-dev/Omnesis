// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of the privacy policies: "Balanced", which "Everyday" uses, and "Strict", which nothing uses.
@MainActor
final class DesktopGalleryPoliciesTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    private static let revision = String(repeating: "a", count: 64)
    private static let short = "Share little.\nNever share addresses."

    private static func quoted(_ text: String) throws -> String {
        try String(decoding: JSONEncoder().encode(text), as: UTF8.self)
    }

    private static func document(_ text: String, version: Int = 2, revision: String = revision) throws -> PortalFixture.Reply {
        try .json(#"""
        {"policy":\#(quoted(text)),"revision":"\#(revision)","generation":\#(version),"familyId":"strict","familyName":"Strict",
         "familyVersion":\#(version),"updatedAt":\#(Access.millis(-172_800))}
        """#)
    }

    private static func version(_ number: Int, _ action: String, days: Double, policy: String? = nil) throws -> String {
        try #"""
        {"generation":\#(number),"familyVersion":\#(number),"revision":"\#(revision)","action":"\#(action)",
         "createdAt":\#(Access.millis(-86400 * days))\#(policy.map { try ",\"policy\":" + quoted($0) } ?? "")}
        """#
    }

    private static func family(_ id: String, _ name: String) -> String {
        #"""
        {"id":"\#(id)","name":"\#(name)","currentRevision":"\#(revision)","currentVersion":2,"updatedAt":\#(Access.millis(-172_800)),
         "archivedAt":null,"affectedGrantIds":[],"deletionBlockedReason":null}
        """#
    }

    private static func answers(_ text: String) throws -> Access.Answers {
        let policies = "GET /admin/privacy/policies"
        return try [
            policies: .json(#"{"policies":[\#(family("balanced", "Balanced")),\#(family("strict", "Strict"))]}"#),
            policies + "/strict": document(text),
            policies + "/strict/history": .json(#"""
            {"versions":[\#(version(2, "edit", days: 2)),\#(version(1, "template", days: 40))],"nextBefore":null}
            """#),
            policies + "/strict/history/1": .json(#"{"version":\#(version(1, "template", days: 40, policy: "Share little."))}"#),
            "GET /admin/privacy/policy/templates": .json(#"""
            {"templates":[
              {"id":"guarded","name":"Guarded","description":"Shares little and asks you often.","isDefault":false,
               "policy":\#(quoted("Share only whether something exists. Ask about everything else."))},
              {"id":"open","name":"Open","description":"Shares most things and asks you rarely.","isDefault":true,
               "policy":\#(quoted("Share plans, preferences and summaries. Ask about health and money."))}]}
            """#),
        ]
    }

    /// Photographs the page of "Strict", or what `prepare` opens from it. A draft is what the owner wrote before.
    private func photograph(
        _ name: String, _ text: String = short, draft: String? = nil,
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        defer { DesktopPolicyDrafts.keep(nil, for: "strict") }
        try await Access.photograph("policies-" + name, Self.answers(text), at: .assistants) { _ in
            DesktopPolicyDrafts.keep(draft.map { DesktopPolicyDraft(text: $0, baseRevision: Self.revision) }, for: "strict")
        } prepare: { page, library in
            try await page.press("assistant-policies")
            try await page.press("policy-row-strict")
            try await page.shows("No assistant or access level uses this policy")
            try await prepare(page, library)
        }
    }

    // MARK: The list

    func testThePolicies() async throws {
        for (name, answer, text) in try [
            ("list", nil, "Strict"), ("loading", .held, "Privacy policies"),
            ("none", .json(#"{"policies":[]}"#), "No privacy policies yet"),
        ] as [(String, PortalFixture.Reply?, String)] {
            var answers = try Self.answers(Self.short)
            answers["GET /admin/privacy/policies"] = answer ?? answers["GET /admin/privacy/policies"]
            try await Access.photograph("policies-" + name, answers, at: .assistants) { page, _ in
                try await page.press("assistant-policies")
                try await page.shows(text)
            }
        }
    }

    func testANewPolicyStartsFromATemplate() async throws {
        try await Access.photograph("policies-new", Self.answers(Self.short), at: .assistants) { page, _ in
            try await page.press("assistant-policies")
            try await page.press("policies-new")
            try await page.press("policy-template-guarded")
            try await page.shows("Share only whether something exists")
        }
    }

    // MARK: One policy

    func testAPolicyWithoutATableIsText() async throws {
        try await photograph("text") { page, _ in
            try await page.shows(id: "policy-editor")
        }
        try await photograph("draft", draft: "Share little.\nNever share health.") { page, _ in
            try await page.shows("Never share health")
            try await page.reveal("policy-review")
        }
    }

    func testAPolicyIsReadBySection() async throws {
        let guarded = try DesktopPolicyFixture.text("guarded")
        try await photograph("sections", guarded) { page, _ in
            try await page.shows("What may leave")
        }
        try await photograph("disagree", DesktopPolicyFixture.text("row-promises-what-is-blocked")) { page, _ in
            try await page.shows(id: "policy-agree")
        }
        try await photograph("rule", guarded) { page, _ in
            try await page.press("policy-rule-5")
            try await page.shows(id: "policy-rule-summary")
        }
        try await photograph("rule-credentials", guarded) { page, _ in
            try await page.press("policy-rule-8")
            try await page.shows(id: "policy-rule-credentials")
        }
        try await photograph("section", guarded) { page, _ in
            try await page.press(titled: "Additional instructions")
            try await page.shows(id: "policy-section-text")
        }
        try await photograph("section-credentials", guarded) { page, _ in
            try await page.press(titled: "Always requires approval")
            try await page.shows(id: "policy-section-text")
            try await page.rewrite("## Always requires approval\n\n- Ask me first.")
            try await page.shows(id: "policy-section-credentials")
        }
    }

    // MARK: Changing it

    func testReviewingChanges() async throws {
        try await photograph("review", draft: "Share little.\nNever share health.") { page, _ in
            try await page.press("policy-review")
            try await page.waits(for: "Save Policy") { try page.enabled("policy-save") }
        }
        let guarded = try DesktopPolicyFixture.text("guarded")
        let blocks = try XCTUnwrap(PrivacyPolicySections(guarded).settingCredentialApproval(false))
        try await photograph("review-credentials", guarded, draft: blocks) { page, _ in
            try await page.press("policy-review")
            try await page.shows(id: "policy-review-credentials")
            try await page.waits(for: "Save Policy") { try page.enabled("policy-save") }
        }
        try await photograph("conflict", draft: "Share nothing.") { page, library in
            try await page.press("policy-review")
            library.answer("PATCH /admin/privacy/policies/strict", .status(409, #"{"error":"The policy changed."}"#))
            try library.answer("GET /admin/privacy/policies/strict", Self.document(
                "Share little.\nNever share photos.", version: 3, revision: String(repeating: "b", count: 64)
            ))
            try await page.press("policy-save")
            try await page.shows("The policy changed elsewhere")
        }
    }

    func testAnOlderVersion() async throws {
        try await photograph("version") { page, _ in
            try await page.press("policy-version-1")
            try await page.shows(id: "policy-restore")
            try await page.shows("Restoring this version makes these changes")
        }
    }
}
