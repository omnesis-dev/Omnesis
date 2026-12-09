// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

final class DesktopGrantDraftTests: XCTestCase {
    private let known = ["mail:a", "notes:b", "files:c"]

    func testAllowAllAllowsEveryCurrentSourceAndKeepsTheFutureChoice() {
        let picked = AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a"])
        XCTAssertEqual(picked.allowingAll(known: known), AccessSourceBoundary(mode: .allowlist, sourceIds: known.sorted()))
        let future = AccessSourceBoundary(mode: .denylist, sourceIds: ["notes:b"])
        XCTAssertEqual(future.allowingAll(known: known), AccessSourceBoundary(mode: .denylist, sourceIds: []))
        XCTAssertTrue(future.allowingAll(known: known).allowsFutureSources)
    }

    func testBlockAllKeepsSourcesAddedLaterBlocked() {
        let blocked = AccessSourceBoundary.blockingAll
        XCTAssertEqual(blocked, AccessSourceBoundary(mode: .allowlist, sourceIds: []))
        XCTAssertFalse(blocked.allowsFutureSources)
        XCTAssertFalse(known.contains(where: blocked.allows))
    }

    func testBlockingOneSourceUnderAllRecordsTheException() {
        let all = AccessSourceBoundary(mode: .all, sourceIds: [])
        let one = all.allowing("notes:b", false)
        XCTAssertEqual(one, AccessSourceBoundary(mode: .denylist, sourceIds: ["notes:b"]))
        XCTAssertTrue(one.allows("mail:a"))
        XCTAssertTrue(one.allowsFutureSources)
    }

    func testFutureChoiceKeepsEveryCurrentDecision() {
        let picked = AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a"])
        let later = picked.allowingFutureSources(true, known: known)
        XCTAssertEqual(later, AccessSourceBoundary(mode: .denylist, sourceIds: ["files:c", "notes:b"]))
        XCTAssertEqual(later.allowingFutureSources(false, known: known), picked)
        let everything = AccessSourceBoundary(mode: .allowlist, sourceIds: known).allowingFutureSources(true, known: known)
        XCTAssertEqual(everything, AccessSourceBoundary(mode: .all, sourceIds: []))
    }

    func testRulesRoundTripThroughTheDraft() {
        let rules: [AccessGrantRule] = [
            .answer(sources: AccessSourceBoundary(mode: .all, sourceIds: []), release: .reviewed(policyFamilyId: "p1"), watches: .ask),
            .direct(sources: AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a"])),
            .notes,
        ]
        XCTAssertEqual(DesktopGrantDraft(rules: rules, fallbackPolicyFamilyId: "p0").rules, rules)
    }

    private func filter(_ sourceId: String, capability: String) throws -> ScopePolicy {
        let json = """
        {"sourceId":"\(sourceId)","audience":{"accessLevel":"level-1","capability":"\(capability)"},
         "rules":[{"match":[{"capability":"membership","id":"team"}],"action":"share"}],"otherwise":"hide"}
        """
        return try JSONDecoder().decode(ScopePolicy.self, from: Data(json.utf8))
    }

    func testSavingKeepsFiltersSetInThePortal() throws {
        let rules: [AccessGrantRule] = try [
            .answer(
                sources: AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a", "notes:b"]),
                release: .reviewed(policyFamilyId: "p1"),
                filterRevision: 3,
                scopePolicies: [filter("mail:a", capability: "answer")]
            ),
            .direct(
                sources: AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a"]),
                filterRevision: 3,
                scopePolicies: [filter("mail:a", capability: "direct")]
            ),
        ]
        let draft = DesktopGrantDraft(rules: rules, fallbackPolicyFamilyId: "p0")
        XCTAssertEqual(draft.rules, rules, "An edit that touches no filter sends every filter back with its revision")
        XCTAssertTrue(draft.hasFilters)
        XCTAssertTrue(draft.filtersMatch, "The same filter written for each capability is one filter")
    }

    func testAnAccountNoLongerSharedSendsNoFilter() throws {
        var draft = try DesktopGrantDraft(
            rules: [.answer(
                sources: AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a", "notes:b"]),
                release: .unreviewed,
                filterRevision: 2,
                scopePolicies: [filter("mail:a", capability: "answer")]
            )],
            fallbackPolicyFamilyId: "p0"
        )
        draft.updateSources(answer: true, together: false) { $0.allowing("mail:a", false) }
        guard case .answer(_, _, _, let revision, let policies) = draft.rules.first else { return XCTFail("Answer is kept") }
        XCTAssertEqual(revision, 2)
        XCTAssertEqual(policies, [])
        XCTAssertFalse(draft.hasFilters)
        draft.updateSources(answer: true, together: false) { $0.allowing("mail:a", true) }
        XCTAssertTrue(draft.hasFilters, "Sharing the account again while editing brings its filter back")
    }

    func testWatchesNeedAnswerWithoutFilters() throws {
        var draft = try DesktopGrantDraft(
            rules: [.answer(
                sources: AccessSourceBoundary(mode: .all, sourceIds: []),
                release: .unreviewed,
                watches: .ask,
                scopePolicies: [filter("mail:a", capability: "answer")]
            )],
            fallbackPolicyFamilyId: "p0"
        )
        XCTAssertEqual(draft.problem(known: known), DesktopGrantDraft.watchesNeedAnswerMessage)
        draft.answer?.watches = .off
        XCTAssertNil(draft.problem(known: known))
    }

    func testDifferentFiltersKeepAskingAndReadingApart() throws {
        let both = AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a"])
        var draft = try DesktopGrantDraft(
            rules: [
                .answer(sources: both, release: .unreviewed, scopePolicies: [filter("mail:a", capability: "answer")]),
                .direct(sources: both),
            ],
            fallbackPolicyFamilyId: "p0"
        )
        XCTAssertFalse(draft.sharesSources, "One list cannot stand for two different filters")
        draft.direct = AccessSourceBoundary(mode: .allowlist, sourceIds: ["notes:b"])
        draft.shareSources()
        XCTAssertEqual(draft.direct, AccessSourceBoundary(mode: .allowlist, sourceIds: ["notes:b"]), "Nothing is merged")
    }

    func testValidationMirrorsThePortal() {
        XCTAssertEqual(DesktopGrantDraft().problem(known: known), DesktopGrantDraft.noCapabilityMessage)
        XCTAssertNil(DesktopGrantDraft(notes: true).problem(known: known))

        var draft = DesktopGrantDraft()
        draft.setAnswer(true, defaultPolicyFamilyId: "p1")
        XCTAssertEqual(draft.problem(known: known), "Choose at least one source for asking.")
        draft.updateSources(answer: true, together: true) { $0.allowing("mail:a", true) }
        XCTAssertNil(draft.problem(known: known))

        draft.answer?.watches = .ask
        XCTAssertEqual(draft.problem(known: known), DesktopGrantDraft.watchesNeedAnswerMessage)
        draft
            .updateSources(answer: true, together: true) { $0.allowingAll(known: self.known).allowingFutureSources(true, known: self.known)
            }
        XCTAssertNil(draft.problem(known: known))

        draft.answer?.policyFamilyId = ""
        XCTAssertEqual(draft.problem(known: known), "Choose a privacy policy for answers, or let answers leave unchecked.")
        draft.answer?.reviewed = false
        XCTAssertNil(draft.problem(known: known))
    }

    func testAskingAndReadingShareOneListUntilSeparated() {
        var draft = DesktopGrantDraft()
        draft.setAnswer(true, defaultPolicyFamilyId: "p1")
        draft.updateSources(answer: true, together: true) { $0.allowing("mail:a", true) }
        draft.setDirect(true)
        XCTAssertEqual(draft.direct, AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a"]), "Reading starts from asking's sources")
        draft.updateSources(answer: false, together: true) { $0.allowing("notes:b", true) }
        XCTAssertTrue(draft.sharesSources)
        XCTAssertEqual(draft.answer?.sources.sourceIds, ["mail:a", "notes:b"])
        draft.updateSources(answer: false, together: false) { $0.allowing("mail:a", false) }
        XCTAssertFalse(draft.sharesSources)
        XCTAssertEqual(draft.answer?.sources.sourceIds, ["mail:a", "notes:b"])
        XCTAssertEqual(draft.direct?.sourceIds, ["notes:b"])
        draft.shareSources()
        XCTAssertTrue(draft.sharesSources)
    }
}

@MainActor
final class DesktopAssistantAccessTests: XCTestCase {
    private static func level(_ id: String, name: String, revision: Int = 3, count: Int = 1) -> AccessLevelSummary {
        AccessLevelSummary(
            id: id,
            name: name,
            revision: revision,
            rules: [.direct(sources: AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a"]))],
            connectionCount: count,
            createdAt: 1,
            updatedAt: 1
        )
    }

    private static func principal(_ id: String, name: String, level: String?, grant: String? = nil) -> String {
        let levelField = level.map { #","levelId":"\#($0)""# } ?? ""
        return #"""
        {"id":"\#(id)","name":"\#(name)","kind":"oauth","revokedAt":null,"grants":[{"id":"\#(grant ?? "g-" + id)","name":"\#(name)",
        "revision":4,"rules":[{"capability":"direct","sources":{"mode":"allowlist","sourceIds":["mail:a"]}}],"credentials":[],
        "expiresAt":null,"revokedAt":null\#(levelField)}]}
        """#
    }

    private static func overviewJSON(principals: [String], levels: String) -> String {
        #"""
        {"principals":[\#(principals.joined(separator: ","))],
        "sources":[{"id":"mail:a","name":"Work mail","available":true},{"id":"notes:b","name":"Notes","available":true}],
        "policyFamilies":[{"id":"p1","name":"Default","revision":"r1"}],"defaultPolicyFamilyId":"p1","levels":\#(levels)}
        """#
    }

    private static let soloLevels = #"""
    [{"id":"l1","name":"Research","revision":3,"rules":[{"capability":"direct","sources":{"mode":"allowlist","sourceIds":["mail:a"]}}],
    "connectionCount":1,"createdAt":1,"updatedAt":1,"devices":[]}]
    """#

    func testUsageCountsIntegrationsOnEachLevel() throws {
        let json = Self.overviewJSON(principals: [], levels: #"""
        [{"id":"l1","name":"Research","revision":3,"rules":[],"connectionCount":0,"createdAt":1,"updatedAt":1,
        "devices":[{"id":"d1","name":"Invented integration","kind":"agent"}]}]
        """#)
        let usage = try JSONDecoder().decode(DesktopAccessUsage.self, from: Data(json.utf8))
        XCTAssertEqual(usage.levelDevices["l1"], 1)
    }

    func testSavingChangesTheLevelWhenNoOtherAssistantSharesIt() throws {
        let overview = try decode(Self.overviewJSON(principals: [Self.principal("a1", name: "Maya", level: "l1")], levels: Self.soloLevels))
        let connection = try XCTUnwrap(DesktopAssistantPermissions.connection("a1", in: overview))
        XCTAssertEqual(connection.sharers, [])
        XCTAssertEqual(
            DesktopAssistantPermissions.plan(connection, appliesToLevel: false, levels: overview.levels),
            .level(id: "l1", expectedRevision: 3)
        )
    }

    func testSavingOnASharedLevelChangesEveryoneOrGivesThisAssistantItsOwnLevel() throws {
        let overview = try decode(Self.overviewJSON(
            principals: [Self.principal("a1", name: "Research", level: "l1"), Self.principal("a2", name: "Jamie", level: "l1")],
            levels: Self.soloLevels
        ))
        let connection = try XCTUnwrap(DesktopAssistantPermissions.connection("a1", in: overview))
        XCTAssertEqual(connection.sharers, ["Jamie"])
        XCTAssertEqual(
            DesktopAssistantPermissions.plan(connection, appliesToLevel: true, levels: overview.levels),
            .level(id: "l1", expectedRevision: 3)
        )
        XCTAssertEqual(
            DesktopAssistantPermissions.plan(connection, appliesToLevel: false, levels: overview.levels),
            .ownLevel(principalId: "a1", expectedGrantRevision: 4, name: "Research 2"),
            "The new level takes the assistant's name, numbered past a level that already has it"
        )
    }

    func testAnAssistantWithoutALevelGetsOneOfItsOwn() throws {
        let overview = try decode(Self.overviewJSON(principals: [Self.principal("a1", name: "Maya", level: nil)], levels: "[]"))
        let connection = try XCTUnwrap(DesktopAssistantPermissions.connection("a1", in: overview))
        XCTAssertEqual(
            DesktopAssistantPermissions.plan(connection, appliesToLevel: true, levels: []),
            .ownLevel(principalId: "a1", expectedGrantRevision: 4, name: "Maya")
        )
    }

    func testOnlyALevelNothingElseUsesIsOfferedForDeletion() throws {
        let model = DesktopAssistantPermissions(principalId: "a1")
        let solo = try decode(Self.overviewJSON(principals: [Self.principal("a1", name: "Maya", level: "l1")], levels: Self.soloLevels))
        model.apply(DesktopAccessUsage(overview: solo, levelDevices: ["l1": 0]))
        XCTAssertEqual(model.levelLeftUnused?.id, "l1")
        model.apply(DesktopAccessUsage(overview: solo, levelDevices: ["l1": 1]))
        XCTAssertNil(model.levelLeftUnused, "An integration still uses it")
        let shared = try decode(Self.overviewJSON(
            principals: [Self.principal("a1", name: "Maya", level: "l1"), Self.principal("a2", name: "Jamie", level: "l1")],
            levels: Self.soloLevels
        ))
        model.apply(DesktopAccessUsage(overview: shared))
        XCTAssertNil(model.levelLeftUnused, "Another assistant still uses it")
    }

    func testLoadingStartsFromTheLevelsRulesWithNothingChanged() throws {
        let model = DesktopAssistantPermissions(principalId: "a1")
        let overview = try decode(Self.overviewJSON(principals: [Self.principal("a1", name: "Maya", level: "l1")], levels: Self.soloLevels))
        model.apply(DesktopAccessUsage(overview: overview))
        XCTAssertEqual(model.draft.direct, AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a"]))
        XCTAssertNil(model.draft.answer)
        XCTAssertFalse(model.hasChanges)
        model.draft.notes = true
        XCTAssertTrue(model.hasChanges)
        XCTAssertEqual(model.sources.map(\.id), ["mail:a", "notes:b"])
    }

    func testFreeLevelNamesIgnoreCase() {
        let levels = [Self.level("l1", name: "maya"), Self.level("l2", name: "Maya 2")]
        XCTAssertEqual(DesktopAssistantPermissions.firstFreeLevelName("Maya", levels: levels), "Maya 3")
        XCTAssertEqual(DesktopAssistantPermissions.firstFreeLevelName("Jamie", levels: levels), "Jamie")
    }

    func testRefusalsAreSaidInPlainWords() {
        let stale = DesktopAssistantPermissions.refusal(
            DesktopAPIError.refusal(status: 409, code: "stale-revision", message: "stale-revision"),
            fallback: "x"
        )
        XCTAssertEqual(stale.errorDescription, "These permissions changed somewhere else. Review them again, then save.")
        let taken = DesktopAssistantPermissions.refusal(
            DesktopAPIError.refusal(status: 409, code: "level-name-taken", message: "level-name-taken"),
            fallback: "x"
        )
        XCTAssertEqual(taken.errorDescription, "Another access level already has this name.")
    }

    func testAnswerModelIsMissingOnlyWithoutAnAgentAssignment() throws {
        let missing = try JSONDecoder().decode(ModelsOverview.self, from: Data(Self.models(assignments: "{}").utf8))
        XCTAssertFalse(DesktopAnswerModelProbe.hasAnswerModel(missing))
        let chosen = try JSONDecoder().decode(
            ModelsOverview.self,
            from: Data(Self.models(assignments: #"{"agent":{"kind":"http","model":"invented-model"}}"#).utf8)
        )
        XCTAssertTrue(DesktopAnswerModelProbe.hasAnswerModel(chosen))
    }

    private static func models(assignments: String) -> String {
        #"""
        {"assignmentDisplays":{},"capabilities":[],"inference":{"backends":{},"assignments":\#(assignments)},
        "catalog":[],"installed":[],"activeDownloads":[],"presets":[],"decisionProviders":[],"modelControls":{},"modelSettings":{}}
        """#
    }

    private func decode(_ json: String) throws -> AccessOverview {
        try JSONDecoder().decode(AccessOverview.self, from: Data(json.utf8))
    }
}
