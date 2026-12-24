// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Privacy policies and the approval hook, against a live gateway.
final class GatewayLiveE2EPoliciesTests: GatewayLiveE2ECase {
    private var privacy: PrivacyClient {
        PrivacyClient(baseURL: baseURL, token: token, session: session)
    }

    private func family(_ id: String) async throws -> PrivacyPolicyFamilySummary? {
        try await privacy.listPolicyFamilies().first { $0.id == id }
    }

    func testAPolicyIsMadeEditedRestoredAndDeleted() async throws {
        let templates = try await privacy.listPolicyTemplates()
        XCTAssertEqual(templates.filter(\.isDefault).count, 1)
        XCTAssertTrue(templates.allSatisfy { !$0.id.isEmpty && !$0.name.isEmpty && !$0.description.isEmpty })
        let before = try await Set(privacy.listPolicyFamilies().map(\.id))

        let created = try await privacy.createPolicyFamily(name: "Fictional workshop", templateId: XCTUnwrap(templates.first).id)
        let id = try XCTUnwrap(created.familyId)
        XCTAssertFalse(created.policy.isEmpty)
        let listed = try await family(id)
        XCTAssertEqual(listed?.name, "Fictional workshop")
        XCTAssertEqual(listed?.currentVersion, 1)
        XCTAssertEqual(listed?.deletion, .allowed)

        _ = try await privacy.renamePolicyFamily(id: id, name: "Garden workshop")
        let renamed = try await family(id)
        XCTAssertEqual(renamed?.name, "Garden workshop")

        let text = created.policy + "\nNever share the fictional guest list.\n"
        let saved = try await privacy.savePolicyFamily(id: id, policy: text, expectedRevision: created.revision)
        XCTAssertNotEqual(saved.revision, created.revision)
        XCTAssertEqual(trimmed(saved.policy), trimmed(text))
        let stale = try await refusal {
            try await privacy.savePolicyFamily(id: id, policy: "Overwritten", expectedRevision: created.revision)
        }
        XCTAssertEqual(stale.status, 409)

        let restored = try await privacy.restorePolicyVersion(id: id, version: 1, expectedRevision: saved.revision)
        XCTAssertEqual(restored.policy, created.policy)
        let history = try await privacy.policyHistory(id: id)
        XCTAssertEqual(history.versions.map(\.familyVersion), [3, 2, 1])
        XCTAssertEqual(history.versions.map(\.action), [.restored(from: 1), .edited, .fromTemplate])
        XCTAssertTrue(history.versions.allSatisfy { !$0.revision.isEmpty && $0.createdAt != nil })
        XCTAssertNil(history.nextBeforeVersion)
        let newest = try await privacy.policyHistory(id: id, limit: 1)
        let next = try await privacy.policyHistory(id: id, beforeVersion: newest.nextBeforeVersion, limit: 1)
        XCTAssertEqual(next.versions.map(\.familyVersion), [2])
        let second = try await privacy.policyVersionText(id: id, version: 2)
        XCTAssertEqual(trimmed(second), trimmed(text))

        let copy = try await required(privacy.duplicatePolicyFamily(id: id, name: "Garden copy").familyId)
        XCTAssertNotEqual(copy, id)
        try await privacy.deletePolicyFamily(id: copy)
        try await privacy.deletePolicyFamily(id: id)
        let after = try await privacy.listPolicyFamilies().filter { $0.archivedAt == nil }.map(\.id)
        XCTAssertEqual(Set(after), before)
    }

    func testAPolicyInUseSaysWhyItCannotBeDeleted() async throws {
        let families = try await privacy.listPolicyFamilies()
        let used = try XCTUnwrap(families.first { !$0.affectedGrantIds.isEmpty })
        guard case .blocked(let reason) = used.deletion else { return XCTFail("\(used.deletion)") }
        XCTAssertFalse(reason.isEmpty)
        let refused = try await refusal { try await privacy.deletePolicyFamily(id: used.id) }
        XCTAssertEqual(refused.status, 409)
    }

    func testTheApprovalHookIsSetRotatedAndTurnedOff() async throws {
        let url = "https://hooks.example.com/decide"
        let before = try await privacy.approvalHook()
        XCTAssertFalse(before.enabled)
        let saved = try await privacy.saveApprovalHook(url: url, publicKey: nil, stepUp: noPasskey)
        XCTAssertTrue(saved.settings.enabled)
        XCTAssertFalse(saved.bearerToken.isEmpty)
        let set = try await privacy.approvalHook()
        XCTAssertEqual(set.url, url)
        let rotated = try await privacy.rotateApprovalHook(stepUp: noPasskey)
        XCTAssertNotEqual(rotated.bearerToken, saved.bearerToken)
        try await privacy.disableApprovalHook()
        let after = try await privacy.approvalHook()
        XCTAssertFalse(after.enabled)
    }

    private func trimmed(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
