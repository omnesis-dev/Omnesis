// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Watches use a separate decision on an Answer rule. The flow only offers
/// it on a supporting gateway or to review a saved permission.
final class AccessAnswerWatchesTests: XCTestCase {
    private let fixtures = AccessConnectionFixtures()

    private static let everySource = AccessSourceBoundary(mode: .all, sourceIds: [])

    private func watchesRules(_ watches: AccessWatchApproval) -> [AccessGrantRule] {
        [.answer(sources: Self.everySource, release: .reviewed(policyFamilyId: "policy-work-safe"), watches: watches)]
    }

    /// A new level opened from `prefill`, as an approval draws it.
    private func decisions(prefill: [AccessGrantRule]?, offerWatches: Bool = false) -> AccessDraftDecisions {
        let overview = fixtures.overview()
        let draft = AccessLevelDraft.approving(
            request: fixtures.request(),
            overview: overview,
            prefill: prefill,
            offerWatches: offerWatches
        )
        return AccessDraftDecisions(draft: draft, overview: overview, original: draft)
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

    func testEditorPreservesSavedGrantsWithoutAnOfferSignal() throws {
        for approval in [AccessWatchApproval.ask, .policy, .off] {
            let saved = AccessConnectionFixtures.level("level-watch", name: "Watch", rules: watchesRules(approval))
            let overview = fixtures.overview(levels: [saved])
            let draft = AccessLevelDraft(level: saved, overview: overview, offerWatches: false)
            var editor = AccessDraftDecisions(draft: draft, overview: overview, original: draft)
            editor.setRelease(.unreviewed)
            XCTAssertEqual(editor.decisionLines.contains { $0.step == .watches }, approval != .off)
            XCTAssertEqual(try sentAnswer(editor)["watches"] as? String, approval == .off ? nil : approval.rawValue)
        }
    }

    func testAPolicyValueSurvivesAnEditThatDoesNotTouchWatches() throws {
        var level = decisions(prefill: watchesRules(.policy))
        XCTAssertEqual(level.watches, .policy)
        level.setHeld("notes", true)
        level.setRelease(.unreviewed)

        XCTAssertEqual(level.watches, .policy)
        XCTAssertEqual(try sentAnswer(level)["watches"] as? String, "policy")
    }

    func testChoosingPolicyWritesItAndOffRemovesTheField() throws {
        var level = decisions(prefill: watchesRules(.off), offerWatches: true)
        level.setWatches(.policy)
        XCTAssertEqual(try sentAnswer(level)["watches"] as? String, "policy")

        level.setWatches(.off)
        XCTAssertNil(try sentAnswer(level)["watches"])
    }

    func testTheChoiceOffersAllThreeOptionsAndSendsWhatIsChosen() throws {
        XCTAssertEqual(accessWatchApprovalOptions.map(\.value), [.off, .policy, .ask])
        XCTAssertEqual(
            accessWatchApprovalOptions.map(\.title),
            ["No watches", "Follow the privacy policy", "Ask me for every watch"]
        )
        XCTAssertEqual(
            accessWatchApprovalOptions.map(\.detail),
            [
                "",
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
        XCTAssertEqual(accessWatchesReviewSummary(.off), "No watches")
        XCTAssertEqual(accessWatchesReviewSummary(.policy), "Keeps watches your privacy policy allows.")
        XCTAssertEqual(accessWatchesReviewSummary(.ask), "Keeps watches you approve.")

        var level = decisions(prefill: watchesRules(.ask))
        XCTAssertEqual(level.decisionLines.first { $0.step == .watches }?.value, "Keeps watches you approve.")
        level.setWatches(.off)
        XCTAssertEqual(level.decisionLines.first { $0.step == .watches }?.value, "No watches")
        XCTAssertFalse(level.releaseSummary.contains("watches"))
    }

    func testTheStepIsOfferedOnlyWithLabWatchesOrWhenAlreadyOn() {
        XCTAssertFalse(decisions(prefill: nil).draft.creationSteps.contains(.watches))

        var lab = decisions(prefill: nil, offerWatches: true)
        XCTAssertTrue(lab.draft.creationSteps.contains(.watches))
        lab.setHeld("notes", true)
        lab.setHeld("answer", false)
        XCTAssertFalse(lab.draft.creationSteps.contains(.watches), "Watches sit inside Answer")

        XCTAssertTrue(decisions(prefill: watchesRules(.ask)).draft.creationSteps.contains(.watches), "Watches already on can be turned off")
    }

    func testWatchGrantHasItsOwnStepAndChangeRow() {
        let level = decisions(prefill: watchesRules(.off), offerWatches: true)
        let flow = accessAuthorizationFlow(choice: nil, draft: level.draft)
        XCTAssertEqual(flow.suffix(3), [.release, .watches, .review])
        XCTAssertEqual(accessAuthorizationIndicatorSteps(flow), [.permissions, .data, .review])
        XCTAssertEqual(level.decisionLines.map(\.step).suffix(2), [.watches, .elicitation])
        XCTAssertEqual(level.decisionLines.first { $0.step == .watches }?.value, "No watches")
        var navigation = AccessFlowNavigation(step: .release, started: true)
        navigation.advance(draft: level.draft, isEditing: false)
        XCTAssertEqual(navigation.step, .watches)
        navigation.advance(draft: level.draft, isEditing: false)
        XCTAssertEqual(navigation.step, .review)
        navigation.back(draft: level.draft, isEditing: false)
        XCTAssertEqual(navigation.step, .watches)
    }

    func testRemovingASavedGrantChangesOnlyWatchesAndAllowsUndo() throws {
        let (_, overview) = watchesProposal(.existingLevel)
        let saved = try XCTUnwrap(overview.levels.first)
        let draft = AccessLevelDraft(level: saved, overview: overview)
        var level = AccessDraftDecisions(draft: draft, overview: overview, original: draft)
        level.setWatches(.off)
        let review = AccessLevelChangeReview(original: draft, draft: level.draft, overview: overview)
        XCTAssertEqual(review.changedTitles, [AccessDecisionTitle.watches])
        XCTAssertEqual(level.decisionLines.map(\.step).suffix(2), [.watches, .elicitation])
        XCTAssertEqual(level.decisionLines.first { $0.step == .watches }?.value, "No watches")
        XCTAssertNil(try sentAnswer(level)["watches"])
    }

    func testOffToAskUsesBeforeAndAfterWatchRows() {
        let saved = AccessConnectionFixtures.level("level-watch", name: "Watch", rules: watchesRules(.off))
        let overview = fixtures.overview(levels: [saved])
        let draft = AccessLevelDraft(level: saved, overview: overview, offerWatches: true)
        var editor = AccessDraftDecisions(draft: draft, overview: overview, original: draft)
        editor.setWatches(.ask)
        let review = AccessLevelChangeReview(original: draft, draft: editor.draft, overview: overview)
        XCTAssertEqual(review.changedTitles, [AccessDecisionTitle.watches])
        XCTAssertEqual(review.before.decisionLines.first { $0.step == .watches }?.value, "No watches")
        XCTAssertEqual(review.after.decisionLines.first { $0.step == .watches }?.value, "Keeps watches you approve.")
    }

    func testBlockedChoicePointsAtTheBoundaryThatNeedsReview() throws {
        var level = decisions(prefill: watchesRules(.off), offerWatches: true)
        let blockFuture = try XCTUnwrap(level.selection(allowingNewSources: false, capability: "answer"))
        level.setSourceSelection(blockFuture, capability: "answer")
        XCTAssertFalse(level.answerReadsEverySource)
        XCTAssertEqual(level.watchSourceStep, .future)
        let blockAll = try XCTUnwrap(level.selection(settingAllowed: false, for: level.overview.sources, capability: "answer"))
        level.setSourceSelection(blockAll, capability: "answer")
        XCTAssertEqual(level.watchSourceStep, .answerData)
        XCTAssertEqual(level.watches, .off)
    }

    func testNarrowingAnswerRefusesWatches() {
        var level = decisions(prefill: watchesRules(.ask))
        XCTAssertTrue(level.answerReadsEverySource)
        XCTAssertNil(level.problem(.watches))

        level.draft.setBoundary(
            .init(mode: .allowlist, sourceIds: ["github:maya-reeves"]),
            capability: "answer",
            authoringEnabled: true
        )
        XCTAssertFalse(level.answerReadsEverySource)
        XCTAssertEqual(level.problem(.watches), accessWatchesNeedAnswerMessage)
        XCTAssertNil(level.sendableRules)

        level.setWatches(.off)
        XCTAssertNil(level.problem(.watches))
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
        XCTAssertEqual(level.watchSourceStep, .answerData)
        XCTAssertFalse(level.answerReadsEverySource)
        XCTAssertEqual(level.problem(.watches), accessWatchesNeedAnswerMessage)

        level.setPolicy(nil, sourceId: "github:maya-reeves", capability: "answer")
        XCTAssertNil(level.problem(.watches))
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
        XCTAssertTrue(opening.level.draft.creationSteps.contains(.watches))
        XCTAssertEqual(opening.level.sendableRules, watchesRules(.policy))
    }

    func testAnExistingLevelsReviewSaysItKeepsWatches() throws {
        let (_, overview) = watchesProposal(.existingLevel)
        let level = try XCTUnwrap(overview.levels.first)
        let watches = accessLevelSummaryLines(level, overview: overview).first { $0.step == .watches }
        XCTAssertEqual(watches?.value, "Keeps watches your privacy policy allows.")
        XCTAssertEqual(watches?.fixed, true)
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
