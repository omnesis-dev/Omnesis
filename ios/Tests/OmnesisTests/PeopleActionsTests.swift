// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
import XCTest

/// The owner's changes to the people graph: the requests they send, what an
/// older gateway does to them, and the state each screen reaches.
@MainActor
final class PeopleActionsTests: XCTestCase {
    private final class Session: URLSessionLike, @unchecked Sendable {
        var requests: [URLRequest] = []
        var status = 200
        var body = "{}"
        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            requests.append(request)
            return try (
                Data(body.utf8),
                XCTUnwrap(HTTPURLResponse(url: XCTUnwrap(request.url), statusCode: status, httpVersion: nil, headerFields: nil))
            )
        }
    }

    private let session = Session()

    private func client(_ body: String = "{}", status: Int = 200) throws -> SearchClient {
        session.body = body
        session.status = status
        return try SearchClient(baseURL: XCTUnwrap(URL(string: "https://gateway.example.com")), token: "test", session: session)
    }

    private func sent() throws -> (line: String, body: [String: Any]) {
        let request = try XCTUnwrap(session.requests.last)
        let object = try request.httpBody.map { try JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        return ("\(request.httpMethod ?? "") \(request.url?.path(percentEncoded: true) ?? "")", object ?? [:])
    }

    // MARK: Requests

    func testSelfCandidateIsReadAndRecorded() async throws {
        let offered = try await client(#"{"candidate":{"email":"maya.reeves@example.com","later":1}}"#).selfCandidate()
        XCTAssertEqual(offered, SelfCandidate(email: "maya.reeves@example.com"))
        let none = try await client(#"{"candidate":null}"#).selfCandidate()
        XCTAssertNil(none)
        try await client(#"{"ok":true}"#).setSelf(email: "maya.reeves@example.com")
        let request = try sent()
        XCTAssertEqual(request.line, "PUT /admin/self")
        XCTAssertEqual(request.body as? [String: String], ["email": "maya.reeves@example.com"])
    }

    func testCreatingARuleSendsBothSidesAndOmitsAnEmptyReason() async throws {
        let rule = NewMergeRule(
            sideA: MergeRuleSide(aliasType: "email", alias: "maya.reeves@example.com"),
            sideB: MergeRuleSide(aliasType: "phone", alias: "+1 (555) 010-0143"),
            winnerSide: "b",
            reason: nil
        )
        try await client().createMergeRule(rule)
        let request = try sent()
        XCTAssertEqual(request.line, "POST /people/merge-rules")
        XCTAssertEqual(request.body["sideB"] as? [String: String], ["aliasType": "phone", "alias": "+1 (555) 010-0143"])
        XCTAssertEqual(request.body["winnerSide"] as? String, "b")
        XCTAssertNil(request.body["reason"])
    }

    func testIdsAreEncodedIntoThePaths() async throws {
        try await client().deleteMergeRule(id: "a b")
        XCTAssertEqual(try sent().line, "DELETE /people/merge-rules/a%20b")
        try await client().deleteMergeRuleGroup(id: "g 1")
        XCTAssertEqual(try sent().line, "DELETE /people/merge-rules/group/g%201")
    }

    func testAPersonsRulesArePaged() async throws {
        let page = try await client("""
        {"rules":[{"id":"r1","kind":"user","sideA":{"aliasType":"email","alias":"maya.reeves@example.com"},
          "sideB":{"aliasType":"phone","alias":"+1 (555) 010-0143"},"winnerSide":"a","reason":null}],
         "pageInfo":{"nextCursor":"c2","hasMore":true,"limit":100}}
        """).personMergeRules(id: "p1", cursor: "c1")
        XCTAssertEqual(page.rules.map(\.id), ["r1"])
        XCTAssertEqual(page.pageInfo?.nextCursor, "c2")
        let query = try XCTUnwrap(session.requests.last?.url?.query())
        XCTAssertTrue(query.contains("resolve=1") && query.contains("cursor=c1"))
    }

    func testACandidateKeepsItsPairWhenItsOpinionCannotBeRead() throws {
        let page = try JSONDecoder().decode(MergeCandidatesPage.self, from: Data("""
        {"counts":{"pending":3,"accepted":0,"denied":0},"items":[
          {"id":"old","resolvedSideA":[],"resolvedSideB":[]},
          {"id":"judged","adjudicationVerdict":"unsure","adjudicationReason":"Same first name.","needsOperator":true,
           "judgement":{"id":"d1","lane":"a-new-lane","score":0.4,"createdAt":1}},
          {"id":"broken","adjudicationVerdict":7,"needsOperator":"yes","judgement":{"lane":3}}]}
        """.utf8))
        XCTAssertEqual(page.items.map(\.id), ["old", "judged", "broken"])
        XCTAssertNil(page.items[0].judgement)
        XCTAssertEqual(page.items[1].judgement?.lane, "a-new-lane")
        XCTAssertTrue(page.items[1].needsOperator)
        XCTAssertNil(page.items[2].adjudicationVerdict)
        XCTAssertNil(page.items[2].judgement)
        XCTAssertFalse(page.items[2].needsOperator)
    }

    func testARuleSourceKeepsItsRowWhenItsJudgementIsMissingOrUnreadable() throws {
        func source(_ extra: String) throws -> MergeRuleGroupSource {
            try JSONDecoder().decode(MergeRuleGroupSource.self, from: Data("""
            {"ruleId":"r1","alias":"m.reeves@example.com","aliasType":"email","sourceIds":[]\(extra)}
            """.utf8))
        }
        XCTAssertNil(try source("").judgement)
        XCTAssertNil(try source(#","judgement":null"#).judgement)
        XCTAssertNil(try source(#","judgement":{"lane":"merge"}"#).judgement)
        XCTAssertEqual(try source(#","judgement":{"id":"d1","lane":"merge","score":0.9}"#).judgement?.score, 0.9)
    }

    // MARK: Which person is the owner

    private func defaults() throws -> UserDefaults {
        let name = "people-actions-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { UserDefaults().removePersistentDomain(forName: name) }
        return defaults
    }

    func testARefusedAddressIsNotOfferedAgainButAnotherOneIs() async throws {
        let defaults = try defaults()
        let model = SelfCandidateModel(defaults: defaults)
        await model.load { SelfCandidate(email: "Maya.Reeves@example.com") }
        XCTAssertEqual(model.candidate?.email, "Maya.Reeves@example.com")
        model.dismiss()
        let later = SelfCandidateModel(defaults: defaults)
        await later.load { SelfCandidate(email: "maya.reeves@example.com") }
        XCTAssertNil(later.candidate)
        await later.load { SelfCandidate(email: "maya@example.org") }
        XCTAssertEqual(later.candidate?.email, "maya@example.org")
    }

    func testAcceptingConfirmsAndClosingTheConfirmationRefusesNothing() async throws {
        let defaults = try defaults()
        let model = SelfCandidateModel(candidate: SelfCandidate(email: "maya.reeves@example.com"), defaults: defaults)
        var chosen: [String] = []
        let accepted = await model.accept { chosen.append($0) }
        XCTAssertTrue(accepted)
        XCTAssertEqual(chosen, ["maya.reeves@example.com"])
        XCTAssertEqual(model.savedEmail, "maya.reeves@example.com")
        model.dismiss()
        XCTAssertNil(model.savedEmail)
        await model.load { SelfCandidate(email: "maya.reeves@example.com") }
        XCTAssertNotNil(model.candidate)
    }

    func testAGatewayThatCannotRecordTheOwnerKeepsTheOfferAndSaysSo() async throws {
        let model = try SelfCandidateModel(candidate: SelfCandidate(email: "maya.reeves@example.com"), defaults: defaults())
        let old = try client(#"{"error":"Not found"}"#, status: 404)
        let accepted = await model.accept { try await old.setSelf(email: $0) }
        XCTAssertFalse(accepted)
        XCTAssertNotNil(model.candidate)
        XCTAssertNil(model.savedEmail)
        guard case GatewayClient.Error.notFound? = model.error else { return XCTFail("\(String(describing: model.error))") }
    }

    func testAGatewayWithoutTheOfferShowsNothing() async throws {
        for status in [403, 404, 500] {
            let model = try SelfCandidateModel(defaults: defaults())
            let old = try client("{}", status: status)
            await model.load { try await old.selfCandidate() }
            XCTAssertNil(model.candidate)
            XCTAssertNil(model.error)
        }
    }

    // MARK: What the judge and the assistant said

    private func candidate(judgement: MergeJudgement?, adjudicatedAt: String? = nil) -> MergeCandidate {
        MergeCandidate(
            id: "c1",
            resolvedSideA: [MergeRulePerson(id: "p1", canonicalName: "Maya Reeves")],
            resolvedSideB: [MergeRulePerson(
                id: "p2",
                canonicalName: "",
                aliases: [MergeRuleSide(aliasType: "phone", alias: "+1 (555) 010-0143")]
            )],
            adjudicationVerdict: "unsure",
            adjudicationReason: "Same first name.",
            adjudicatedAt: adjudicatedAt,
            needsOperator: true,
            judgement: judgement
        )
    }

    func testAnOpinionNamesBothSidesAndSaysWhoseCallItIs() throws {
        let opinion = try XCTUnwrap(MergeOpinion(candidate(judgement: nil)))
        XCTAssertEqual([opinion.firstName, opinion.secondName], ["Maya Reeves", "+1 (555) 010-0143"])
        XCTAssertEqual(opinion.verdict, "unsure")
        XCTAssertTrue(opinion.needsOperator)
        XCTAssertNil(MergeOpinion(MergeCandidate(id: "c2")))
    }

    func testAnActingJudgesOwnNoteIsNotRepeatedAsTheAssistants() throws {
        let judgement = MergeJudgement(id: "d1", lane: "unsure", enforced: true, createdAt: 1_780_000_000_000)
        let stamp = Date(timeIntervalSince1970: 1_780_000_000).ISO8601Format()
        let same = try XCTUnwrap(MergeOpinion(candidate(judgement: judgement, adjudicatedAt: stamp)))
        XCTAssertNil(same.verdict)
        XCTAssertFalse(same.needsOperator)
        let after = Date(timeIntervalSince1970: 1_780_000_060).ISO8601Format()
        let later = try XCTUnwrap(MergeOpinion(candidate(judgement: judgement, adjudicatedAt: after)))
        XCTAssertEqual(later.verdict, "unsure")
    }

    func testAnOpinionIsOneSentenceWhoeverHeldIt() throws {
        func sentence(_ verdict: String?, needsOperator: Bool = false, lane: String? = nil) throws -> String {
            try XCTUnwrap(MergeOpinion(MergeCandidate(
                id: "c1",
                adjudicationVerdict: verdict,
                adjudicationReason: verdict.map { _ in "Same first name." },
                needsOperator: needsOperator,
                judgement: lane.map { MergeJudgement(id: "d1", lane: $0, enforced: true) }
            ))).sentence
        }
        XCTAssertEqual(try sentence("merge"), try sentence(nil, lane: "merge-held"))
        XCTAssertEqual(try sentence("distinct"), try sentence(nil, lane: "distinct-held"))
        XCTAssertEqual(try sentence("unsure"), try sentence(nil, lane: "unavailable"))
        XCTAssertNotEqual(try sentence("unsure"), try sentence("unsure", needsOperator: true))
    }

    func testAPersonIsToldApartByWhatAReaderKnows() {
        func person(_ name: String, _ aliases: (String, String)...) -> MergeRulePerson {
            MergeRulePerson(id: "p", canonicalName: name, aliases: aliases.map { MergeRuleSide(aliasType: $0.0, alias: $0.1) })
        }
        XCTAssertEqual(
            mergeIdentifiers(person(
                "Maya Reeves",
                ("name", "Maya Reeves"),
                ("lid", "184467@lid"),
                ("name", "Maya"),
                ("phone", "+1 (555) 010-0143"),
                ("email", "maya.reeves@example.com")
            )),
            ["maya.reeves@example.com", "+1 (555) 010-0143", "Maya"]
        )
        XCTAssertEqual(mergeIdentifiers(person("Maya Reeves", ("lid", "184467@lid"))), [])
        XCTAssertEqual(mergeIdentifiers(person("", ("lid", "184467@lid"))), ["184467@lid"])
    }

    func testEveryLaneHasWordsAndAnUnknownOneHasNone() {
        func outcome(_ lane: String?, enforced: Bool? = true) -> JudgementOutcome? {
            JudgementOutcome(MergeJudgement(id: "d", lane: lane, enforced: enforced))
        }
        XCTAssertEqual(outcome("merge"), .merged)
        XCTAssertEqual(outcome("merge", enforced: false), .wouldMerge)
        XCTAssertEqual(outcome("distinct", enforced: false), .wouldDismiss)
        XCTAssertEqual(outcome("merge-held"), .mergeHeld)
        XCTAssertEqual(outcome("unavailable", enforced: nil), .unavailable)
        XCTAssertNil(outcome("a-new-lane"))
        XCTAssertNil(outcome(nil))
        XCTAssertTrue(JudgementOutcome.allCases.allSatisfy { !$0.label.isEmpty && !$0.sentence.isEmpty })
    }

    private func inspection(_ json: String) throws -> MergeDecisionInspection {
        try JSONDecoder().decode(MergeDecisionInspection.self, from: Data(json.utf8))
    }

    func testADecisionIsReadIntoRows() throws {
        let payload = try XCTUnwrap(DecisionPayload(inspection("""
        {"input":{"availability":"available",
          "request":{"state":{"right":"Maya (mobile)","left":"Maya Reeves"},
            "questions":{"same_person":{"instructions":"Are these one person?","criteria":["Different people","One person"]}}},
          "response":{"model":"example-judge","answers":{"same_person":{"type":"score","score":0.94,"confidence":0.8,
            "explanation":"Same rehearsal.","probabilities":{"0":0.06,"1":0.94}}}}}}
        """)))
        XCTAssertEqual(payload.state.map(\.name), ["left", "right"])
        XCTAssertEqual(payload.questions.first?.criteria.map(\.value), ["Different people", "One person"])
        XCTAssertEqual(payload.answeredBy, "example-judge")
        let answer = try XCTUnwrap(payload.answers.first)
        XCTAssertEqual(answer.kind, .score(0.94))
        XCTAssertEqual(answer.probabilities.map(\.description), ["Different people", "One person"])
        XCTAssertFalse(payload.retained)
    }

    func testAKeptCopyStandsInAndSaysWhatWasRemoved() throws {
        let payload = try XCTUnwrap(DecisionPayload(inspection("""
        {"input":{"availability":"missing"},"retained":{"request":{"state":"One block"},"response":null,"requestFidelity":"redacted"}}
        """)))
        XCTAssertTrue(payload.retained && payload.redacted && payload.hasRequest)
        XCTAssertFalse(payload.hasResponse)
        XCTAssertEqual(payload.state, [DecisionPayload.Field(name: nil, value: "One block")])
        XCTAssertNil(try DecisionPayload(inspection(#"{"input":{"availability":"oversized"}}"#)))
        XCTAssertNil(try DecisionPayload(inspection("{}")))
    }

    // MARK: Undoing merges

    func testAClusterIsUndoneAsOneGroupAndTheRestRuleByRule() async throws {
        var calls: [String] = []
        try await undoMerges(
            [
                MergeUndoTarget(ruleId: "r1", groupId: "g1"),
                MergeUndoTarget(ruleId: "r2", groupId: "g1"),
                MergeUndoTarget(ruleId: "r3", groupId: nil),
                MergeUndoTarget(ruleId: "r3", groupId: nil),
            ],
            deleteGroup: { calls.append("group \($0)") },
            deleteRule: { calls.append("rule \($0)") }
        )
        XCTAssertEqual(calls.sorted(), ["group g1", "rule r3"])
    }

    func testAGatewayWithoutTheGroupRouteHasItsRulesRemovedOneByOne() async throws {
        var rules: [String] = []
        try await undoMerges(
            [MergeUndoTarget(ruleId: "r1", groupId: "g1"), MergeUndoTarget(ruleId: "r2", groupId: "g1")],
            deleteGroup: { _ in throw GatewayClient.Error.notFound },
            deleteRule: { rules.append($0) }
        )
        XCTAssertEqual(rules, ["r1", "r2"])
        do {
            try await undoMerges(
                [MergeUndoTarget(ruleId: "r1", groupId: "g1")],
                deleteGroup: { _ in throw GatewayClient.Error.forbidden },
                deleteRule: { _ in XCTFail("A refusal is not a missing route") }
            )
            XCTFail("The refusal is reported")
        } catch GatewayClient.Error.forbidden {}
    }

    // MARK: A person's documents

    func testADocumentGoesWhenItsSourceOrEveryRoleIsHidden() {
        var filter = PersonDocumentFilter()
        XCTAssertFalse(filter.isActive)
        filter.toggleRole("sender")
        XCTAssertFalse(filter.shows(sourceId: "mail:a", roles: ["sender"]))
        XCTAssertTrue(filter.shows(sourceId: "mail:a", roles: ["sender", "mentioned"]))
        XCTAssertTrue(filter.shows(sourceId: nil, roles: []))
        filter.toggleRole("sender")
        filter.toggleSource("mail:a")
        XCTAssertFalse(filter.shows(sourceId: "mail:a", roles: ["sender"]))
        XCTAssertTrue(filter.shows(sourceId: nil, roles: ["sender"]))
    }
}
