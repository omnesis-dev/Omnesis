// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Where in the agent's own app an Answer rule's connections may ask for an approval, and what they show there. The
/// level's page and its review offer the decision; the creation walk leaves it at its default.
final class AccessAgentAppApprovalsTests: XCTestCase {
    private let fixtures = AccessConnectionFixtures()

    private static let head = #"{"capability":"answer","sources":{"mode":"all","sourceIds":[]},"release":{"mode":"unreviewed"}"#

    private func answerRules(_ approvals: AccessAgentAppApprovals?) -> [AccessGrantRule] {
        [.answer(
            sources: .init(mode: .all, sourceIds: []),
            release: .reviewed(policyFamilyId: "policy-work-safe"),
            agentAppApprovals: approvals
        )]
    }

    private func decode(_ json: String) throws -> AccessGrantRule {
        try JSONDecoder().decode(AccessGrantRule.self, from: Data(json.utf8))
    }

    private func encoded(_ rule: AccessGrantRule) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(rule)) as? [String: Any])
    }

    /// A saved level holding `rules`, opened in the editor.
    private func editor(_ rules: [AccessGrantRule]) -> AccessDraftDecisions {
        let saved = AccessConnectionFixtures.level("level-agent-app", name: "Agent app", rules: rules)
        let overview = fixtures.overview(levels: [saved])
        let draft = AccessLevelDraft(level: saved, overview: overview)
        return AccessDraftDecisions(draft: draft, overview: overview, original: draft)
    }

    private func sentAnswer(_ decisions: AccessDraftDecisions) throws -> [String: Any] {
        let rules = try XCTUnwrap(decisions.sendableRules)
        let objects = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(rules)) as? [[String: Any]])
        return try XCTUnwrap(objects.first { $0["capability"] as? String == "answer" })
    }

    private func sent(_ decisions: AccessDraftDecisions) throws -> NSDictionary? {
        try sentAnswer(decisions)["agentAppApprovals"] as? NSDictionary
    }

    /// Every combination of the two switches and what is shown.
    private static let combinations = [true, false].flatMap { cards in
        [true, false].flatMap { terminal in
            AccessAgentAppApprovals.Show.allCases.map { AccessAgentAppApprovals(cards: cards, terminal: terminal, show: $0) }
        }
    }

    func testEveryCombinationIsReadAndSentExactly() throws {
        XCTAssertEqual(Self.combinations.count, 8)
        for value in Self.combinations {
            let json = #"{"cards":\#(value.cards),"terminal":\#(value.terminal),"show":"\#(value.show.rawValue)"}"#
            let rule = try decode(Self.head + #","agentAppApprovals":\#(json)}"#)
            XCTAssertEqual(rule.agentAppApprovals, value)
            XCTAssertEqual(
                try encoded(rule)["agentAppApprovals"] as? NSDictionary,
                ["cards": value.cards, "terminal": value.terminal, "show": value.show.rawValue]
            )
            XCTAssertEqual(editor([rule]).agentAppApprovals, value)
        }
    }

    /// A gateway that predates the setting sends none: the default is shown and nothing is sent back.
    func testAnAbsentSettingReadsAsTheDefaultAndIsNotSentBack() throws {
        let rule = try decode(Self.head + "}")
        XCTAssertNil(rule.agentAppApprovals)
        XCTAssertNil(try encoded(rule)["agentAppApprovals"])
        XCTAssertEqual(editor([rule]).agentAppApprovals, AccessAgentAppApprovals(cards: true, terminal: false, show: .answer))
    }

    /// The gateway keeps the stored setting when the field is omitted, so one this app cannot read is never sent back.
    func testASettingThisAppCannotReadIsLeftOut() throws {
        for value in [#"{"cards":true,"terminal":true,"show":"later"}"#, #"{"cards":true}"#, #""link""#, "null"] {
            let rule = try decode(Self.head + #","agentAppApprovals":\#(value)}"#)
            XCTAssertNil(rule.agentAppApprovals, value)
            XCTAssertNil(try encoded(rule)["agentAppApprovals"], value)
        }
    }

    func testOtherRulesNeverCarryTheField() throws {
        XCTAssertNil(try encoded(.direct(sources: .init(mode: .all, sourceIds: [])))["agentAppApprovals"])
        XCTAssertNil(try encoded(.notes)["agentAppApprovals"])
    }

    func testAnEditThatDoesNotChooseSendsNothingWhenTheLevelNamesNoSetting() throws {
        var level = editor(answerRules(nil))
        level.setRelease(.unreviewed)
        XCTAssertNil(try sent(level))
    }

    func testASavedSettingSurvivesAnUnrelatedEdit() throws {
        var level = editor(answerRules(.init(cards: false, terminal: true, show: .link)))
        level.setRelease(.unreviewed)
        XCTAssertEqual(try sent(level), ["cards": false, "terminal": true, "show": "link"])
    }

    func testAChoiceIsSentInFullTheDefaultIncluded() throws {
        var level = editor(answerRules(.init(cards: false)))
        level.setAgentAppApprovals(.init())
        XCTAssertEqual(try sent(level), ["cards": true, "terminal": false, "show": "answer"])
        level.setAgentAppApprovals(.init(terminal: true, show: .link))
        XCTAssertEqual(try sent(level), ["cards": true, "terminal": true, "show": "link"])
    }

    /// Choosing the default on a level that already holds it changes nothing to save or review.
    func testChoosingTheDefaultOnADefaultLevelIsNoChange() {
        var level = editor(answerRules(nil))
        level.setAgentAppApprovals(.init())
        XCTAssertFalse(level.draft.hasChanges(from: level.original))
        XCTAssertEqual(AccessLevelChangeReview(original: level.original, draft: level.draft, overview: level.overview).changedTitles, [])
    }

    /// What to show is asked only while something may ask, and a value nobody can see is no change.
    func testWhatToShowMattersOnlyWhileSomethingAsks() {
        for value in Self.combinations {
            XCTAssertEqual(value.asksInAgentApp, value.cards || value.terminal)
        }
        var level = editor(answerRules(.init(cards: false)))
        level.setAgentAppApprovals(.init(cards: false, show: .link))
        XCTAssertFalse(level.draft.hasChanges(from: level.original))
        XCTAssertEqual(AccessLevelChangeReview(original: level.original, draft: level.draft, overview: level.overview).changedTitles, [])
        level.setAgentAppApprovals(.init(cards: true, show: .link))
        XCTAssertTrue(level.draft.hasChanges(from: level.original))
    }

    func testAChangeIsReviewedBeforeAndAfter() {
        var level = editor(answerRules(nil))
        level.setAgentAppApprovals(.init(show: .link))
        let review = AccessLevelChangeReview(original: level.original, draft: level.draft, overview: level.overview)
        XCTAssertTrue(level.draft.hasChanges(from: level.original))
        XCTAssertEqual(review.changedTitles, [AccessDecisionTitle.agentApp])
        XCTAssertEqual(accessAgentAppSummary(review.before.agentAppApprovals), "Cards in chat apps")
        XCTAssertEqual(accessAgentAppSummary(review.after.agentAppApprovals), "Cards in chat apps, with a link")
        XCTAssertFalse(review.unchangedLines.contains { $0.step == .agentApp })
    }

    func testTheDecisionIsListedOnlyWhileAnswerIsHeld() {
        var level = editor(answerRules(.init(cards: false)))
        let line = level.decisionLines.last
        XCTAssertEqual(line?.step, .agentApp)
        XCTAssertEqual(line?.title, "Approve from the agent's app")
        XCTAssertEqual(line?.value, "Only in Omnesis")

        level.setHeld("notes", true)
        level.setHeld("answer", false)
        XCTAssertFalse(level.decisionLines.contains { $0.step == .agentApp })
        XCTAssertEqual(level.agentAppApprovals, .init(), "Without Answer there is nothing to ask approvals for")
    }

    /// A new level walks every decision but this one, which starts at its default and is changed from the review.
    func testTheCreationWalkNeverAsksIt() {
        let overview = fixtures.overview()
        let draft = AccessLevelDraft.approving(request: fixtures.request(), overview: overview, prefill: answerRules(nil))
        let level = AccessDraftDecisions(draft: draft, overview: overview, original: draft)
        XCTAssertFalse(draft.creationSteps.contains(.agentApp))
        XCTAssertFalse(accessAuthorizationFlow(choice: nil, draft: draft).contains(.agentApp))
        XCTAssertEqual(level.decisionLines.last?.step, .agentApp)
        XCTAssertEqual(level.decisionLines.last?.value, "Cards in chat apps")

        var navigation = AccessFlowNavigation(step: .release, started: true)
        navigation.advance(draft: draft, isEditing: false)
        XCTAssertEqual(navigation.step, .review)
        // Opened with Change from the review, it returns to the review.
        navigation.open(.agentApp, isEditing: false, draft: draft)
        XCTAssertEqual(navigation.step, .agentApp)
        navigation.advance(draft: draft, isEditing: false)
        XCTAssertEqual(navigation.step, .review)
    }

    func testEveryCombinationHasItsSummary() {
        func summary(_ cards: Bool, _ terminal: Bool, _ show: AccessAgentAppApprovals.Show) -> String {
            accessAgentAppSummary(.init(cards: cards, terminal: terminal, show: show))
        }
        XCTAssertEqual(summary(false, false, .answer), "Only in Omnesis")
        XCTAssertEqual(summary(false, false, .link), "Only in Omnesis")
        XCTAssertEqual(summary(true, false, .answer), "Cards in chat apps")
        XCTAssertEqual(summary(true, false, .link), "Cards in chat apps, with a link")
        XCTAssertEqual(summary(false, true, .answer), "Questions in the terminal")
        XCTAssertEqual(summary(false, true, .link), "Questions in the terminal, with a link")
        XCTAssertEqual(summary(true, true, .answer), "Cards in chat apps and questions in the terminal")
        XCTAssertEqual(summary(true, true, .link), "Cards in chat apps and questions in the terminal, with a link")
    }
}
