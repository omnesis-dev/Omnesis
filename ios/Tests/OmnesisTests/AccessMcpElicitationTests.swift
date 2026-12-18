// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// How an Answer rule's connections may ask for an approval inside the agent's own client. The level's page and its
/// review offer the decision; the creation walk leaves it at its default.
final class AccessMcpElicitationTests: XCTestCase {
    private let fixtures = AccessConnectionFixtures()

    private static let head = #"{"capability":"answer","sources":{"mode":"all","sourceIds":[]},"release":{"mode":"unreviewed"}"#

    private func answerRules(_ elicitation: AccessMcpElicitation?) -> [AccessGrantRule] {
        [.answer(
            sources: .init(mode: .all, sourceIds: []),
            release: .reviewed(policyFamilyId: "policy-work-safe"),
            mcpElicitation: elicitation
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
        let saved = AccessConnectionFixtures.level("level-elicitation", name: "Elicitation", rules: rules)
        let overview = fixtures.overview(levels: [saved])
        let draft = AccessLevelDraft(level: saved, overview: overview)
        return AccessDraftDecisions(draft: draft, overview: overview, original: draft)
    }

    private func sentAnswer(_ decisions: AccessDraftDecisions) throws -> [String: Any] {
        let rules = try XCTUnwrap(decisions.sendableRules)
        let objects = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(rules)) as? [[String: Any]])
        return try XCTUnwrap(objects.first { $0["capability"] as? String == "answer" })
    }

    func testAnAbsentFieldIsFormAndIsNotSentBack() throws {
        let rule = try decode(Self.head + "}")
        XCTAssertNil(rule.mcpElicitation)
        XCTAssertNil(try encoded(rule)["mcpElicitation"])
        XCTAssertEqual(editor([rule]).mcpElicitation, .form)
    }

    func testEveryKnownValueRoundTripsExactly() throws {
        for mode in AccessMcpElicitation.allCases {
            let rule = try decode(Self.head + #","mcpElicitation":"\#(mode.rawValue)"}"#)
            XCTAssertEqual(rule.mcpElicitation, mode)
            XCTAssertEqual(try encoded(rule)["mcpElicitation"] as? String, mode.rawValue)
        }
    }

    /// The gateway refuses a value it does not know and keeps the stored one when the field is omitted, so an unknown
    /// value reads as the default and is never sent back.
    func testAnUnknownValueReadsAsFormAndIsLeftOut() throws {
        let rule = try decode(Self.head + #","mcpElicitation":"later"}"#)
        XCTAssertNil(rule.mcpElicitation)
        XCTAssertNil(try encoded(rule)["mcpElicitation"])
    }

    func testOtherRulesNeverCarryTheField() throws {
        XCTAssertNil(try encoded(.direct(sources: .init(mode: .all, sourceIds: [])))["mcpElicitation"])
        XCTAssertNil(try encoded(.notes)["mcpElicitation"])
    }

    func testAnEditThatDoesNotChooseSendsNothingForADefaultLevel() throws {
        var level = editor(answerRules(nil))
        level.setRelease(.unreviewed)
        XCTAssertNil(try sentAnswer(level)["mcpElicitation"])
    }

    func testASavedNonDefaultValueSurvivesAnUnrelatedEdit() throws {
        var level = editor(answerRules(.link))
        XCTAssertEqual(level.mcpElicitation, .link)
        level.setRelease(.unreviewed)
        XCTAssertEqual(try sentAnswer(level)["mcpElicitation"] as? String, "link")
    }

    func testAChoiceIsSentExplicitlyFormIncluded() throws {
        var level = editor(answerRules(.disabled))
        level.setMcpElicitation(.form)
        XCTAssertEqual(try sentAnswer(level)["mcpElicitation"] as? String, "form")
        level.setMcpElicitation(.link)
        XCTAssertEqual(try sentAnswer(level)["mcpElicitation"] as? String, "link")
    }

    /// Choosing the default on a level that already holds it changes nothing to save or review.
    func testChoosingTheDefaultOnADefaultLevelIsNoChange() {
        var level = editor(answerRules(nil))
        level.setMcpElicitation(.form)
        XCTAssertFalse(level.draft.hasChanges(from: level.original))
        XCTAssertEqual(AccessLevelChangeReview(original: level.original, draft: level.draft, overview: level.overview).changedTitles, [])
    }

    func testAChangedModeIsReviewedBeforeAndAfter() {
        var level = editor(answerRules(nil))
        level.setMcpElicitation(.link)
        let review = AccessLevelChangeReview(original: level.original, draft: level.draft, overview: level.overview)
        XCTAssertTrue(level.draft.hasChanges(from: level.original))
        XCTAssertEqual(review.changedTitles, [AccessDecisionTitle.elicitation])
        XCTAssertEqual(review.before.mcpElicitation, .form)
        XCTAssertEqual(review.after.mcpElicitation, .link)
        XCTAssertFalse(review.unchangedLines.contains { $0.step == .elicitation })
    }

    func testTheDecisionIsListedOnlyWhileAnswerIsHeld() {
        var level = editor(answerRules(.disabled))
        let line = level.decisionLines.last
        XCTAssertEqual(line?.step, .elicitation)
        XCTAssertEqual(line?.title, "MCP elicitation")
        XCTAssertEqual(line?.value, "Approve in Omnesis only")

        level.setHeld("notes", true)
        level.setHeld("answer", false)
        XCTAssertFalse(level.decisionLines.contains { $0.step == .elicitation })
        XCTAssertEqual(level.mcpElicitation, .form, "Without Answer there is nothing to offer approvals for")
    }

    /// A new level walks every decision but this one, which starts at its default and is changed from the review.
    func testTheCreationWalkNeverAsksIt() throws {
        let overview = fixtures.overview()
        let draft = AccessLevelDraft.approving(request: fixtures.request(), overview: overview, prefill: answerRules(nil))
        let level = AccessDraftDecisions(draft: draft, overview: overview, original: draft)
        XCTAssertFalse(draft.creationSteps.contains(.elicitation))
        XCTAssertFalse(accessAuthorizationFlow(choice: nil, draft: draft).contains(.elicitation))
        XCTAssertEqual(level.decisionLines.last?.step, .elicitation)
        XCTAssertEqual(level.decisionLines.last?.value, "Approve in the agent's app")

        var navigation = AccessFlowNavigation(step: .release, started: true)
        navigation.advance(draft: draft, isEditing: false)
        XCTAssertEqual(navigation.step, .review)
        // Opened with Change from the review, it returns to the review.
        navigation.open(.elicitation, isEditing: false, draft: draft)
        XCTAssertEqual(navigation.step, .elicitation)
        navigation.advance(draft: draft, isEditing: false)
        XCTAssertEqual(navigation.step, .review)
    }

    func testTheChoiceOffersThePortalsThreeModesInOrder() {
        XCTAssertEqual(accessMcpElicitationOptions.map(\.value), [.form, .link, .disabled])
        XCTAssertEqual(accessMcpElicitationOptions.map(\.title), ["Form mode", "Link mode", "Disabled"])
        XCTAssertEqual(accessMcpElicitationSummary(.form), "Approve in the agent's app")
        XCTAssertEqual(accessMcpElicitationSummary(.link), "Approve on an Omnesis page the agent links to")
        XCTAssertEqual(accessMcpElicitationSummary(.disabled), "Approve in Omnesis only")
    }
}
