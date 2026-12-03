// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Watches are an option on Answer: off, `ask` or `policy`. Checking the box
/// writes `policy` and the choice beneath it switches to `ask`; the app keeps
/// any value it was given through an edit that does not touch it, and offers
/// the box only where Omnesis Lab's Watches is on or the rules already keep
/// watches.
final class AccessAnswerWatchesTests: XCTestCase {
    private let fixtures = AccessConnectionFixtures()

    private static let everySource = AccessSourceBoundary(mode: .all, sourceIds: [])

    private func watchesRules(_ watches: AccessWatchApproval) -> [AccessGrantRule] {
        [.answer(sources: Self.everySource, release: .reviewed(policyFamilyId: "policy-work-safe"), watches: watches)]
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

    private func sentRules(_ selection: AccessAuthorizationSelection?) throws -> [[String: Any]] {
        let data = try JSONEncoder().encode(XCTUnwrap(selection))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        return try XCTUnwrap(object["rules"] as? [[String: Any]])
    }

    func testAPolicyValueSurvivesAnEditThatDoesNotTouchWatches() throws {
        let request = fixtures.request()
        let overview = fixtures.overview()
        var form = AccessAuthorizationFormState.opening(
            request: request,
            overview: overview,
            prefill: watchesRules(.policy)
        )
        XCTAssertEqual(form.watches, .policy)
        form.notesEnabled = true
        form.answerRelease = .unreviewed

        let rules = form.rules(request: request, overview: overview)
        XCTAssertEqual(rules, [.notes, .answer(sources: Self.everySource, release: .unreviewed, watches: .policy)])
        let sent = try sentRules(form.selection(request: request, overview: overview))
        XCTAssertEqual(sent.first { $0["capability"] as? String == "answer" }?["watches"] as? String, "policy")
    }

    func testTheToggleWritesPolicyAndOffRemovesTheField() throws {
        let request = fixtures.request()
        let overview = fixtures.overview()
        var form = AccessAuthorizationFormState.opening(
            request: request,
            overview: overview,
            prefill: watchesRules(.off),
            offerWatches: true
        )
        form.setKeepsWatches(true)
        XCTAssertEqual(form.watches, .policy)
        var sent = try sentRules(form.selection(request: request, overview: overview))
        XCTAssertEqual(sent.first?["watches"] as? String, "policy")

        form.setKeepsWatches(false)
        sent = try sentRules(form.selection(request: request, overview: overview))
        XCTAssertEqual(sent.first?["capability"] as? String, "answer")
        XCTAssertNil(sent.first?["watches"])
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

        let request = fixtures.request()
        let overview = fixtures.overview()
        var form = AccessAuthorizationFormState.opening(
            request: request,
            overview: overview,
            prefill: watchesRules(.off),
            offerWatches: true
        )
        form.setKeepsWatches(true)
        form.watches = .ask
        var sent = try sentRules(form.selection(request: request, overview: overview))
        XCTAssertEqual(sent.first { $0["capability"] as? String == "answer" }?["watches"] as? String, "ask")

        form.watches = .policy
        sent = try sentRules(form.selection(request: request, overview: overview))
        XCTAssertEqual(sent.first { $0["capability"] as? String == "answer" }?["watches"] as? String, "policy")
    }

    func testAPrefilledAskSurvivesUntouched() throws {
        let request = fixtures.request()
        let overview = fixtures.overview()
        var form = AccessAuthorizationFormState.opening(
            request: request,
            overview: overview,
            prefill: watchesRules(.ask),
            offerWatches: true
        )
        form.notesEnabled = true
        XCTAssertEqual(form.watches, .ask)
        let sent = try sentRules(form.selection(request: request, overview: overview))
        XCTAssertEqual(sent.first { $0["capability"] as? String == "answer" }?["watches"] as? String, "ask")
    }

    func testTheReviewLineSaysWhoApprovesEachWatch() {
        XCTAssertNil(accessWatchesReviewSummary(.off))
        XCTAssertEqual(accessWatchesReviewSummary(.policy), "Keeps watches your privacy policy allows.")
        XCTAssertEqual(accessWatchesReviewSummary(.ask), "Keeps watches you approve.")
    }

    func testTheBoxIsOfferedOnlyWithLabWatchesOrWhenAlreadyOn() {
        let request = fixtures.request()
        let overview = fixtures.overview()
        let plain = AccessAuthorizationFormState.opening(request: request, overview: overview, prefill: nil)
        XCTAssertFalse(plain.watchesOffered)
        XCTAssertFalse(plain.showsWatches(request: request))

        var lab = AccessAuthorizationFormState.opening(
            request: request,
            overview: overview,
            prefill: nil,
            offerWatches: true
        )
        XCTAssertTrue(lab.showsWatches(request: request))
        lab.answerEnabled = false
        XCTAssertFalse(lab.showsWatches(request: request), "Watches sit inside Answer")

        let kept = AccessAuthorizationFormState.opening(
            request: request,
            overview: overview,
            prefill: watchesRules(.ask)
        )
        XCTAssertTrue(kept.showsWatches(request: request), "Watches already on can be turned off")
    }

    func testNarrowingAnswerRefusesAndSwitchingItOffDropsWatches() {
        let request = fixtures.request()
        let overview = fixtures.overview()
        var form = AccessAuthorizationFormState.opening(
            request: request,
            overview: overview,
            prefill: watchesRules(.ask)
        )
        XCTAssertTrue(form.answerReadsEverySource(overview: overview))

        form.answerSources.setAllowed(false, sourceId: "github:maya-reeves")
        XCTAssertFalse(form.answerReadsEverySource(overview: overview))
        XCTAssertEqual(form.watchesError(request: request, overview: overview), accessWatchesNeedAnswerMessage)
        XCTAssertEqual(form.rules(request: request, overview: overview), [])
        XCTAssertNil(form.selection(request: request, overview: overview))

        form.watches = .off
        XCTAssertNil(form.watchesError(request: request, overview: overview))

        form.watches = .ask
        form.answerSources.setAllowed(true, sourceId: "github:maya-reeves")
        XCTAssertNil(form.watchesError(request: request, overview: overview))

        form.answerEnabled = false
        form.notesEnabled = true
        XCTAssertNil(form.watchesError(request: request, overview: overview))
        XCTAssertEqual(form.rules(request: request, overview: overview), [.notes])
    }

    func testANewLevelDrawnFromAWatchesConnectionKeepsItsValue() {
        let (proposal, overview) = watchesProposal(.newLevel)
        let request = fixtures.request()
        let opening = AccessAuthorizationOpening(
            request: request,
            overview: overview,
            connection: proposal,
            reconnect: nil,
            nowMillis: fixtures.now
        )
        XCTAssertTrue(opening.form.watchesOffered)
        guard let choice = opening.choice,
              case .newConnection(_, .new(_, let rules)) = choice.selection(
                  request: request,
                  overview: overview,
                  form: opening.form
              ) else {
            return XCTFail("Expected a new level selection")
        }
        XCTAssertEqual(rules, watchesRules(.policy))
    }

    func testTheReviewKeepsWatchesForEveryPath() {
        let request = fixtures.request()
        for recommended in [AccessConnectionProposal.Recommendation.newLevel, .existingLevel, .replace] {
            let (proposal, overview) = watchesProposal(recommended)
            let opening = AccessAuthorizationOpening(
                request: request,
                overview: overview,
                connection: proposal,
                reconnect: nil,
                nowMillis: fixtures.now
            )
            let review = opening.choice?.reviewForm(request: request, overview: overview, form: opening.form)
            XCTAssertEqual(review?.keepsWatches, true, "\(recommended)")
        }
    }

    func testRulesWithoutWatchesNeverGainThem() {
        let request = fixtures.request()
        let prefilled = AccessAuthorizationFormState.opening(
            request: request,
            overview: fixtures.overview(),
            prefill: AccessConnectionFixtures.answerRules + [.notes],
            offerWatches: true
        )
        XCTAssertFalse(prefilled.keepsWatches)
        XCTAssertEqual(
            prefilled.rules(request: request, overview: fixtures.overview()),
            [.notes] + AccessConnectionFixtures.answerRules
        )
    }
}
