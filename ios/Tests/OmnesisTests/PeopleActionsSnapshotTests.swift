// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

// swiftlint:disable multiline_arguments

/// Renders what the owner can change about the people graph.
extension PreviewSnapshotTests {
    private static let judged = MergeJudgement(
        id: "d1",
        lane: "merge",
        score: 0.94,
        threshold: 0.9,
        enforced: true,
        createdAt: 1_780_000_000_000
    )

    private func panel(@ViewBuilder _ content: () -> some View) -> some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.lg) { content() }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(Theme.Spacing.lg)
            }
            .background(Theme.bgPrimary.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
        }
        .environment(AppStore.preview())
    }

    private func page(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        NavigationStack {
            content()
                .background(Theme.bgPrimary.ignoresSafeArea())
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
        }
        .environment(AppStore.preview())
    }

    func testPagesThatAnotherTryWouldNotChange() {
        for (reason, name) in zip(PageUnavailable.allCases, ["person-gone", "document-gone", "owner-only"]) {
            snapshot(page("Maya Reeves") {
                PageUnavailableView(reason: reason).frame(maxHeight: .infinity)
            }, name: "20u-page-unavailable-\(name)")
        }
    }

    func testPeopleSelfCandidate() {
        let offer = SelfCandidate(email: "maya.reeves@example.com")
        snapshot(panel {
            SelfCandidateBanner(model: SelfCandidateModel(candidate: offer))
            SelfCandidateBanner(model: SelfCandidateModel(candidate: offer, error: GatewayClient.Error.notFound))
            SelfCandidateBanner(model: SelfCandidateModel(savedEmail: offer.email))
        }, name: "20s-people-self-candidate")
    }

    private func picker(_ configure: (inout PersonMergeModel.Picker) -> Void) -> some View {
        var picker = PersonMergeModel.Picker()
        picker.query = "david"
        configure(&picker)
        return PersonMergePickerSheet(
            person: PreviewMocks.personDetail,
            model: PersonMergeModel(personId: "p-alice", picker: picker),
            gateway: nil
        )
        .environment(AppStore.preview())
    }

    func testPersonMergePicker() {
        let found = Array(PreviewMocks.peopleSummaries.prefix(4))
        snapshot(picker { $0.results = found }, name: "21m-merge-picker-results")
        func chosen(_ target: PersonDetail) -> PersonSummary {
            PersonSummary(
                id: target.id, canonicalName: target.canonicalName, source: target.source, isSelf: false,
                aliasCount: target.aliases.count, documentCount: 12, firstSeen: nil, lastSeen: nil, inboundCount: nil,
                outboundCount: nil, interactionScoreRecent: nil, sourceIds: [PreviewMocks.sourceGmail.id]
            )
        }
        let david = PreviewMocks.personDetailWithMerges
        snapshot(picker {
            $0.selected = chosen(david)
            $0.target = david
            $0.reason = "Work email and phone"
        }, name: "21n-merge-picker-confirm")
        let jamie = PersonDetail(
            id: "p-x", canonicalName: "Jamie Lopez", source: "extracted", isSelf: false, firstSeen: nil, lastSeen: nil,
            aliases: [], aliasesOwn: nil, inboundCount: nil, outboundCount: nil, interactionScore: nil,
            interactionScoreRecent: nil, inboundScoreRecent: nil, outboundScoreRecent: nil
        )
        snapshot(picker {
            $0.selected = chosen(jamie)
            $0.target = jamie
            $0.keepTarget = true
            $0.error = GatewayClient.Error.forbidden
        }, name: "21o-merge-picker-weak-refused")
    }

    func testPersonMergeStates() {
        let rules = Array(PreviewMocks.mergeRules.prefix(2))
        snapshot(panel {
            PersonMergeStatus(model: PersonMergeModel(personId: "p", progress: .applying))
            PersonMergeStatus(model: PersonMergeModel(personId: "p", notice: .stillApplying))
            PersonMergeStatus(model: PersonMergeModel(personId: "p", notice: .deleteFailed(GatewayClient.Error.forbidden)))
            PersonMergeRules(rules: rules, dormant: false, enabled: true, onDelete: { _ in })
            PersonMergeRules(rules: Array(rules.prefix(1)), dormant: true, enabled: false, onDelete: { _ in })
        }, name: "21p-person-merge-states", size: CGSize(width: 393, height: 1000))
    }

    func testPersonDocumentsFiltered() throws {
        func document(_ id: String, _ title: String, _ sourceId: String) throws -> DocumentDetail {
            try JSONDecoder().decode(DocumentDetail.self, from: Data("""
            {"id":"\(id)","provider_id":"p","source_id":"\(sourceId)","external_id":"\(id)","title":"\(title)","content":"",
             "content_hash":"h","metadata":"{\\"documentType\\":\\"email\\"}","source_created_at":"2026-01-01T12:00:00Z"}
            """.utf8))
        }
        let docs = PreviewMocks.personDocuments
        let previews = try [
            docs[0].id: document(docs[0].id, "Q4 budget review", PreviewMocks.sourceGmail.id),
            docs[1].id: document(docs[1].id, "Re: vendor evaluation", PreviewMocks.sourceAppleNotes.id),
            docs[2].id: document(docs[2].id, "Studio Northstar contract", PreviewMocks.sourceWhatsApp.id),
        ]
        func section(_ filter: PersonDocumentFilter) -> some View {
            PersonDocumentsSection(
                docs: docs,
                previews: previews,
                missingPreviews: [],
                paging: CursorPagingState(),
                loading: false,
                onLoadMore: {},
                filter: filter
            )
        }
        snapshot(panel {
            PersonInteractionCard(person: PreviewMocks.personDetail)
            section(PersonDocumentFilter())
            section(PersonDocumentFilter(hiddenRoles: ["sender"]))
            section(PersonDocumentFilter(hiddenSources: Set(previews.values.map(\.sourceId))))
        }, name: "21q-person-documents-filtered", size: CGSize(width: 393, height: 1200))
    }

    func testMergeRulesSelection() throws {
        func group(_ key: String, _ name: String, _ judgement: String) -> String {
            """
            {"key":"\(key)","person":{"id":"p-\(key)","canonicalName":"\(name)"},"name":"\(name)","canonicalEmail":"\(key)@example.com",
             "sourceIds":[],"kinds":["user"],"ruleIds":["r-\(key)"],"groupIds":[],"latest":null,"sources":[{"ruleId":"r-\(key)",
             "alias":"+1 (555) 010-0143","aliasType":"phone","name":"\(name) (mobile)","sourceIds":[],
             "reason":"Shared phone number"\(judgement)}]}
            """
        }
        let judgement = #","judgement":{"id":"d1","lane":"merge","score":0.94,"threshold":0.9,"enforced":true}"#
        let json = "[\(group("maya", "Maya Reeves", judgement)),\(group("jamie", "Jamie Lopez", ""))]"
        let identities = try JSONDecoder().decode([MergeRuleGroup].self, from: Data(json.utf8)).map(MergeIdentity.init)
        func list(selected: Set<String> = [], undoError: String? = nil) -> some View {
            page("Merged people") {
                MergedPeopleList(
                    identities: identities,
                    query: .constant(""),
                    filter: .constant(.all),
                    selected: selected,
                    undoError: undoError
                )
            }
        }
        snapshot(list(selected: [identities[0].id]), name: "29s-merge-rules-selected")
        snapshot(list(undoError: "This device isn’t allowed to do that."), name: "29t-merge-rules-undo-failed")
        snapshot(
            page("Merged person") { MergedPersonView(identity: identities[0], failure: "This device isn’t allowed to do that.") },
            name: "29u-merged-person"
        )
    }

    private static func side(_ id: String, _ name: String, _ type: String, _ alias: String) -> [MergeRulePerson] {
        [MergeRulePerson(id: id, canonicalName: name, aliases: [MergeRuleSide(aliasType: type, alias: alias)])]
    }

    private static let suggestions = MergeCandidatesPage(
        items: [
            MergeCandidate(
                id: "c1", clusterId: "c1",
                resolvedSideA: side("p1", "Maya Reeves", "email", "maya.reeves@example.com"),
                resolvedSideB: side("p2", "Maya (mobile)", "phone", "+1 (555) 010-0143"),
                adjudicationVerdict: "unsure",
                adjudicationReason: "The two share a first name and a project, but never an address."
            ),
            MergeCandidate(
                id: "c2", clusterId: "c2",
                resolvedSideA: side("p3", "Jamie Lopez", "email", "jamie.lopez@example.com"),
                resolvedSideB: side("p4", "J. Lopez", "email", "j.lopez@example.org"),
                judgement: MergeJudgement(id: "d2", lane: "merge", score: 3.1, threshold: 3, enforced: false)
            ),
            MergeCandidate(
                id: "c3", clusterId: "c3",
                resolvedSideA: side("p5", "David Lin", "email", "david.lin@example.com"),
                resolvedSideB: side("p6", "D. Lin", "phone", "+1 (555) 010-0166"),
                judgement: MergeJudgement(id: "d3", lane: "unavailable", threshold: 3)
            ),
            MergeCandidate(
                id: "c4", clusterId: "c4",
                resolvedSideA: side("p7", "Sarah Mendez", "email", "sarah.mendez@example.com"),
                resolvedSideB: side("p8", "Sarah M.", "email", "sarah@example.org")
            ),
        ],
        counts: MergeCandidateCounts(pending: 4, accepted: 0, denied: 0)
    )

    private func candidates(
        settled: [SettledSuggestion] = [],
        failures: [String: String] = [:],
        status: MergeCandidateStatus = .pending
    )
        -> some View {
        page("Possible duplicates") {
            MergeCandidatesList(
                page: Self.suggestions,
                status: .constant(status),
                query: .constant(""),
                settled: settled,
                failures: failures
            )
        }
    }

    func testMergeCandidateOpinions() {
        snapshot(candidates(), name: "30s-merge-candidates-opinions", size: CGSize(width: 393, height: 1650))
        snapshot(candidates(status: .denied), name: "30v-merge-candidates-dismissed")
        snapshot(
            candidates().environment(\.dynamicTypeSize, .accessibility2),
            name: "30w-merge-candidates-large-text", size: CGSize(width: 393, height: 2600)
        )
        snapshot(candidates().preferredColorScheme(.light), name: "30x-merge-candidates-light", size: CGSize(width: 393, height: 1650))
    }

    func testMergeCandidateOutcomesStandWhereTheSuggestionStood() {
        snapshot(
            candidates(
                settled: [SettledSuggestion(id: "c1", position: 0, text: "Merged 2 people. You can undo this in Merged people.")],
                failures: ["c2": "This device isn’t allowed to do that."]
            ),
            name: "30u-merge-candidates-outcomes"
        )
    }

    func testMergeDecision() throws {
        let whole = try JSONDecoder().decode(MergeDecisionInspection.self, from: Data("""
        {"input":{"availability":"available",
          "request":{"state":"Side A: Maya Reeves, maya.reeves@example.com. Side B: Maya (mobile), +1 (555) 010-0143.",
            "questions":{
              "individuals":{"instructions":"Is each side one human being?",
                "criteria":["At least one side is not a person: a room, a list or a team mailbox.",
                "Both sides are people."]},
              "samePerson":{"instructions":"Do both sides describe the same human being?",
                "criteria":["Different people.","Cannot tell from this evidence.","The same person: one individual, two addresses."]}}},
          "response":{"model":"example-judge","answers":{
            "individuals":{"type":"score","score":0.98,"probabilities":{"0":0.02,"1":0.98}},
            "samePerson":{"type":"score","score":1.9,"confidence":0.8,
              "explanation":"Both were invited to the same rehearsal.","probabilities":{"0":0.02,"1":0.06,"2":0.92}}}}}}
        """.utf8))
        func judged(_ record: MergeJudgementDetails.Record) -> some View {
            Form {
                Section {
                    MergeJudgementDetails(judgement: Self.judged, record: record)
                }
                .groupedRows()
            }
            .groupedPage()
            .environment(AppStore.preview())
        }
        snapshot(judged(.loaded(whole)), name: "30t-merge-decision", size: CGSize(width: 393, height: 780))
        snapshot(judged(.missing), name: "30t-merge-decision-missing", size: CGSize(width: 393, height: 500))
        snapshot(
            judged(.loaded(whole)).environment(\.dynamicTypeSize, .accessibility2),
            name: "30t-merge-decision-large-text", size: CGSize(width: 393, height: 1700)
        )
    }
}

// swiftlint:enable multiline_arguments
