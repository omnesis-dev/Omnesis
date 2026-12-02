// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Watches is a capability the app does not offer but must not drop: a
/// grant that holds it keeps it through approval, the review lists it, and a
/// grant without it never gains it.
final class AccessWatchesCarryTests: XCTestCase {
    private let fixtures = AccessConnectionFixtures()

    private var watchesRules: [AccessGrantRule] {
        AccessConnectionFixtures.answerRules + [.watches]
    }

    /// A connection the gateway matched that holds Watches beside Answer
    /// over every source.
    private func watchesProposal(_ recommended: AccessConnectionProposal.Recommendation) -> (
        AccessConnectionProposal,
        AccessOverview
    ) {
        let level = AccessConnectionFixtures.level("level-watchers", name: "Watchers", rules: watchesRules)
        let grant = AccessConnectionFixtures.grant(
            "grant-watcher",
            rules: watchesRules,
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

    func testAPrefillHoldingWatchesSendsItBackUnchanged() {
        let request = fixtures.request()
        let form = AccessAuthorizationFormState.opening(
            request: request,
            overview: fixtures.overview(),
            prefill: watchesRules
        )
        XCTAssertTrue(form.watchesEnabled)
        XCTAssertNil(form.watchesError(request: request, overview: fixtures.overview()))
        let rules = form.rules(request: request, overview: fixtures.overview())
        XCTAssertEqual(Set(rules.map(\.capabilityName)), ["answer", "watches"])
        XCTAssertTrue(rules.contains(.watches))
        guard case .connect(let sent, _) = form.selection(request: request, overview: fixtures.overview()) else {
            return XCTFail("Expected a connect selection")
        }
        XCTAssertTrue(sent.contains(.watches))
    }

    func testANewLevelDrawnFromAWatchesConnectionKeepsWatches() {
        let (proposal, overview) = watchesProposal(.newLevel)
        let request = fixtures.request()
        let opening = AccessAuthorizationOpening(
            request: request,
            overview: overview,
            connection: proposal,
            reconnect: nil,
            nowMillis: fixtures.now
        )
        guard let choice = opening.choice,
              case .newConnection(_, .new(_, let rules)) = choice.selection(
                  request: request,
                  overview: overview,
                  form: opening.form
              ) else {
            return XCTFail("Expected a new level selection")
        }
        XCTAssertTrue(rules.contains(.watches))
    }

    func testTheReviewShowsWatchesForEveryPath() {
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
            XCTAssertEqual(review?.watchesEnabled, true, "\(recommended)")
        }
        XCTAssertEqual(accessWatchesReviewSummary, "Keeps its own watches")
    }

    func testAGrantWithoutWatchesNeverGainsIt() {
        let request = fixtures.request()
        let fresh = fixtures.form()
        XCTAssertFalse(fresh.watchesEnabled)
        let prefilled = AccessAuthorizationFormState.opening(
            request: request,
            overview: fixtures.overview(),
            prefill: AccessConnectionFixtures.answerRules + [.notes]
        )
        XCTAssertFalse(prefilled.watchesEnabled)
        XCTAssertFalse(prefilled.rules(request: request, overview: fixtures.overview()).contains(.watches))
        let review = fixtures.opened(fixtures.proposal(.replace))
            .reviewForm(request: request, overview: fixtures.overview(), form: fresh)
        XCTAssertFalse(review.watchesEnabled)
    }

    /// The gateway grants Watches only beside Answer over every source, so a
    /// form that turns Answer off or narrows it describes nothing to send
    /// and says why, rather than quietly dropping Watches.
    func testNarrowingAnswerRefusesInsteadOfDroppingWatches() {
        let request = fixtures.request()
        let overview = fixtures.overview()
        var form = AccessAuthorizationFormState.opening(request: request, overview: overview, prefill: watchesRules)

        form.answerSources.setAllowed(false, sourceId: "github:maya-reeves")
        XCTAssertEqual(form.watchesError(request: request, overview: overview), accessWatchesNeedAnswerMessage)
        XCTAssertEqual(form.rules(request: request, overview: overview), [])
        XCTAssertNil(form.selection(request: request, overview: overview))

        form.answerSources.setAllowed(true, sourceId: "github:maya-reeves")
        XCTAssertNil(form.watchesError(request: request, overview: overview))

        form.answerEnabled = false
        XCTAssertEqual(form.watchesError(request: request, overview: overview), accessWatchesNeedAnswerMessage)
        XCTAssertEqual(form.rules(request: request, overview: overview), [])
    }
}

extension AccessGrantRule {
    fileprivate var capabilityName: String {
        switch self {
        case .notes: "notes"
        case .watches: "watches"
        case .direct: "direct"
        case .answer: "answer"
        }
    }
}
