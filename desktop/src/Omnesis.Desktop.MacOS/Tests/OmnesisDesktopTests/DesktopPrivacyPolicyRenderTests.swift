// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Renders the privacy policy pages — the library, one policy with its history and who it reviews,
/// the review before saving, an earlier version, and a new policy from a template — in Light and
/// Dark, with invented data only.
@MainActor
final class DesktopPrivacyPolicyRenderTests: XCTestCase {
    private let size = CGSize(width: 1080, height: 900)
    /// Read when a test first asks for it: XCTest creates every test before running the first one.
    private lazy var now = Int64(Date().timeIntervalSince1970 * 1000)
    private let household = "11111111-1111-4111-8111-111111111111"
    private let revision = String(repeating: "c", count: 64)
    private let text = """
    # Household assistants

    ## Share
    - Calendar times and places for family events.
    - Shopping lists and recipes.

    ## Ask me first
    - Anything about health appointments.
    """

    private func render(_ view: some View, _ name: String, validate: ((NSView) throws -> Void)? = nil) async throws {
        try await DesktopSnapshotRenderer.render(NavigationStack { view }.environment(DesktopStore.preview()), name: name, size: size,
                                                 validate: validate)
    }

    private func access() throws -> DesktopPolicyAccess {
        try JSONDecoder().decode(DesktopPolicyAccess.self, from: Data("""
        {"defaultPolicyFamilyId":"\(DesktopPolicyLimits.builtInDefaultFamilyId)","policyFamilies":[],
         "levels":[{"id":"l1","name":"Family","rules":[{"capability":"answer","release":{"mode":"reviewed","policyFamilyId":"\(household)"}}],
                    "devices":[{"id":"d1","name":"Kitchen speaker","kind":"integration"}]}],
         "principals":[{"id":"p1","name":"Maya's ChatGPT","revokedAt":null,"grants":[{"levelId":"l1","rules":[],"expiresAt":null,"revokedAt":null}]}]}
        """.utf8))
    }

    private func families() -> [DesktopPolicyFamily] {
        [
            DesktopPolicyFamily(id: DesktopPolicyLimits.builtInDefaultFamilyId, name: "Balanced", currentRevision: revision, currentVersion: 4,
                                updatedAt: now - 86_400_000 * 3, deletionBlockedReason: "The default policy can’t be deleted."),
            DesktopPolicyFamily(id: household, name: "Household assistants", currentRevision: revision, currentVersion: 2,
                                updatedAt: now - 3_600_000, affectedGrantIds: ["g1"]),
            DesktopPolicyFamily(id: "22222222-2222-4222-8222-222222222222", name: "Research desk", currentRevision: revision,
                                currentVersion: 1, updatedAt: now - 86_400_000 * 40),
        ]
    }

    private func policyModel(text: String) -> DesktopPrivacyPolicyModel {
        DesktopPrivacyPolicyModel(
            familyId: household, name: "Household assistants",
            document: DesktopPolicyDocument(policy: text, revision: revision, generation: 2, familyId: household,
                                            familyName: "Household assistants", familyVersion: 2, updatedAt: now - 3_600_000)
        )
    }

    private func policyModel(draft: String? = nil) throws -> DesktopPrivacyPolicyModel {
        let document = DesktopPolicyDocument(policy: text, revision: revision, generation: 2, familyId: household,
                                             familyName: "Household assistants", familyVersion: 2, updatedAt: now - 3_600_000)
        let model = try DesktopPrivacyPolicyModel(
            familyId: household, name: "Household assistants", document: document, family: families()[1], access: access(),
            versions: [
                DesktopPolicyVersion(generation: 2, familyVersion: 2, revision: revision, action: "edit", createdAt: now - 3_600_000),
                DesktopPolicyVersion(generation: 1, familyVersion: 1, revision: revision, action: "template", createdAt: now - 86_400_000 * 9),
            ]
        )
        if let draft { model.edit(draft) }
        return model
    }

    func testLibraryPopulatedAndEmpty() async throws {
        let model = try DesktopPrivacyPoliciesModel(families: families(), access: access(), loaded: true)
        try await render(DesktopPrivacyPoliciesView(model: model), "policies-library") { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Household assistants", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Used by Kitchen speaker and Maya's ChatGPT", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Default policy", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("New Policy", in: hosting))
        }
        try await render(DesktopPrivacyPoliciesView(model: DesktopPrivacyPoliciesModel(loaded: true)), "policies-library-empty") { hosting in
            let actions = try DesktopAccessibilityDriver.elements(in: hosting).filter {
                $0.accessibilityRole() == .button && $0.accessibilityLabel() == "New Policy"
            }
            XCTAssertEqual(actions.count, 1)
            XCTAssertEqual(actions.first?.accessibilityIdentifier(), "policies-new")
        }
        try await render(DesktopPrivacyPoliciesView(model: DesktopPrivacyPoliciesModel()), "policies-library-loading") { hosting in
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("New Policy", in: hosting), "nothing to create from before the library answers")
        }
    }

    func testPolicyPageWithHistoryAndUsage() async throws {
        try await render(DesktopPrivacyPolicyView(familyId: household, name: "Household assistants", model: policyModel()), "policy-page") { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Version history", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Family", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Current version", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Review and Save", in: hosting), "nothing to save before an edit")
        }
        let edited = try policyModel(draft: text + "\n- Never share a home address.")
        try await render(DesktopPrivacyPolicyView(familyId: household, name: "Household assistants", model: edited), "policy-page-edited") { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Review and Save", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Discard Changes", in: hosting))
        }
    }

    func testEditingBySection() async throws {
        let text = try DesktopPolicyFixture.text("guarded")
        let model = policyModel(text: text)
        defer { model.discard() }
        let page = DesktopPrivacyPolicyView(familyId: household, name: model.name, model: model)
        try await render(page, "policy-sections") { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("What may leave", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("policy-rule-0", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("policy-editing", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Review and Save", in: hosting), "nothing to save before an edit")
        }
        let rows = try XCTUnwrap(PrivacyPolicySections(text).rows)
        let row = try XCTUnwrap(rows.first { !$0.isCredentials })
        try await render(DesktopPolicyRulePage(model: model, label: row.label), "policy-rule") { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("policy-rule-exact", in: hosting))
        }
        let credentials = try XCTUnwrap(rows.first(where: \.isCredentials))
        try await render(DesktopPolicyRulePage(model: model, label: credentials.label), "policy-rule-credentials") { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("policy-rule-credentials", in: hosting))
        }
        let opening = try DesktopPolicyFixture.credentialSection(text)
        try await render(DesktopPolicySectionPage(model: model, opening: opening), "policy-section") { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("policy-section-text", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("policy-section-note", in: hosting))
        }
        let writing = DesktopPolicySectionWriting(opening, model: model)
        writing.type("## Always requires approval\n\n- Ask me.")
        try await render(DesktopPolicySectionPage(model: model, opening: opening, writing: writing), "policy-section-credentials") { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("policy-section-align", in: hosting))
        }
        try await render(page, "policy-sections-disagree") { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("policy-agree", in: hosting))
        }
        try await render(DesktopPolicyReviewView(model: model), "policy-review-credentials") { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("won’t be able to approve them", in: hosting))
        }
    }

    func testReviewOpensFromAnEditedPolicyAndBackKeepsTheDraft() async throws {
        let draft = text + "\n- Ask before sharing appointment times."
        let edited = try policyModel(draft: draft)
        defer { edited.discard() }
        try await checkDesktopNestedPage(
            DesktopPrivacyPolicyView(familyId: household, name: edited.name, model: edited),
            store: DesktopStore.preview(), action: "policy-review", destination: "Check what assistants may share"
        )
        XCTAssertEqual(edited.draft, draft)
        XCTAssertEqual(edited.document?.policy, text)
    }

    func testReviewShowsTheDiffAndWhoItChanges() async throws {
        let edited = try policyModel(draft: text.replacingOccurrences(of: "Shopping lists and recipes.", with: "Shopping lists only.")
            + "\n- Never share a home address.")
        try await render(DesktopPolicyReviewView(model: edited), "policy-review") { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Check what assistants may share", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("2 lines added, 1 removed.", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Removed, old line 5", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Added, new line 5", in: hosting))
        }
    }

    func testEarlierVersionShowsWhatRestoringChanges() async throws {
        let model = try policyModel()
        let version = DesktopPolicyVersion(generation: 1, familyVersion: 1, revision: revision, action: "template", createdAt: now - 86_400_000 * 9,
                                           policy: "# Household assistants\n\n## Share\n- Calendar times only.")
        try await render(DesktopPolicyVersionView(model: model, version: model.versions[1], detail: version), "policy-version") { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Restore as New Version", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("What restoring changes", in: hosting))
        }
    }

    func testNewPolicyFromATemplate() async throws {
        let templates = [
            DesktopPolicyTemplate(id: "guarded", name: "Guarded", description: "Asks before sharing anything personal.", isDefault: false,
                                  policy: "# Guarded\nAsk before sharing."),
            DesktopPolicyTemplate(id: "balanced", name: "Balanced", description: "Shares everyday details and asks about sensitive ones.",
                                  isDefault: true, policy: "# Balanced\n\n- Share everyday details.\n- Ask about health and money."),
            DesktopPolicyTemplate(id: "open", name: "Open", description: "Shares most things; still holds secrets back.", isDefault: false,
                                  policy: "# Open"),
        ]
        try await render(DesktopPolicyCreateView(templates: templates), "policy-create") { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("What Balanced says", in: hosting), "the default template is chosen and previewed")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Name the policy to create it.", in: hosting))
        }
    }
}
