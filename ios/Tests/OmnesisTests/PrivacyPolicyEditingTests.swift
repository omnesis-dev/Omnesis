// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Changing policies from the app: the requests, what happens when the text changed in between, and what a
/// gateway that lacks a route or a field does to the screen.
final class PrivacyPolicyEditingTests: PrivacyClientTestCase {
    private let family = "policy-work-safe"

    private func document(_ policy: String, _ revision: String, name: String = "Work safe") -> String {
        """
        {"policy":"\(policy)","revision":"\(revision)","updatedAt":1786851000000,"generation":7,"digest":"d",
        "familyId":"\(family)","familyName":"\(name)","familyVersion":3}
        """
    }

    private let conflict = #"{"error":"The policy changed.","code":"PRIVACY_POLICY_CONFLICT","detail":{"revision":"r2"}}"#

    /// A client whose answers are taken in order; the last one repeats.
    private func client(_ answers: [(Int, String)]) -> (PrivacyClient, MockSession) {
        let session = MockSession()
        var remaining = answers
        session.responder = { [weak self] request in
            let answer = remaining.count > 1 ? remaining.removeFirst() : remaining[0]
            return self!.response(request, status: answer.0, body: answer.1)
        }
        return (PrivacyClient(baseURL: baseURL, token: "omn_test", session: session), session)
    }

    private func body(_ request: URLRequest) throws -> NSDictionary {
        try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? NSDictionary)
    }

    @MainActor
    private func openModel(_ client: PrivacyClient, drafts: PrivacyPolicyDraftStore? = nil) async -> PrivacyPolicyModel {
        let model = PrivacyPolicyModel(familyId: family, name: nil, drafts: drafts ?? PrivacyPolicyDraftStore())
        await model.load(client)
        return model
    }

    // MARK: - Requests

    func testEveryWriteAddressesItsPolicyAndNamesTheRevisionItChanges() async throws {
        let (client, session) = client([(200, document("x", "r2"))])
        _ = try await client.savePolicyFamily(id: family, policy: "new", expectedRevision: "r1")
        _ = try await client.renamePolicyFamily(id: family, name: "Desk")
        _ = try await client.restorePolicyVersion(id: family, version: 2, expectedRevision: "r1")
        _ = try await client.duplicatePolicyFamily(id: family, name: "Desk copy")
        _ = try await client.createPolicyFamily(name: "Travel", templateId: "balanced")
        try await client.deletePolicyFamily(id: family)

        let path = "/admin/privacy/policies/\(family)"
        XCTAssertEqual(
            session.requests.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" },
            [
                "PATCH \(path)", "PATCH \(path)", "POST \(path)/restore", "POST \(path)/fork",
                "POST /admin/privacy/policies", "DELETE \(path)",
            ]
        )
        XCTAssertEqual(try body(session.requests[0]), ["policy": "new", "expectedRevision": "r1"])
        XCTAssertEqual(try body(session.requests[1]), ["name": "Desk"])
        XCTAssertEqual(try body(session.requests[2]), ["version": 2, "expectedRevision": "r1"])
        XCTAssertEqual(try body(session.requests[3]), ["name": "Desk copy"])
        XCTAssertEqual(try body(session.requests[4]), ["name": "Travel", "templateId": "balanced"])
    }

    func testHistoryKeepsAVersionWhoseActionThisAppDoesNotKnow() async throws {
        let (client, session) = client([(200, """
        {"versions":[
        {"familyVersion":3,"revision":"r3","createdAt":3,"action":"restore","restoredFromVersion":1,"generation":9},
        {"familyVersion":2,"revision":"r2","createdAt":2,"action":"merged"},
        {"familyVersion":1,"revision":"r1","createdAt":1,"action":"template"}],
        "pageInfo":{"hasMore":true,"limit":3,"nextBeforeVersion":1}}
        """)])
        let page = try await client.policyHistory(id: family, beforeVersion: 4)
        XCTAssertEqual(page.versions.map(\.action), [.restored(from: 1), .changed, .fromTemplate])
        XCTAssertEqual(page.nextBeforeVersion, 1)
        XCTAssertEqual(queryItems(session.requests[0]), ["limit": "50", "beforeVersion": "4"])
    }

    // MARK: - Saving

    @MainActor
    func testSavingNamesTheRevisionOnScreenAndEndsTheDraft() async throws {
        let (client, session) = client([(200, document("old", "r1")), (200, document("new", "r2"))])
        let drafts = PrivacyPolicyDraftStore()
        let model = await openModel(client, drafts: drafts)
        XCTAssertFalse(model.canSave)
        model.edit("new")
        XCTAssertNotNil(drafts[baseURL, family])

        let outcome = await model.save(client)

        XCTAssertEqual(outcome, .saved)
        XCTAssertEqual(try body(session.requests[1])["expectedRevision"] as? String, "r1")
        XCTAssertEqual(model.document?.revision, "r2")
        XCTAssertFalse(model.isDirty)
        XCTAssertNil(drafts[baseURL, family])
    }

    @MainActor
    func testAPolicyChangedElsewhereKeepsTheDraftAndAsksForAnotherReview() async throws {
        let (client, session) = client([
            (200, document("old", "r1")),
            (409, conflict),
            (200, document("theirs", "r2")),
            (200, document("mine", "r3")),
        ])
        let model = await openModel(client)
        model.edit("mine")

        let first = await model.save(client)

        XCTAssertEqual(first, .conflict)
        XCTAssertEqual(model.editedText, "mine")
        XCTAssertEqual(model.document?.policy, "theirs")
        XCTAssertTrue(model.draftIsStale)
        XCTAssertEqual(session.requests.count, 3, "nothing is sent again on its own")

        let second = await model.save(client)

        XCTAssertEqual(second, .saved)
        XCTAssertEqual(try body(session.requests[3]) as NSDictionary, ["policy": "mine", "expectedRevision": "r2"])
    }

    @MainActor
    func testASaveWhoseAnswerWasLostIsRecognisedOnTheNextTry() async {
        let (client, _) = client([
            (200, document("old", "r1")), (409, conflict), (200, document("mine", "r2")),
        ])
        let model = await openModel(client)
        model.edit("mine")
        let outcome = await model.save(client)
        XCTAssertEqual(outcome, .saved)
        XCTAssertFalse(model.isDirty)
        XCTAssertEqual(model.notice?.failed, false)
    }

    @MainActor
    func testAFailedReloadAfterAConflictStillKeepsTheDraft() async {
        let (client, _) = client([(200, document("old", "r1")), (409, conflict), (500, "{}")])
        let model = await openModel(client)
        model.edit("mine")
        let outcome = await model.save(client)
        XCTAssertEqual(outcome, .failed)
        XCTAssertEqual(model.editedText, "mine")
        XCTAssertEqual(model.notice?.failed, true)
    }

    @MainActor
    func testARefusedSaveIsNeverShownAsSaved() async {
        let (client, _) = client([(200, document("old", "r1")), (403, "{}")])
        let model = await openModel(client)
        model.edit("mine")
        let outcome = await model.save(client)
        XCTAssertEqual(outcome, .failed)
        XCTAssertEqual(model.document?.policy, "old")
        XCTAssertEqual(model.notice?.failed, true)
        XCTAssertTrue(model.isDirty)
    }

    @MainActor
    func testADraftReturnsWhenThePolicyIsOpenedAgain() async {
        let drafts = PrivacyPolicyDraftStore()
        let (client, _) = client([(200, document("old", "r1")), (200, document("theirs", "r2"))])
        await openModel(client, drafts: drafts).edit("mine")

        let reopened = await openModel(client, drafts: drafts)

        XCTAssertEqual(reopened.editedText, "mine")
        XCTAssertTrue(reopened.draftIsStale)
        reopened.discardDraft()
        XCTAssertEqual(reopened.editedText, "theirs")
        XCTAssertNil(drafts[baseURL, family])
    }

    @MainActor
    func testOnlyTextTheGatewayAcceptsCanBeSaved() async {
        let (client, _) = client([(200, document("old", "r1"))])
        let model = await openModel(client)
        model.edit("  \n")
        XCTAssertFalse(model.canSave)
        model.edit(String(repeating: "a", count: PrivacyPolicyLimits.text + 1))
        XCTAssertFalse(model.canSave)
        model.edit("old")
        XCTAssertFalse(model.isDirty, "typing back the saved text leaves nothing to save")
        XCTAssertTrue(PrivacyPolicyLimits.acceptsName(" Desk "))
        XCTAssertFalse(PrivacyPolicyLimits.acceptsName(String(repeating: "n", count: 121)))
    }

    // MARK: - Versions, names and deletion

    @MainActor
    func testRestoringAConflictedVersionChangesNothingAndSaysSo() async {
        let (client, _) = client([(200, document("old", "r1")), (409, conflict), (200, document("theirs", "r2"))])
        let model = await openModel(client)
        let outcome = await model.restore(1, client: client)
        XCTAssertEqual(outcome, .conflict)
        XCTAssertEqual(model.document?.policy, "theirs")
        XCTAssertEqual(model.notice?.failed, true)
    }

    @MainActor
    func testOlderVersionsAreAddedBelowTheOnesShown() async {
        func page(_ version: Int, next: String) -> String {
            #"{"versions":[{"familyVersion":\#(version),"revision":"r","createdAt":1,"action":"edit"}],"pageInfo":{\#(next)}}"#
        }
        let (client, _) = client([(200, page(2, next: #""nextBeforeVersion":2"#)), (200, page(1, next: ""))])
        let model = PrivacyPolicyModel(familyId: family, name: nil, drafts: .init())
        await model.loadVersions(client)
        await model.loadVersions(client, older: true)
        XCTAssertEqual(model.versions?.map(\.familyVersion), [2, 1])
        XCTAssertNil(model.olderVersionsBefore)
    }

    @MainActor
    func testATakenNameIsRefusedInTheAppsOwnWords() async {
        let (client, _) = client([
            (200, document("old", "r1")),
            (409, #"{"error":"taken","code":"POLICY_NAME_TAKEN"}"#),
        ])
        let model = await openModel(client)
        await model.rename("Household", client: client)
        XCTAssertEqual(model.name, "Work safe")
        XCTAssertEqual(model.notice?.text, "A privacy policy with this name already exists.")
    }

    @MainActor
    func testAPolicySomeoneElseDeletedCountsAsDeleted() async {
        let (client, _) = client([(200, document("old", "r1")), (404, "{}")])
        let model = await openModel(client)
        let gone = await model.delete(client)
        XCTAssertTrue(gone)
    }

    // MARK: - Who a policy governs

    private func overview(defaultFamily: String? = nil, release: AccessAnswerRelease) -> AccessOverview {
        let all = AccessSourceBoundary(mode: .all, sourceIds: [])
        func grant(_ id: String, level: String?, expiresAt: Int64? = nil) -> AccessPrincipalSummary {
            AccessPrincipalSummary(
                id: "p-\(id)",
                name: id,
                kind: "interactive",
                grants: [AccessGrantSummary(
                    id: id,
                    name: id,
                    revision: 1,
                    rules: [.answer(sources: all, release: release)],
                    credentials: [],
                    expiresAt: expiresAt,
                    revokedAt: nil,
                    levelId: level
                )],
                revokedAt: nil
            )
        }
        return AccessOverview(
            principals: [grant("Studio", level: "work"), grant("Lapsed", level: "work", expiresAt: 1), grant("Older", level: nil)],
            sources: [],
            policyFamilies: [],
            defaultPolicyFamilyId: defaultFamily,
            levels: [AccessLevelSummary(
                id: "work",
                name: "Work",
                revision: 1,
                rules: [.answer(sources: all, release: release)],
                connectionCount: 1,
                devices: [.init(id: "d", name: "Desk assistant", kind: "integration")],
                createdAt: 1,
                updatedAt: 1
            )]
        )
    }

    func testAffectedAccessListsLiveUsersAndConnectionsWithoutALevel() {
        let used = PrivacyPolicyAffectedAccess(overview: overview(release: .reviewed(policyFamilyId: family)), familyId: family)
        XCTAssertEqual(used.levels, [.init(id: "work", name: "Work", users: ["Studio", "Desk assistant"])])
        XCTAssertEqual(used.connections, [.init(id: "Older", name: "Older")])
        XCTAssertTrue(PrivacyPolicyAffectedAccess(overview: overview(release: .unreviewed), familyId: family).isEmpty)
    }

    func testDeletionIsOfferedOnlyWhenNothingUsesThePolicy() throws {
        func summary(_ field: String) throws -> PrivacyPolicyFamilySummary {
            try JSONDecoder().decode(PrivacyPolicyFamilySummary.self, from: Data("""
            {"id":"\(family)","name":"Work safe","currentRevision":"r","currentVersion":1,"updatedAt":1,"archivedAt":null,
            "affectedGrantIds":[]\(field)}
            """.utf8))
        }
        let unused = overview(release: .unreviewed)
        let free = try summary(#","deletionBlockedReason":null"#)
        let silent = try summary("")
        XCTAssertNil(privacyPolicyDeletionBlocker(familyId: family, summary: free, overview: unused))
        XCTAssertEqual(
            try privacyPolicyDeletionBlocker(familyId: family, summary: summary(#","deletionBlockedReason":"In use.""#), overview: unused),
            "In use."
        )
        XCTAssertNotNil(privacyPolicyDeletionBlocker(familyId: family, summary: silent, overview: unused), "an older gateway does not say")
        XCTAssertNotNil(privacyPolicyDeletionBlocker(familyId: family, summary: nil, overview: nil))
        XCTAssertNotNil(privacyPolicyDeletionBlocker(
            familyId: family,
            summary: free,
            overview: overview(defaultFamily: family, release: .unreviewed)
        ))
        XCTAssertEqual(
            privacyPolicyDeletionBlocker(
                familyId: family,
                summary: free,
                overview: overview(release: .reviewed(policyFamilyId: family))
            ),
            privacyPolicyInUseMessage
        )
    }
}
