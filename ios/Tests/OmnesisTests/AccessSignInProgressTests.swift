// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Following an approved agent until it is connected, and noticing a level or
/// an instruction change that moved while its page was open.
final class AccessSignInProgressTests: XCTestCase {
    private func signIn(_ id: String, status: String = "active", usedAt: Int64? = nil, revokedAt: Int64? = nil) -> AccessCredentialSummary {
        AccessCredentialSummary(id: id, label: "Assistant", status: status, revokedAt: revokedAt, lastUsedAt: usedAt)
    }

    private func overview(
        _ connections: [String: [AccessCredentialSummary]],
        levels: [AccessLevelSummary] = []
    )
        -> AccessOverview {
        AccessOverview(
            principals: connections.map { id, credentials in
                AccessPrincipalSummary(
                    id: id,
                    name: id,
                    kind: "external-agent",
                    grants: [.init(
                        id: "grant-\(id)",
                        name: id,
                        revision: 1,
                        rules: [.notes],
                        credentials: credentials,
                        expiresAt: nil,
                        revokedAt: nil
                    )],
                    revokedAt: nil
                )
            },
            sources: [],
            policyFamilies: [.init(id: "family-home", name: "Home", revision: "r1")],
            levels: levels
        )
    }

    func testAnApprovedAgentWaitsUntilItsOwnSignInFinishes() {
        let old = signIn("old", usedAt: 10)
        let agent = AccessApprovedAgent(before: overview(["first": [old]]))
        XCTAssertEqual(agent.progress(in: overview(["first": [signIn("old", usedAt: 99)]])), .waiting)
        XCTAssertEqual(agent.progress(in: overview(["first": [old], "new": [signIn("a", status: "pending")]])), .waiting)
        XCTAssertEqual(agent.progress(in: overview(["first": [old], "new": [signIn("a", revokedAt: 5)]])), .waiting)
        XCTAssertEqual(agent.progress(in: overview(["first": [old], "new": [signIn("a")]])), .signedIn)
        XCTAssertEqual(agent.progress(in: overview(["first": [old], "new": [signIn("a", usedAt: 42)]])), .reached(42))
    }

    func testAReplacedConnectionCountsOnlyItsOwnNewSignIn() {
        let old = signIn("old", usedAt: 10)
        let agent = AccessApprovedAgent(before: overview(["first": [old]]), connectionId: "first")
        XCTAssertEqual(agent.progress(in: overview(["first": [old], "other": [signIn("b", usedAt: 50)]])), .waiting)
        XCTAssertEqual(agent.progress(in: overview(["first": [old, signIn("a")]])), .signedIn)
    }

    func testReadsThatKeepFailingSaySoOnlyWhileNothingIsKnown() {
        var follower = AccessSignInFollower(AccessApprovedAgent(before: overview([:])))
        follower.receive(nil)
        XCTAssertEqual(follower.progress, .waiting)
        follower.receive(nil)
        XCTAssertEqual(follower.progress, .unconfirmed)
        follower.receive(overview(["new": [signIn("a")]]))
        XCTAssertEqual(follower.progress, .signedIn)
        XCTAssertFalse(follower.settled)
        follower.receive(nil)
        follower.receive(nil)
        XCTAssertEqual(follower.progress, .signedIn)
        follower.receive(overview(["new": [signIn("a", usedAt: 42)]]))
        XCTAssertTrue(follower.settled)
    }

    func testALevelIsComparedWithTheRevisionThatWasOpened() {
        XCTAssertEqual(AccessLevelStanding(id: "level", revision: 3, in: overview([:])), .missing)
        let now = overview([:], levels: [.init(
            id: "level", name: "Home", revision: 3, rules: [.notes], connectionCount: 0, createdAt: 1, updatedAt: 1
        )])
        XCTAssertEqual(AccessLevelStanding(id: "level", revision: 3, in: now), .current)
        XCTAssertEqual(AccessLevelStanding(id: "level", revision: 2, in: now), .changed)
    }

    func testOnlyAReviewedConnectionNamesItsPolicy() {
        let everything = AccessSourceBoundary(mode: .all, sourceIds: [])
        let reviewed = accessReviewingPolicy(
            rules: [.notes, .answer(sources: everything, release: .reviewed(policyFamilyId: "family-home"))], in: overview([:])
        )
        XCTAssertEqual(reviewed?.id, "family-home")
        XCTAssertEqual(reviewed?.name, "Home")
        XCTAssertNil(accessReviewingPolicy(rules: [.answer(sources: everything, release: .unreviewed)], in: overview([:])))
        XCTAssertNil(accessReviewingPolicy(rules: [.direct(sources: everything)], in: overview([:])))
    }

    func testAnInstructionChangeThatMovedSaysWhatHappened() {
        XCTAssertNil(watchInstructionsMoved(from: "change-1", to: "change-1"))
        XCTAssertNil(watchInstructionsMoved(from: nil, to: "change-1"))
        XCTAssertEqual(watchInstructionsMoved(from: "change-1", to: "change-2"), watchInstructionsSuperseded)
        XCTAssertEqual(watchInstructionsMoved(from: "change-1", to: nil), watchInstructionsAlreadyDecided)
    }
}
