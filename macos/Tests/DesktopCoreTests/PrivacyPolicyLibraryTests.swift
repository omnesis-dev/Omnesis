// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

final class PrivacyPolicyLibraryTests: XCTestCase {
    private let revision = String(repeating: "a", count: 64)
    private let household = "11111111-1111-4111-8111-111111111111"
    private let research = "22222222-2222-4222-8222-222222222222"
    private let builtIn = DesktopPolicyLimits.builtInDefaultFamilyId

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    // MARK: Wire

    func testCatalogueDecodesAndTracksWhetherDeletionWasReported() throws {
        let catalogue = try decode(DesktopPolicyCatalogue.self, """
        {"policies":[
          {"id":"\(household)","name":"Household","currentRevision":"\(revision)","currentVersion":3,"updatedAt":1700000000000,
           "archivedAt":null,"affectedGrantIds":["g1"],"deletionBlockedReason":"In use by Research desk."},
          {"id":"\(research)","name":"research","currentRevision":"\(revision)","currentVersion":1,"updatedAt":1700000000000,
           "archivedAt":null,"affectedGrantIds":[],"deletionBlockedReason":null},
          {"id":"33333333-3333-4333-8333-333333333333","name":"Retired","currentRevision":"\(revision)","currentVersion":2,
           "updatedAt":1,"archivedAt":5,"affectedGrantIds":[]},
          {"id":"\(builtIn)","name":"Default","currentRevision":"\(revision)","currentVersion":7,"updatedAt":1,"affectedGrantIds":[]}
        ]}
        """)
        XCTAssertEqual(catalogue.policies[0].deletionBlockedReason, "In use by Research desk.")
        XCTAssertTrue(catalogue.policies[1].deletionReported)
        XCTAssertNil(catalogue.policies[1].deletionBlockedReason)
        XCTAssertFalse(catalogue.policies[3].deletionReported, "an absent field is not a promise that nothing uses the policy")
        let listed = DesktopPolicyFamily.listing(catalogue.policies, defaultId: builtIn)
        XCTAssertEqual(listed.map(\.name), ["Default", "Household", "research"], "the default leads, retired ones are dropped, names ignore case")
    }

    func testDocumentReadsEveryWrapping() throws {
        let bare = """
        {"policy":"# Rules","revision":"\(revision)","generation":9,"familyId":"\(household)","familyName":"Household","familyVersion":4,"updatedAt":2}
        """
        let shapes = [bare, #"{"policy":\#(bare)}"#, #"{"family":{"current":\#(bare)}}"#, #"{"current":\#(bare)}"#]
        for shape in shapes {
            let document = try decode(DesktopPolicyDocument.self, shape)
            XCTAssertEqual(document.policy, "# Rules")
            XCTAssertEqual(document.familyId, household)
            XCTAssertEqual(document.version, 4, "the family version is the one a save is based on")
        }
        let legacy = try decode(DesktopPolicyDocument.self, #"{"policy":"x","revision":"\#(revision)","generation":2,"updatedAt":null}"#)
        XCTAssertEqual(legacy.version, 2)
        XCTAssertThrowsError(try decode(DesktopPolicyDocument.self, #"{"family":{}}"#))
    }

    func testHistoryPagesAndVersionLabels() throws {
        let page = try decode(DesktopPolicyHistoryPage.self, """
        {"versions":[
          {"generation":12,"familyVersion":3,"revision":"\(revision)","action":"restore","revertedFromGeneration":null,"restoredFromVersion":1,"createdAt":30},
          {"generation":10,"familyVersion":2,"revision":"\(revision)","action":"edit","revertedFromGeneration":null,"createdAt":20}
        ],"pageInfo":{"hasMore":true,"limit":2,"nextBeforeVersion":2}}
        """)
        XCTAssertEqual(page.versions.map(\.number), [3, 2])
        XCTAssertEqual(page.versions[0].restoredFrom, 1)
        XCTAssertEqual(page.versions[0].changeLabel, "Restored an earlier version")
        XCTAssertEqual(page.nextBefore, 2)
        let last = try decode(DesktopPolicyHistoryPage.self, #"{"versions":[],"pageInfo":{"hasMore":false,"limit":25}}"#)
        XCTAssertNil(last.nextBefore)
        let one = try decode(DesktopPolicyVersionEnvelope.self, """
        {"version":{"generation":5,"revision":"\(revision)","action":"template","revertedFromGeneration":null,"createdAt":1,"policy":"# Guarded","digest":"d"}}
        """)
        XCTAssertEqual(one.version.policy, "# Guarded")
        XCTAssertEqual(one.version.number, 5)
        XCTAssertEqual(one.version.changeLabel, "Created from a template")
        XCTAssertEqual(DesktopPolicyVersion(generation: 1, revision: revision, action: "something-new").changeLabel, "Policy changed")
    }

    func testTemplatesDecode() throws {
        let templates = try decode(DesktopPolicyTemplates.self, """
        {"templates":[{"id":"guarded","name":"Guarded","description":"Asks often.","isDefault":false,"policy":"# G"},
                      {"id":"balanced","name":"Balanced","description":"Asks sometimes.","isDefault":true,"policy":"# B"}]}
        """)
        XCTAssertEqual(templates.templates.first(where: \.isDefault)?.id, "balanced")
    }

    func testNameAndTextLimits() {
        XCTAssertEqual(DesktopPolicyLimits.validName("  Household  "), "Household")
        XCTAssertNil(DesktopPolicyLimits.validName("   "))
        XCTAssertNil(DesktopPolicyLimits.validName(String(repeating: "x", count: 121)))
        XCTAssertNotNil(DesktopPolicyLimits.validName(String(repeating: "x", count: 120)))
        XCTAssertFalse(DesktopPolicyLimits.validText(" \n "))
        XCTAssertFalse(DesktopPolicyLimits.validText(String(repeating: "x", count: 64001)))
        XCTAssertTrue(DesktopPolicyLimits.validText(String(repeating: "x", count: 64000)))
    }

    func testDraftRestoreFlagsADraftWrittenAgainstAnOlderVersion() {
        let current = DesktopPolicyDocument(policy: "current", revision: revision)
        XCTAssertEqual(DesktopPolicyDraft.restore(nil, current: current).text, "current")
        let fresh = DesktopPolicyDraft.restore(DesktopPolicyDraft(text: "mine", baseRevision: revision), current: current)
        XCTAssertEqual(fresh.text, "mine")
        XCTAssertFalse(fresh.stale)
        let stale = DesktopPolicyDraft.restore(DesktopPolicyDraft(text: "mine", baseRevision: String(repeating: "b", count: 64)), current: current)
        XCTAssertEqual(stale.text, "mine")
        XCTAssertTrue(stale.stale)
    }

    // MARK: Usage

    private func access(defaultId: String? = nil) throws -> DesktopPolicyAccess {
        let defaultField = defaultId.map { #","defaultPolicyFamilyId":"\#($0)""# } ?? ""
        return try decode(DesktopPolicyAccess.self, """
        {"policyFamilies":[{"id":"\(household)","name":"Household","revision":"\(revision)"}]\(defaultField),
         "sources":[],
         "levels":[
           {"id":"lvl-family","name":"Family","revision":1,"connectionCount":1,"createdAt":1,"updatedAt":1,
            "rules":[{"capability":"answer","sources":{"mode":"all","sourceIds":[]},"release":{"mode":"reviewed","policyFamilyId":"\(household)"}}],
            "devices":[{"id":"dev-1","name":"Kitchen speaker","kind":"integration"}]},
           {"id":"lvl-open","name":"Open","revision":1,"connectionCount":0,"createdAt":1,"updatedAt":1,
            "rules":[{"capability":"answer","sources":{"mode":"all","sourceIds":[]},"release":{"mode":"unreviewed"}}]},
           {"id":"lvl-default","name":"Everyday","revision":1,"connectionCount":0,"createdAt":1,"updatedAt":1,
            "rules":[{"capability":"answer","sources":{"mode":"all","sourceIds":[]},"release":{"mode":"reviewed"}}]}
         ],
         "principals":[
           {"id":"p-maya","name":"Maya's assistant","kind":"oauth","revokedAt":null,"grants":[
             {"id":"g1","levelId":"lvl-family","rules":[],"credentials":[],"expiresAt":null,"revokedAt":null}]},
           {"id":"p-loose","name":"Research desk","kind":"oauth","revokedAt":null,"grants":[
             {"id":"g2","levelId":null,"capabilities":[{"capability":"answer","sources":{"mode":"all","sourceIds":[]},
              "release":{"mode":"reviewed","policyFamilyId":"\(household)"}}],"credentials":[],"expiresAt":null,"revokedAt":null}]},
           {"id":"p-expired","name":"Old helper","kind":"oauth","revokedAt":null,"grants":[
             {"id":"g3","levelId":null,"rules":[{"capability":"answer","sources":{"mode":"all","sourceIds":[]},
              "release":{"mode":"reviewed","policyFamilyId":"\(household)"}}],"credentials":[],"expiresAt":10,"revokedAt":null}]},
           {"id":"p-gone","name":"Removed helper","kind":"oauth","revokedAt":5,"grants":[
             {"id":"g4","levelId":"lvl-family","rules":[],"credentials":[],"expiresAt":null,"revokedAt":null}]}
         ]}
        """)
    }

    func testAffectedAccessCountsLevelsTheirUsersAndLooseConnections() throws {
        let affected = try access(defaultId: builtIn).affected(by: household, now: 100)
        XCTAssertEqual(affected.levels.map(\.name), ["Family"])
        XCTAssertEqual(affected.levels[0].connections.map(\.name), ["Maya's assistant"], "revoked principals don't count")
        XCTAssertEqual(affected.levels[0].devices.map(\.name), ["Kitchen speaker"])
        XCTAssertEqual(affected.connections.map(\.name), ["Research desk"], "expired grants don't count")
        XCTAssertEqual(affected.connectionCount, 2)
        XCTAssertEqual(affected.deviceCount, 1)
        XCTAssertEqual(affected.users.map(\.name), ["Kitchen speaker", "Maya's assistant", "Research desk"])
    }

    func testAReviewedRuleNamingNoPolicyUsesTheDefault() throws {
        let configured = try access(defaultId: research)
        XCTAssertEqual(configured.affected(by: research, now: 100).levels.map(\.name), ["Everyday"])
        let unconfigured = try access()
        XCTAssertEqual(unconfigured.affected(by: builtIn, now: 100).levels.map(\.name), ["Everyday"])
        XCTAssertNil(unconfigured.reviewingPolicy([DesktopPolicyAccess.Rule(capability: "notes", release: nil)]))
    }

    func testDeletionIsRefusedForTheDefaultAPolicyInUseOrAnUnconfirmedOne() throws {
        let overview = try access(defaultId: builtIn)
        func family(_ id: String, reason: String? = nil, reported: Bool = true) -> DesktopPolicyFamily {
            DesktopPolicyFamily(id: id, name: "x", currentRevision: revision, currentVersion: 1, updatedAt: 1,
                                deletionBlockedReason: reason, deletionReported: reported)
        }
        XCTAssertEqual(overview.deletionBlocked(family(research, reason: "Library says no."), now: 100), "Library says no.")
        XCTAssertNotNil(overview.deletionBlocked(family(builtIn), now: 100))
        XCTAssertNotNil(overview.deletionBlocked(family(household), now: 100))
        XCTAssertNil(overview.deletionBlocked(family(research), now: 100))
        XCTAssertNotNil(overview.deletionBlocked(family(research, reported: false), now: 100))
    }

    func testUsageLineNamesWhoAPolicyReviews() throws {
        let overview = try access(defaultId: builtIn)
        XCTAssertEqual(overview.usageLine(household, now: 100), "Used by Kitchen speaker and 2 others")
        XCTAssertEqual(overview.usageLine(builtIn, now: 100), "Access level Everyday · no assistant yet")
        XCTAssertEqual(overview.usageLine(research, now: 100), "Not used")
    }

    // MARK: Owner session

    func testOwnerSessionReadsTheCookiePairAndToken() {
        let session = DesktopPortalSession.from(
            setCookie: "omnesis_session_7600=abc123; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000", csrfToken: "tok"
        )
        XCTAssertEqual(session, DesktopPortalSession(cookie: "omnesis_session_7600=abc123", csrfToken: "tok"))
        XCTAssertNil(DesktopPortalSession.from(setCookie: "omnesis_session=; Max-Age=0", csrfToken: "tok"), "a cleared cookie is no session")
        XCTAssertNil(DesktopPortalSession.from(setCookie: nil, csrfToken: "tok"))
        XCTAssertNil(DesktopPortalSession.from(setCookie: "a=b", csrfToken: ""))
        XCTAssertNil(DesktopPortalSession.from(setCookie: "a=b\r\nX-Injected: 1", csrfToken: "t"), "header text never passes through")
    }
}
