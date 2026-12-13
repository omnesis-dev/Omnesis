// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Watches are an option on Answer: off, `ask` or `policy`. Checking the box
/// writes `policy` and the choice beneath it switches to `ask`; the app keeps
/// any value it was given through an edit that does not touch it, offers the
/// box only where Omnesis Lab's Watches is on or the rules already keep
/// watches, and refuses watches while Answer is narrower than every source or
/// carries a filter.
final class AccessAnswerWatchesTests: XCTestCase {
    private let fixtures = AccessConnectionFixtures()

    private static let everySource = AccessSourceBoundary(mode: .all, sourceIds: [])

    private func watchesRules(_ watches: AccessWatchApproval) -> [AccessGrantRule] {
        [.answer(sources: Self.everySource, release: .reviewed(policyFamilyId: "policy-work-safe"), watches: watches)]
    }

    /// A new level opened from `prefill`, as an approval draws it.
    private func decisions(prefill: [AccessGrantRule]?, offerWatches: Bool = false) -> AccessDraftDecisions {
        let overview = fixtures.overview()
        let draft = AccessLevelDraft.approving(request: fixtures.request(), overview: overview, prefill: prefill)
        return AccessDraftDecisions(draft: draft, overview: overview, original: draft, offerWatches: offerWatches)
    }

    private func sentAnswer(_ decisions: AccessDraftDecisions) throws -> [String: Any] {
        let rules = try XCTUnwrap(decisions.sendableRules)
        let data = try JSONEncoder().encode(rules)
        let objects = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
        return try XCTUnwrap(objects.first { $0["capability"] as? String == "answer" })
    }

    /// A connection the gateway matched whose Answer keeps watches approved
    /// by the privacy policy.
    private func watchesProposal(_ recommended: AccessConnectionProposal.Recommendation) -> (
        AccessConnectionProposal,
        AccessOverview
    ) {
        let rules = watchesRules(.policy)
        let level = AccessConnectionFixtures.level("level-watchers", name: "Watchers", rules: rules)
        let grant = AccessConnectionFixtures.grant(
            "grant-watcher",
            rules: rules,
            levelId: level.id,
            lastUsed: [1_789_000_000_000]
        )
        let overview = fixtures.overview(
            levels: [level],
            principals: [AccessConnectionFixtures.principal("principal-watcher", name: "Northstar watcher", grants: [grant])]
        )
        let proposal = AccessConnectionProposal(
            defaultName: "Northstar Assistant 2",
            defaultLevelName: "Northstar Assistant",
            match: AccessConnectionProposal.Match(
                connectionId: "principal-watcher",
                connectionName: "Northstar watcher",
                matchedBy: "client",
                levelId: level.id,
                grant: grant
            ),
            recommended: recommended
        )
        return (proposal, overview)
    }

    func testAPolicyValueSurvivesAnEditThatDoesNotTouchWatches() throws {
        var level = decisions(prefill: watchesRules(.policy))
        XCTAssertEqual(level.watches, .policy)
        level.setHeld("notes", true)
        level.setRelease(.unreviewed)

        XCTAssertEqual(level.watches, .policy)
        XCTAssertEqual(try sentAnswer(level)["watches"] as? String, "policy")
    }

    func testTheBoxWritesPolicyAndOffRemovesTheField() throws {
        var level = decisions(prefill: watchesRules(.off), offerWatches: true)
        level.setWatches(.policy)
        XCTAssertEqual(try sentAnswer(level)["watches"] as? String, "policy")

        level.setWatches(.off)
        XCTAssertNil(try sentAnswer(level)["watches"])
    }

    func testTheChoiceOffersPolicyThenAskAndSendsWhatIsChosen() throws {
        XCTAssertEqual(accessWatchApprovalOptions.map(\.value), [.policy, .ask])
        XCTAssertEqual(
            accessWatchApprovalOptions.map(\.title),
            ["Follow the privacy policy", "Ask me for every watch"]
        )
        XCTAssertEqual(
            accessWatchApprovalOptions.map(\.detail),
            [
                "Each watch is reviewed like an answer: the policy allows it, refuses it, or asks you.",
                "Nothing an agent creates starts watching until you approve it.",
            ]
        )

        var level = decisions(prefill: watchesRules(.off), offerWatches: true)
        level.setWatches(.ask)
        XCTAssertEqual(try sentAnswer(level)["watches"] as? String, "ask")
        level.setWatches(.policy)
        XCTAssertEqual(try sentAnswer(level)["watches"] as? String, "policy")
    }

    func testTheReviewLineSaysWhoApprovesEachWatch() {
        XCTAssertNil(accessWatchesReviewSummary(.off))
        XCTAssertEqual(accessWatchesReviewSummary(.policy), "Keeps watches your privacy policy allows.")
        XCTAssertEqual(accessWatchesReviewSummary(.ask), "Keeps watches you approve.")

        var level = decisions(prefill: watchesRules(.ask))
        XCTAssertTrue(level.releaseSummary.hasSuffix("\nKeeps watches you approve."))
        level.setWatches(.off)
        XCTAssertFalse(level.releaseSummary.contains("watches"))
    }

    func testTheBoxIsOfferedOnlyWithLabWatchesOrWhenAlreadyOn() {
        XCTAssertFalse(decisions(prefill: nil).showsWatches)

        var lab = decisions(prefill: nil, offerWatches: true)
        XCTAssertTrue(lab.showsWatches)
        lab.setHeld("notes", true)
        lab.setHeld("answer", false)
        XCTAssertFalse(lab.showsWatches, "Watches sit inside Answer")

        XCTAssertTrue(decisions(prefill: watchesRules(.ask)).showsWatches, "Watches already on can be turned off")
    }

    func testNarrowingAnswerRefusesWatches() {
        var level = decisions(prefill: watchesRules(.ask))
        XCTAssertTrue(level.answerReadsEverySource)
        XCTAssertNil(level.problem(.release))

        level.draft.setBoundary(
            .init(mode: .allowlist, sourceIds: ["github:maya-reeves"]),
            capability: "answer",
            authoringEnabled: true
        )
        XCTAssertFalse(level.answerReadsEverySource)
        XCTAssertEqual(level.problem(.release), accessWatchesNeedAnswerMessage)
        XCTAssertNil(level.sendableRules)

        level.setWatches(.off)
        XCTAssertNil(level.problem(.release))
        XCTAssertNotNil(level.sendableRules)
    }

    /// A filter narrows what Answer reads as surely as a shorter source list,
    /// so the gateway refuses watches on a filtered Answer and the app says so
    /// before sending.
    func testAFilterOnAnswerRefusesWatches() {
        var level = decisions(prefill: watchesRules(.policy))
        let filter = ScopePolicy(
            sourceId: "github:maya-reeves",
            audience: .init(accessLevel: level.levelId, capability: "answer"),
            rules: [.init(match: [.tree(field: "extra.folderIds", id: "projects")], action: "hide")],
            otherwise: "share"
        )
        level.setPolicy(filter, sourceId: "github:maya-reeves", capability: "answer")
        XCTAssertFalse(level.answerReadsEverySource)
        XCTAssertEqual(level.problem(.release), accessWatchesNeedAnswerMessage)

        level.setPolicy(nil, sourceId: "github:maya-reeves", capability: "answer")
        XCTAssertNil(level.problem(.release))
    }

    func testANewLevelDrawnFromAWatchesConnectionKeepsItsValue() {
        let (proposal, overview) = watchesProposal(.newLevel)
        let opening = AccessAuthorizationOpening(
            request: fixtures.request(),
            overview: overview,
            connection: proposal,
            reconnect: nil,
            nowMillis: fixtures.now
        )
        XCTAssertTrue(opening.level.showsWatches)
        XCTAssertEqual(opening.level.sendableRules, watchesRules(.policy))
    }

    func testAnExistingLevelsReviewSaysItKeepsWatches() throws {
        let (_, overview) = watchesProposal(.existingLevel)
        let level = try XCTUnwrap(overview.levels.first)
        let release = accessLevelSummaryLines(level, overview: overview).first { $0.title == AccessDecisionTitle.release }
        XCTAssertEqual(release?.value.hasSuffix("Keeps watches your privacy policy allows."), true)
    }

    func testRulesWithoutWatchesNeverGainThem() {
        let level = decisions(prefill: AccessConnectionFixtures.answerRules + [.notes], offerWatches: true)
        XCTAssertEqual(level.watches, .off)
        XCTAssertEqual(
            level.sendableRules?.sorted { $0.capability < $1.capability },
            AccessConnectionFixtures.answerRules + [.notes]
        )
    }
}
