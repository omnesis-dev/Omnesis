// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// A person's page, possible duplicates and merge decisions: what each reads from the library and
/// what it shows, with invented people only.
@MainActor
final class DesktopPersonPageTests: XCTestCase {
    private let size = CGSize(width: 1080, height: 1800)

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func render(_ view: some View, _ name: String, validate: @escaping (NSView) throws -> Void) async throws {
        try await DesktopSnapshotRenderer.render(
            NavigationStack { view }.environment(DesktopStore.preview()), name: name, size: size, validate: validate
        )
    }

    private let personJSON = """
    {"id":"p1","canonicalName":"Maya Reeves","source":"extracted","isSelf":false,
     "firstSeen":"2024-02-01T09:00:00Z","lastSeen":"2026-12-04T10:00:00Z",
     "aliases":[{"id":"a1","aliasType":"email","alias":"maya@example.com","sourceId":"mail-1"},
                {"id":"a2","aliasType":"phone","alias":"+1 (555) 010-0142","sourceId":"messages-1"},
                {"id":"a3","aliasType":"slack_user","alias":"U0EXAMPLE","sourceId":"chat-1"}],
     "inboundCount":90,"outboundCount":58,"interactionScore":0.042,"interactionScoreRecent":0.0031,
     "inboundScoreRecent":0.0019,"outboundScoreRecent":0.0012,"inboundScore":0.025,"outboundScore":0.017,
     "mergedFrom":[{"id":"p9","canonicalName":"M. Reeves","aliases":[{"id":"a9","aliasType":"email","alias":"m.reeves@example.org","sourceId":"mail-2"}],
                    "inboundCount":3,"outboundCount":1,"appliedAt":"2026-12-01T10:00:00Z","sourceIds":["mail-2"]}]}
    """

    private func rules() throws -> [MergeRule] {
        try decode([MergeRule].self, """
        [{"id":"r1","kind":"user","sideA":{"aliasType":"email","alias":"maya@example.com"},
          "sideB":{"aliasType":"email","alias":"m.reeves@example.org"},"winnerSide":"a","reason":"Same person","createdAt":"2026-12-01T10:00:00Z"},
         {"id":"r2","kind":"system","sideA":{"aliasType":"phone","alias":"+1 (555) 010-0142"},
          "sideB":{"aliasType":"email","alias":"maya@example.com"},"winnerSide":"b"}]
        """)
    }

    // MARK: Decoding and wording

    func testMergedProfileResolvesAccountsAndSkipsUnknownArtwork() throws {
        let ids = personJSON.replacingOccurrences(of: #"["mail-2"]"#, with: #"["mail:one","mail:two","unknown"]"#)
        let person = try decode(PersonDetail.self, ids)
        let entry = try XCTUnwrap(person.mergedFrom?.first)
        let meta = try decode([String: SourceMeta].self, #"{"mail":{"label":"Mail","icon":"envelope"}}"#)
        let sources = DesktopPersonMergedFromList.sources(entry, catalog: DesktopSourceCatalog(meta: meta))
        XCTAssertEqual(sources.map(\.type), ["mail"])
        XCTAssertEqual(sources.first?.art.image, "envelope")
    }

    func testExtractedPersonOrigin() throws {
        let person = PersonDetail(id: "p2", canonicalName: "David Lin", source: "extracted", isSelf: false, firstSeen: nil, lastSeen: nil,
                                  aliases: [], aliasesOwn: nil, inboundCount: 0, outboundCount: 0, interactionScore: nil,
                                  interactionScoreRecent: nil, inboundScoreRecent: nil, outboundScoreRecent: nil)
        XCTAssertEqual(DesktopPersonPage.origin(person), "Found in your documents")
    }

    func testEveryIdentityIsListedWithItsKindAndSource() throws {
        let person = try decode(PersonDetail.self, personJSON)
        let identities = DesktopPersonIdentities(person: person, documents: []) {
            DesktopSourceIdentity(type: $0, name: "Source \($0)", art: DesktopIdentityArt(symbol: "tray"))
        }
        XCTAssertEqual(identities.aliases.map(\.value), ["maya@example.com", "+1 (555) 010-0142", "U0EXAMPLE"])
        XCTAssertEqual(identities.aliases.map(\.detail),
                       ["Email address · seen in Source mail-1", "Phone number · seen in Source messages-1", "Slack user · seen in Source chat-1"])
    }

    func testMergeDecisionsSayWhoMadeThemAndHowToUndoThem() throws {
        let rules = try rules()
        XCTAssertEqual(DesktopMergeRuleText.sides(rules[0]), "maya@example.com ↔ m.reeves@example.org")
        XCTAssertEqual(DesktopMergeRuleText.action(rules[0]), "Remove")
        XCTAssertEqual(DesktopMergeRuleText.action(rules[1]), "Veto")
        XCTAssertTrue(DesktopPersonRuleList.detail(rules[0]).hasPrefix("Merged by you · Same person"))
        XCTAssertEqual(DesktopPersonRuleList.detail(rules[1]), "Found by Omnesis")
    }

    func testLargeProfileLoadsOnlyWhenTheFooterEntersView() {
        typealias Footer = DesktopPersonDocumentsSection.FooterPosition
        XCTAssertFalse(Footer.reachedBottom(from: .unknown, to: .visible))
        XCTAssertFalse(Footer.reachedBottom(from: .unknown, to: .below))
        XCTAssertTrue(Footer.reachedBottom(from: .below, to: .visible))
        XCTAssertFalse(Footer.reachedBottom(from: .visible, to: .visible))
        let rows = (0 ..< 600).map { DesktopPersonDocument(id: String($0), title: "Plan", sourceId: "s", roles: []) }
        let store = DesktopStore.preview()
        var lookups = 0
        let sources = DesktopPersonDocumentsSection.sources(rows) { id in
            lookups += 1
            return store.sourceIdentity(id)
        }
        XCTAssertEqual(lookups, 1)
        XCTAssertEqual(sources.count, 1)
    }

    func testDocumentFiltersAndBubbles() {
        let documents = [
            DesktopPersonDocument(id: "d1", title: "Q4 budget review", sourceId: "mail-1", roles: ["from"]),
            DesktopPersonDocument(id: "d2", title: "Planning call", sourceId: "calendar-1", roles: ["attendee"]),
            DesktopPersonDocument(id: "d3", title: "Travel policy", sourceId: "mail-1", roles: ["to", "cc"]),
        ]
        let type: (String) -> String = { $0 }
        XCTAssertEqual(documents.filter { DesktopPersonDocumentFilter(sourceType: "mail-1").matches($0, sourceType: type) }.map(\.id), ["d1", "d3"])
        XCTAssertEqual(documents.filter { DesktopPersonDocumentFilter(role: "cc").matches($0, sourceType: type) }.map(\.id), ["d3"])
        XCTAssertEqual(DesktopPersonDocumentFilter.roles(documents), ["from", "to", "cc", "attendee"])
        XCTAssertEqual(DesktopPersonBubbles.more(shown: 3, total: 7), "+4")
        XCTAssertNil(DesktopPersonBubbles.more(shown: 2, total: 2))
        var dated = documents[0]
        dated.documentType = "email"
        dated.createdAt = "2026-03-04T10:00:00Z"
        let detail = DesktopPersonDocumentsSection.detail(dated, sourceName: "Mail")
        XCTAssertTrue(detail.hasPrefix("Mail · Email · Sender · "), detail)
    }

    // MARK: Possible duplicates and merge decisions

    func testSuggestionsSayWhatOmnesisThinksAndKeepTheOwnersTicks() throws {
        struct Page: Decodable { let items: [DesktopMergeSuggestion] }
        let page = try decode(Page.self, """
        {"items":[
          {"id":"c1","clusterId":"k1","resolvedSideA":[{"id":"p1","canonicalName":"Maya Reeves"}],
           "resolvedSideB":[{"id":"p9","canonicalName":"M. Reeves","aliases":[{"aliasType":"email","alias":"m.reeves@example.org"}]}],
           "adjudicationVerdict":"unsure","adjudicationReason":"Different employers in the signatures.",
           "judgement":{"id":"j1","lane":"unsure","verdict":"pass","score":0.41,"threshold":0.8,"enforced":true,"createdAt":1764583200000}},
          {"id":"c2","clusterId":"k1","resolvedSideA":[{"id":"p9","canonicalName":"M. Reeves"}],"resolvedSideB":[{"id":"p3","canonicalName":"maya.r@example.net"}]},
          {"id":"c3","resolvedSideA":[{"id":"p4","canonicalName":"Jamie Lopez"}],"resolvedSideB":[{"id":"p5","canonicalName":"J. Lopez"}],
           "judgement":{"lane":"merge","verdict":"pass","score":0.93,"threshold":0.8,"enforced":false,"createdAt":1764583200000}}]}
        """)
        let first = try XCTUnwrap(page.items.first)
        XCTAssertEqual(first.stance, .unsure)
        XCTAssertEqual(first.reason, "Different employers in the signatures.")
        XCTAssertEqual(first.judgement?.technicalLines, ["Automatic check: Unsure", "Score: 0.41", "Threshold: 0.80"])
        XCTAssertNil(page.items[1].stance)
        XCTAssertEqual(page.items[2].stance, .same)

        let clusters = DesktopMergeCandidatesModel.clusters(page.items)
        XCTAssertEqual(clusters.map(\.id), ["k1", "c3"])
        XCTAssertEqual(clusters[0].people.map(\.id), ["p1", "p9", "p3"])
        XCTAssertEqual(clusters[0].candidateIds, ["c1", "c2"])
        XCTAssertEqual(clusters[0].title, "Maya Reeves")

        let model = DesktopMergeCandidatesModel(clusters: clusters, loaded: true)
        XCTAssertEqual(model.included(clusters[1]), ["p4", "p5"], "Everyone starts ticked when every opinion says so")
        XCTAssertEqual(model.included(clusters[0]), [], "Nobody does when one is unsure")
        model.toggle("p1", in: clusters[0])
        model.toggle("p9", in: clusters[0])
        XCTAssertEqual(model.included(clusters[0]), ["p1", "p9"])
        model.toggleAll(clusters[0])
        XCTAssertEqual(model.included(clusters[0]), ["p1", "p9", "p3"], "Tick All ticks everyone")
        model.toggleAll(clusters[0])
        XCTAssertTrue(model.included(clusters[0]).isEmpty)
    }

    /// The cases every client agrees on, in the copy beside the shared Swift client's tests.
    func testEverySharedSuggestionStartsAsOnEveryClient() throws {
        struct Sample: Decodable {
            let name: String
            let startsTicked: Bool
            let stances: [String?]
            let items: [DesktopMergeSuggestion]
        }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../ios/Tests/OmnesisTests/wire-fixtures/merge-suggestions.json").standardizedFileURL
        for sample in try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file)) {
            XCTAssertEqual(sample.items.map { $0.stance?.rawValue }, sample.stances, sample.name)
            let cluster = try XCTUnwrap(DesktopMergeCandidatesModel.clusters(sample.items).first)
            let included = DesktopMergeCandidatesModel(clusters: [cluster], loaded: true).included(cluster)
            XCTAssertEqual(included.count, sample.startsTicked ? cluster.people.count : 0, sample.name)
        }
    }

    func testAnActingChecksOwnReasonIsNotShownAsTheAssistants() throws {
        let candidate = MergeCandidate(id: "c1")
        let judgement = DesktopMergeJudgement(lane: "distinct", verdict: "pass", score: 0.1, threshold: 0.8, enforced: true,
                                              createdAt: 1_764_583_200_000)
        let stamped = DesktopMergeSuggestion(candidate: candidate, verdict: "distinct", reason: "Judge said so", judgement: judgement,
                                             adjudicatedAt: "2025-12-01T09:00:00Z")
        XCTAssertNil(stamped.reason)
        let later = DesktopMergeSuggestion(candidate: candidate, verdict: "merge", reason: "New evidence", judgement: judgement,
                                           adjudicatedAt: "2026-06-01T09:00:00Z")
        XCTAssertEqual(later.reason, "New evidence")
    }

    func testUndoingCardsDeletesClusterMergesWholeAndOtherRulesOneByOne() throws {
        struct Page: Decodable { let items: [DesktopMergeRuleCard] }
        let page = try decode(Page.self, """
        {"items":[
          {"key":"p1","person":{"id":"p1","canonicalName":"Maya Reeves"},"name":"Maya Reeves","canonicalEmail":"maya@example.com",
           "sourceIds":["mail-1"],"kinds":["user"],"ruleIds":["r1","r2"],"groupIds":["g1"],"latest":"2026-12-01T10:00:00Z",
           "sources":[{"ruleId":"r1","groupId":"g1","alias":"m.reeves@example.org","aliasType":"email","sourceIds":["mail-2"]},
                      {"ruleId":"r2","groupId":"g1","alias":"+1 (555) 010-0142","aliasType":"phone","sourceIds":[]}]},
          {"key":"p4","name":"Jamie Lopez","sourceIds":[],"kinds":["system"],"ruleIds":["r3"],"groupIds":[],
           "sources":[{"ruleId":"r3","alias":"j.lopez@example.com","aliasType":"email","sourceIds":[],
                       "judgement":{"lane":"merge","verdict":"pass","score":0.95,"threshold":0.8,"enforced":true,"createdAt":1764583200000}}]}]}
        """)
        XCTAssertEqual(page.items.count, 2)
        XCTAssertEqual(page.items[1].judgements["r3"]?.technicalLines.first, "Automatic check: Same person, merged")
        let targets = DesktopMergeRuleCard.undoTargets(page.items)
        XCTAssertEqual(targets.groupIds, ["g1"])
        XCTAssertEqual(targets.ruleIds, ["r3"])
    }

    // MARK: Renders

    func testProfileShowsAliasesAndMergedPeopleWithoutTechnicalScores() async throws {
        let record = try decode(PersonDetail.self, personJSON)
        var document = DesktopPersonDocument(id: "doc-1", title: "Q4 budget review", sourceId: "mail-1", roles: ["from"])
        document.others = [DesktopDocumentPeopleSummary.Person(personId: "p2", canonicalName: "David Lin", isSelf: false)]
        document.peopleTotal = 3
        let annotation = Annotation(id: "n1", claimType: "fact", claimText: "Maya Reeves leads the planning group.", evidenceDocId: "doc-1",
                                    evidenceQuote: nil, confidence: 0.8, createdAt: "2026-12-01T10:10:00Z")
        let model = DesktopPersonModel(person: record, documents: [document], rules: try rules(), annotations: [annotation])
        try await render(DesktopPersonView(selection: DesktopPersonSelection(id: "p1", name: "Maya Reeves"), model: model),
                         "person-page-full") { root in
            for identifier in ["person-merge", "person-more", "person-annotations", "person-alias-a3", "person-merged-from",
                               "person-merged-from-p9", "person-rules", "person-rule-r1", "person-rule-remove-r2",
                               "person-documents", "person-document-doc-1", "person-origin"] {
                XCTAssertNotNil(try? DesktopAccessibilityDriver.element(identifier, in: root), "\(identifier) is shown")
            }
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Interaction", in: root))
            for text in ["Maya Reeves leads the planning group.", "U0EXAMPLE", "M. Reeves", "Remove", "Veto", "Aliases", "+2"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(text, in: root), "\(text) is shown")
            }
        }
    }

    func testWrappedAliasesReserveTheirFullHeightBeforeTheNextRow() async throws {
        let json = personJSON
            .replacingOccurrences(of: "maya@example.com", with: "maya.reeves.product.planning.archive.notifications@example.org")
            .replacingOccurrences(of: "U0EXAMPLE", with: String(repeating: "sample-id-", count: 7))
        let model = DesktopPersonModel(person: try decode(PersonDetail.self, json))
        let page = DesktopPersonView(selection: DesktopPersonSelection(id: "p1", name: "Maya Reeves"), model: model)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { page }.environment(DesktopStore.preview()),
            name: "person-wrapped-aliases", size: CGSize(width: 620, height: 780)
        ) { root in
            let first = try DesktopAccessibilityDriver.element("person-alias-a1", in: root).accessibilityFrame()
            let short = try DesktopAccessibilityDriver.element("person-alias-a2", in: root).accessibilityFrame()
            let next = try DesktopAccessibilityDriver.element("person-alias-a3", in: root).accessibilityFrame()
            XCTAssertGreaterThan(short.height, 0)
            XCTAssertGreaterThan(first.height, short.height)
            XCTAssertGreaterThan(next.height, short.height)
            XCTAssertLessThan(next.maxY, first.minY, "The next row sits below the full multiline chip in screen coordinates")
        }
    }

    func testAMergedIdentityPointsToItsPersonAndTheDecisionsBehindIt() async throws {
        let person = PersonDetail(id: "p9", canonicalName: "M. Reeves", source: "extracted", isSelf: false, firstSeen: nil, lastSeen: nil,
                                  aliases: [], aliasesOwn: nil, inboundCount: 3, outboundCount: 1, interactionScore: nil,
                                  interactionScoreRecent: nil, inboundScoreRecent: nil, outboundScoreRecent: nil,
                                  mergedInto: "p1", mergedIntoCanonicalName: "Maya Reeves")
        let model = DesktopPersonModel(person: person, rules: [try rules()[0]])
        try await render(DesktopPersonView(selection: DesktopPersonSelection(id: "p9", name: "M. Reeves"), model: model),
                         "person-page-merged") { root in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("person-merged-into", in: root))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("person-merged-into-open", in: root))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("person-rule-remove-r1", in: root))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("person-merge", in: root), "A merged identity is merged from its person")
            XCTAssertNil(try? DesktopAccessibilityDriver.element("person-rules", in: root), "Its decisions show once, in the banner")
        }
    }

    func testPossibleDuplicatesAndMergeDecisionsRender() async throws {
        let people = try decode([MergeRulePerson].self, """
        [{"id":"p1","canonicalName":"Maya Reeves","aliases":[{"aliasType":"email","alias":"maya@example.com"}],"sourceIds":["mail-1"]},
         {"id":"p9","canonicalName":"M. Reeves","aliases":[{"aliasType":"email","alias":"m.reeves@example.org"}],"sourceIds":["mail-2"]}]
        """)
        let judgement = DesktopMergeJudgement(lane: "unsure", verdict: "pass", score: 2.41, threshold: 3, enforced: false,
                                              createdAt: nil)
        let note = DesktopMergeSuggestion(candidate: MergeCandidate(id: "c1"), verdict: "unsure", reason: "Different employers.",
                                          judgement: judgement)
        let cluster = DesktopMergeCluster(id: "k1", candidateIds: ["c1"], people: people, notes: [note])
        try await render(DesktopMergeCandidatesView(model: DesktopMergeCandidatesModel(clusters: [cluster], loaded: true)),
                         "merge-candidates") { root in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("merge-candidate-merge-k1", in: root))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("merge-candidate-dismiss-k1", in: root))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("merge-candidates-rules", in: root))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Different employers.", in: root))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis isn’t sure and leaves this to you.", in: root))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("0 of 2 ticked", in: root))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("merge-candidate-technical-c1", in: root))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("2.41", in: root))
        }

        struct Page: Decodable { let items: [DesktopMergeRuleCard] }
        let cards = try decode(Page.self, """
        {"items":[{"key":"p1","name":"Maya Reeves","canonicalEmail":"maya@example.com","sourceIds":["mail-1"],"kinds":["user"],
                   "ruleIds":["r1"],"groupIds":[],"latest":"2026-12-01T10:00:00Z",
                   "sources":[{"ruleId":"r1","alias":"m.reeves@example.org","aliasType":"email","sourceIds":["mail-2"]}]}]}
        """).items
        try await render(DesktopMergeRulesView(model: DesktopMergeRulesModel(cards: cards, loaded: true)), "merge-rules") { root in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("merge-rule-card-p1", in: root))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("merge-rule-undo-p1", in: root))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("1 merge", in: root))
        }
    }
}
