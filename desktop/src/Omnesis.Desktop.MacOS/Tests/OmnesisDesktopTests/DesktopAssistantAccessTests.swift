// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
import SwiftUI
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
        guard case .answer(_, _, _, _, let revision, let policies) = draft.rules.first else { return XCTFail("Answer is kept") }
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
        draft.copyAnswer(levelId: "level-1")
        XCTAssertTrue(draft.sharesSources)
        XCTAssertEqual(draft.directFilters.policies.first?.audience.capability, "direct")
    }

    func testEquivalentFiltersLinkDespiteDifferentLabelsAndSelectionOrder() throws {
        let both = AccessSourceBoundary(mode: .allowlist, sourceIds: ["mail:a", "notes:b"])
        var answer = try filter("mail:a", capability: "answer")
        let identifiers = [ScopeIdentifier(type: "email", value: "test@example.org"), .init(type: "domain", value: "example.org")]
        answer.rules[0].match.append(.person(label: "Maya", identifiers: identifiers))
        var direct = try filter("mail:a", capability: "direct")
        direct.rules[0].match.insert(.person(label: "Maya Reeves", identifiers: Array(identifiers.reversed())), at: 0)
        var draft = DesktopGrantDraft(rules: [
            .answer(sources: both, release: .unreviewed, scopePolicies: [answer]),
            .direct(sources: .init(mode: .allowlist, sourceIds: ["notes:b", "mail:a"]), scopePolicies: [direct]),
        ], fallbackPolicyFamilyId: "")
        XCTAssertTrue(draft.sharesSources)
        draft.directFilters.policies[0].rules[0].match.removeFirst()
        XCTAssertFalse(draft.sharesSources)
    }

    func testNewAuthoritySendsOnlySharedFiltersAndOwnsTheirAudience() throws {
        let filters = try DesktopGrantDraft.Filters(revision: 4, policies: [
            filter("mail:a", capability: "answer"), filter("notes:b", capability: "answer"),
        ])
        let sources = AccessSourceBoundary(mode: .denylist, sourceIds: ["notes:b"])
        let policies = filters.shared(by: sources, levelId: "new", capability: "direct")
        XCTAssertEqual(policies.map(\.sourceId), ["mail:a"])
        XCTAssertEqual(policies.first?.audience.accessLevel, "new")
        XCTAssertEqual(policies.first?.audience.capability, "direct")
        XCTAssertEqual(filters.policies.first?.audience.accessLevel, "level-1")
    }

    func testRemovingACapabilityRetainsItsFilterFenceAndLegacyUpdatesOmitFilterFields() throws {
        let all = AccessSourceBoundary(mode: .all, sourceIds: [])
        let saved = try DesktopGrantDraft(rules: [
            .direct(sources: all, filterRevision: 6, scopePolicies: [filter("mail:a", capability: "direct")]), .notes,
        ], fallbackPolicyFamilyId: "")
        let notes = DesktopGrantDraft(notes: true)
        let removal = try notes.updateBody(levelId: "level-1", revision: 7, saved: saved)
        XCTAssertEqual(removal["expectedFilterRevisions"] as? [String: Int], ["direct": 6])
        let legacy = try notes.updateBody(levelId: "legacy", revision: 2, saved: DesktopGrantDraft(direct: all))
        XCTAssertNil(legacy["expectedFilterRevisions"])
    }

    func testApprovalsFromTheAgentsAppAreSentOnlyOnceChosen() throws {
        let saved = DesktopGrantDraft(rules: [
            .answer(sources: AccessSourceBoundary(mode: .all, sourceIds: []), release: .unreviewed),
        ], fallbackPolicyFamilyId: "")
        var draft = saved
        let choices: [AccessAgentAppApprovals?] = [
            nil, .init(show: .link), .init(cards: false), .init(cards: false, terminal: true), .init(terminal: true, show: .link), .init(),
        ]
        for choice in choices {
            draft.answer?.agentAppApprovals = choice
            let body = try draft.updateBody(levelId: "level-1", revision: 3, saved: saved)
            let rule = try XCTUnwrap((body["rules"] as? [[String: Any]])?.first)
            XCTAssertEqual(
                rule["agentAppApprovals"] as? NSDictionary,
                choice.map { ["cards": $0.cards, "terminal": $0.terminal, "show": $0.show.rawValue] }
            )
            let response = try JSONDecoder().decode(AccessGrantRule.self, from: JSONSerialization.data(withJSONObject: rule))
            let reloaded = DesktopGrantDraft(rules: [response], fallbackPolicyFamilyId: "")
            XCTAssertEqual(reloaded.answer?.agentAppApprovals, choice)
        }
    }

    func testRemovingWatchesIsExplicitWhenAddingAFilter() throws {
        let all = AccessSourceBoundary(mode: .all, sourceIds: [])
        let saved = DesktopGrantDraft(rules: [
            .answer(sources: all, release: .unreviewed, watches: .ask),
        ], fallbackPolicyFamilyId: "")
        var draft = saved
        draft.answer?.watches = .off
        draft.answer?.filters.policies = try [filter("mail:a", capability: "answer")]
        let body = try draft.updateBody(levelId: "level-1", revision: 3, saved: saved)
        XCTAssertEqual(body["expectedFilterRevisions"] as? [String: Int], ["answer": 0])
        let rule = try XCTUnwrap((body["rules"] as? [[String: Any]])?.first)
        XCTAssertEqual(rule["watches"] as? String, "off")
        XCTAssertEqual(rule["filterRevision"] as? Int, 0)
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
        draft.copyAnswer(levelId: "new")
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

    func testADeviceSharingTheLevelIsIncludedInTheScope() throws {
        let overview = try decode(Self.overviewJSON(
            principals: [Self.principal("a1", name: "Maya", level: "l1")],
            levels: #"""
            [{"id":"l1","name":"Research","revision":3,"rules":[{"capability":"answer",
            "sources":{"mode":"all","sourceIds":[]},"release":{"mode":"unreviewed"}}],
            "connectionCount":1,"createdAt":1,"updatedAt":1,"devices":[{"id":"d1","name":"Test integration","kind":"agent"}]}]
            """#
        ))
        let connection = try XCTUnwrap(DesktopAssistantPermissions.connection("a1", in: overview))
        XCTAssertEqual(connection.sharers, ["Test integration"])
        let grouped = DesktopAccessGroups(levels: overview.levels, entries: DesktopAssistantEntry.entries(overview))
        XCTAssertFalse(try XCTUnwrap(grouped.groups.first).canDelete)
    }

    func testAnUnlistedLiveGrantStillMakesTheLevelShared() throws {
        let overview = try decode(Self.overviewJSON(
            principals: [Self.principal("a1", name: "Maya", level: "l1")],
            levels: Self.soloLevels.replacingOccurrences(of: #""connectionCount":1"#, with: #""connectionCount":2"#)
        ))
        let connection = try XCTUnwrap(DesktopAssistantPermissions.connection("a1", in: overview))
        XCTAssertEqual(connection.sharers, ["one other connection"])
    }

    func testLevelsGroupConnectionsByIDAndKeepUnlistedAndUnusedLevelsVisible() throws {
        let overview = try decode(Self.overviewJSON(
            principals: [
                Self.principal("a1", name: "Research", level: "l1"), Self.principal("a2", name: "Jamie", level: "l1"),
                Self.principal("a3", name: "Other", level: nil), Self.principal("a4", name: "Legacy", level: "missing")
            ],
            levels: String(Self.soloLevels.dropLast()) + #",{"id":"l2","name":"Unused","revision":1,"rules":[],"connectionCount":0,"createdAt":1,"updatedAt":1}]"#
        ))
        let grouped = DesktopAccessGroups(levels: overview.levels, entries: DesktopAssistantEntry.entries(overview))
        XCTAssertEqual(grouped.groups.map(\.id), ["l1", "l2"])
        XCTAssertEqual(grouped.groups.first?.connections.map(\.principalId), ["a2", "a1"])
        XCTAssertEqual(grouped.groups.map(\.canDelete), [false, true])
        XCTAssertEqual(grouped.others.map(\.principalId), ["a4", "a3"])
        let connection = try XCTUnwrap(DesktopAssistantPermissions.connection("a1", in: overview))
        XCTAssertEqual(connection.sharers, ["Jamie"])
        XCTAssertEqual(DesktopAssistantPermissions.firstFreeLevelName(connection.principal.name, levels: overview.levels), "Research 2")
        let stale = DesktopAssistantPermissions(principalId: "a1", grantId: "replaced")
        stale.apply(DesktopAccessUsage(overview: overview))
        XCTAssertNil(stale.connection)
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

    private static func filteredOverview(enabled: Bool) -> String {
        let levels = #"""
        [{"id":"l1","name":"Research","revision":3,"rules":[
        {"capability":"answer","sources":{"mode":"allowlist","sourceIds":[]},
        "scopeSources":{"mode":"allowlist","sourceIds":["mail:a"]},"release":{"mode":"unreviewed"},
        "filterRevision":4,"scopePolicies":[{"sourceId":"mail:a","audience":{"accessLevel":"l1","capability":"answer"},
        "rules":[{"action":"hide","match":[{"capability":"membership","field":"group","id":"team"}]}],"otherwise":"share"}]}],
        "connectionCount":2,"createdAt":1,"updatedAt":1}]
        """#
        let overview = overviewJSON(principals: [
            principal("a1", name: "Maya", level: "l1"), principal("a2", name: "Jamie", level: "l1"),
        ], levels: levels)
        return overview.replacingOccurrences(of: #""principals":"#, with: #""sourceFilters":{"enabled":\#(enabled)},"principals":"#)
    }

    func testLinkedFiltersFollowAnswerAndSeparateDirectChoicesCanBeRestored() throws {
        let model = DesktopAssistantPermissions(principalId: "a1")
        model.apply(DesktopAccessUsage(overview: try decode(Self.filteredOverview(enabled: true))))
        model.setDirect(true)
        XCTAssertTrue(model.draft.sharesSources)
        let direct = try XCTUnwrap(model.policy(sourceId: "mail:a", answer: false))
        XCTAssertEqual(direct.audience.capability, "direct")
        XCTAssertNil(model.draft.directFilters.revision)
        model.separateSources = true
        model.setPolicy(nil, sourceId: "mail:a", answer: false)
        XCTAssertNotNil(model.policy(sourceId: "mail:a", answer: true))
        model.separateSources = false
        XCTAssertEqual(model.policy(sourceId: "mail:a", answer: false), direct)
        model.separateSources = true
        XCTAssertNil(model.policy(sourceId: "mail:a", answer: false))
        model.setAnswer(false)
        model.setAnswer(true)
        XCTAssertEqual(model.draft.answer?.filters.revision, 4)
        model.revert()
        XCTAssertFalse(model.hasChanges)
        model.setDirect(true)
        model.setPolicy(nil, sourceId: "mail:a", answer: true)
        XCTAssertFalse(model.draft.hasFilters)
    }

    func testReadOnlySavedFilterCannotBeChangedOrSilentlyCopiedAsFullAccess() throws {
        let model = DesktopAssistantPermissions(principalId: "a1")
        model.apply(DesktopAccessUsage(overview: try decode(Self.filteredOverview(enabled: false))))
        XCTAssertFalse(model.canSetSource("mail:a", allowed: false, answer: true))
        model.updateSources(answer: true) { _ in .blockingAll }
        model.setPolicy(nil, sourceId: "mail:a", answer: true)
        XCTAssertFalse(model.hasChanges)
        XCTAssertTrue(model.draft.hasFilters)
        model.setDirect(true)
        XCTAssertTrue(model.separateSources)
        XCTAssertFalse(model.canShareSources)
        XCTAssertEqual(model.draft.direct, AccessSourceBoundary.none)
        XCTAssertNotNil(model.problem)
    }

    func testAllowAllNeverRevivesADisconnectedFilteredAccount() throws {
        let json = Self.filteredOverview(enabled: true).replacingOccurrences(
            of: #""id":"mail:a","name":"Work mail","available":true"#,
            with: #""id":"mail:a","name":"Work mail","available":false"#
        )
        let model = DesktopAssistantPermissions(principalId: "a1")
        model.apply(DesktopAccessUsage(overview: try decode(json)))
        XCTAssertTrue(model.sources.contains { $0.id == "mail:a" && !$0.available })
        model.updateSources(answer: true) { _ in .blockingAll }
        model.updateSources(answer: true) { $0.allowingAll(known: model.knownSourceIds) }
        XCTAssertEqual(model.draft.answer?.sources.sourceIds, ["notes:b"])
        XCTAssertFalse(model.draft.hasFilters)
    }

    func testMovingOneConnectionDoesNotEditRulesAndEditingTheCopyUsesItsOwnRevision() async throws {
        let overview = Self.filteredOverview(enabled: true)
        let fixture = try PortalFixture { request in
            switch request.url?.path {
            case "/portal/api/login": .login(cookie: "s1", csrf: "t1")
            case "/admin/access": .json(overview)
            case "/admin/access/connections/a1/level", "/admin/access/levels/copy": .json("{}")
            default: .status(404)
            }
        }
        defer { fixture.cleanup() }
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        let connection = DesktopAssistantPermissions(principalId: "a1", grantId: "g-a1")
        await connection.load(context: context)
        try await connection.move(to: .new(name: "Personal"), context: context)
        XCTAssertFalse(fixture.requests.contains { $0.httpMethod == "PATCH" })
        let move = try XCTUnwrap(fixture.requests.first { $0.httpMethod == "PUT" })
        XCTAssertEqual(move.url?.path, "/admin/access/connections/a1/level")
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(PortalFixture.body(move))) as? [String: Any])
        XCTAssertEqual(sent["expectedGrantRevision"] as? Int, 4)
        XCTAssertEqual(sent["newLevel"] as? [String: String], ["name": "Personal"])
        let copied = try decode(overview.replacingOccurrences(of: "l1", with: "copy")
            .replacingOccurrences(of: #""revision":3"#, with: #""revision":1"#)
            .replacingOccurrences(of: #""filterRevision":4"#, with: #""filterRevision":1"#))
        let model = DesktopAssistantPermissions(level: try XCTUnwrap(copied.levels.first), overview: copied)
        var policy = try XCTUnwrap(model.policy(sourceId: "mail:a", answer: true))
        policy.rules[0].match.append(.membership(field: "group", id: "project"))
        model.setPolicy(policy, sourceId: "mail:a", answer: true)
        try await model.saveLevel(name: "Personal", context: context)
        let patch = try XCTUnwrap(fixture.requests.first { $0.httpMethod == "PATCH" })
        XCTAssertEqual(patch.url?.path, "/admin/access/levels/copy")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(PortalFixture.body(patch))) as? [String: Any])
        XCTAssertEqual(body["expectedRevision"] as? Int, 1)
        XCTAssertEqual(body["expectedFilterRevisions"] as? [String: Int], ["answer": 1])
        let rule = try XCTUnwrap((body["rules"] as? [[String: Any]])?.first)
        XCTAssertEqual(rule["filterRevision"] as? Int, 1)
        let saved = try XCTUnwrap((rule["scopePolicies"] as? [[String: Any]])?.first)
        XCTAssertEqual(saved["audience"] as? [String: String], ["accessLevel": "copy", "capability": "answer"])
        let decoded = try JSONDecoder().decode(ScopePolicy.self, from: JSONSerialization.data(withJSONObject: saved))
        XCTAssertEqual(decoded.rules, policy.rules)
    }

    func testCreatingStandaloneLevelSendsSelectedFilterWithoutAnAssistant() async throws {
        let overview = try JSONDecoder().decode(AccessOverview.self, from: Data(Self.filteredOverview(enabled: true).utf8))
        let model = DesktopAssistantPermissions(level: nil, overview: overview)
        model.draft.answer?.agentAppApprovals = .init(cards: false)
        model.updateSources(answer: true) { $0.allowing("mail:a", true) }
        var policy = ScopePolicy.empty(sourceId: "mail:a", levelId: "new", capability: "answer")
        policy.rules[0].match = [.membership(field: "group", id: "project")]
        model.setPolicy(policy, sourceId: "mail:a", answer: true)
        let fixture = try PortalFixture { request in
            switch request.url?.path {
            case "/portal/api/login": .login(cookie: "s1", csrf: "t1")
            case "/admin/access/levels": .json("{}")
            default: .status(404)
            }
        }
        defer { fixture.cleanup() }
        try await model.saveLevel(name: " Private projects ", context: DesktopAPIContext(api: fixture.api, id: 1))
        let post = try XCTUnwrap(fixture.requests.first { $0.url?.path == "/admin/access/levels" })
        XCTAssertEqual(post.httpMethod, "POST")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(PortalFixture.body(post))) as? [String: Any])
        XCTAssertEqual(body["name"] as? String, "Private projects")
        let rule = try XCTUnwrap((body["rules"] as? [[String: Any]])?.first)
        XCTAssertEqual(rule["agentAppApprovals"] as? NSDictionary, ["cards": false, "terminal": false, "show": "answer"])
        XCTAssertEqual(rule["filterRevision"] as? Int, 0)
        let policies = try JSONSerialization.data(withJSONObject: XCTUnwrap(rule["scopePolicies"]))
        XCTAssertEqual(try JSONDecoder().decode([ScopePolicy].self, from: policies), [policy])
    }

    func testWhatToShowIsOfferedOnlyWhileTheAgentsAppMayAsk() async throws {
        let states: [(String, AccessAgentAppApprovals?, Bool)] = [
            ("default", nil, true), ("off", .init(cards: false), false), ("both-link", .init(terminal: true, show: .link), true),
        ]
        for (name, choice, offered) in states {
            try await DesktopSnapshotRenderer.render(
                DesktopRowGroup { DesktopAssistantApprovalPicker(choice: .constant(choice)) }.padding(24),
                name: "assistant-approvals-\(name)", size: CGSize(width: 640, height: 360)
            ) { hosting in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Cards in chat apps", in: hosting))
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Questions in the terminal", in: hosting))
                XCTAssertEqual(try DesktopAccessibilityDriver.contains("What to show", in: hosting), offered)
            }
        }
    }

    func testNewLevelPlacesPolicyMenuOnTheTrailingSide() async throws {
        let overview = try JSONDecoder().decode(AccessOverview.self, from: Data(Self.filteredOverview(enabled: true).utf8))
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        let selection = DesktopLevelSelection(level: nil, overview: overview)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopLevelEditor(selection: selection, context: nil, reload: {}) }.environment(store),
            name: "access-level-new", size: CGSize(width: 820, height: 720)
        ) { hosting in
            let window = try XCTUnwrap(hosting.window)
            let viewport = window.convertToScreen(hosting.convert(hosting.bounds, to: nil))
            let picker = try DesktopAccessibilityDriver.element("privacy-policy-picker", in: hosting).accessibilityFrame()
            XCTAssertTrue(viewport.contains(picker))
            XCTAssertGreaterThan(picker.midX, viewport.midX)
        }
    }

    func testDefaultPolicyLabelOnlyAddsInformationToNamedPolicies() {
        let builtIn = AccessPolicyFamilySummary(id: "p1", name: "Default policy", revision: "r1")
        XCTAssertEqual(DesktopPrivacyPolicyPicker.label(builtIn, defaultId: "p1"), "Default policy")
        let standard = AccessPolicyFamilySummary(id: "p1", name: "Default", revision: "r1")
        let named = AccessPolicyFamilySummary(id: "p2", name: "Research", revision: "r1")
        XCTAssertEqual(DesktopPrivacyPolicyPicker.label(standard, defaultId: "p1"), "Default")
        XCTAssertEqual(DesktopPrivacyPolicyPicker.label(named, defaultId: "p2"), "Research (default)")
        XCTAssertEqual(DesktopPrivacyPolicyPicker.label(named, defaultId: "p1"), "Research")
        XCTAssertEqual(DesktopPrivacyPolicyPicker.label(named, defaultId: nil), "Research")
    }

    func testConnectionDetailsSeparateMovingOneConnectionFromEditingSharedAccess() async throws {
        let overview = try decode(Self.filteredOverview(enabled: true))
        let model = DesktopAssistantPermissions(principalId: "a1", grantId: "g-a1")
        model.apply(DesktopAccessUsage(overview: overview))
        var moving = false
        var editing: String?
        let view = DesktopConnectionDetails(
            connection: try XCTUnwrap(model.connection), overview: overview, draft: model.original,
            move: { moving = true }, edit: { editing = $0.id }
        ).environment(DesktopStore(startRuntime: false, monitorPrerequisites: false))
        try await DesktopSnapshotRenderer.render(view, name: "assistant-connection", size: CGSize(width: 580, height: 480)) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Jamie", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Who gets this change", in: hosting))
            moving = false
            editing = nil
            try DesktopAccessibilityDriver.press("assistant-access-move", in: hosting)
            XCTAssertTrue(moving)
            XCTAssertNil(editing)
            try DesktopAccessibilityDriver.press("assistant-edit-level", in: hosting)
            XCTAssertEqual(editing, "l1")
        }
    }

    func testSavedLevelActionsFitInTheMinimumLibraryWindow() async throws {
        let overview = try JSONDecoder().decode(AccessOverview.self, from: Data(Self.filteredOverview(enabled: true).utf8))
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        let selection = DesktopLevelSelection(level: try XCTUnwrap(overview.levels.first), overview: overview)
        let split = NavigationSplitView {
            Text("Assistants").navigationSplitViewColumnWidth(min: 180, ideal: 216, max: 276)
        } detail: {
            NavigationStack {
                Text("Access levels").navigationDestination(isPresented: .constant(true)) {
                    DesktopLevelEditor(selection: selection, context: nil, reload: {})
                }
            }
        }.navigationSplitViewStyle(.balanced).environment(store)
        try await DesktopSnapshotRenderer.render(split, name: "access-level-split", size: CGSize(width: 860, height: 600)) { hosting in
            let window = try XCTUnwrap(hosting.window)
            let viewport = window.convertToScreen(hosting.convert(hosting.bounds, to: nil))
            for identifier in ["access-level-name", "access-level-cancel", "access-level-review"] {
                let frame = try DesktopAccessibilityDriver.element(identifier, in: hosting).accessibilityFrame()
                XCTAssertFalse(frame.isEmpty, identifier)
                XCTAssertTrue(viewport.contains(frame), identifier)
            }
        }
    }

    func testStandaloneLevelActionsAreVisibleWithoutScrollingInAShortWindow() async throws {
        let overview = try JSONDecoder().decode(AccessOverview.self, from: Data(Self.filteredOverview(enabled: true).utf8))
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        let selection = DesktopLevelSelection(level: try XCTUnwrap(overview.levels.first), overview: overview)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopLevelEditor(selection: selection, context: nil, reload: {}) }.environment(store),
            name: "access-level-short", size: CGSize(width: 580, height: 480)
        ) { hosting in
            let window = try XCTUnwrap(hosting.window)
            let viewport = window.convertToScreen(hosting.convert(hosting.bounds, to: nil))
            let cancel = try DesktopAccessibilityDriver.element("access-level-cancel", in: hosting)
            let review = try DesktopAccessibilityDriver.element("access-level-review", in: hosting)
            for control in [cancel, review] {
                let frame = control.accessibilityFrame()
                XCTAssertFalse(frame.isEmpty)
                XCTAssertTrue(viewport.contains(frame))
            }
            XCTAssertLessThanOrEqual(cancel.accessibilityFrame().maxX, review.accessibilityFrame().minX)
            XCTAssertTrue(cancel.isAccessibilityEnabled())
            XCTAssertFalse(review.isAccessibilityEnabled(), "An unchanged level has nothing to review")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Used by 2 connections", in: hosting))
        }
    }

    func testStandaloneEditorShowsSavedFilterAndAffectedConnections() async throws {
        let overview = try JSONDecoder().decode(AccessOverview.self, from: Data(Self.filteredOverview(enabled: true).utf8))
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        let selection = DesktopLevelSelection(level: try XCTUnwrap(overview.levels.first), overview: overview)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopLevelEditor(selection: selection, context: nil, reload: {}) }.environment(store),
            name: "access-level-filters", size: CGSize(width: 900, height: 900)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("You can always approve in the Omnesis app", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Hide matching content", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Used by 2 connections", in: hosting))
        }
    }

    func testALongSourceListIsSearched() async throws {
        let sources = (1 ... 9).map { AccessSourceInstance(id: "notes:\($0)", name: "Notebook \($0)", available: true) }
        for (name, listed) in [("short", Array(sources.prefix(8))), ("long", sources)] {
            let picker = DesktopAccessSourcePicker(
                sources: listed, isAllowed: { _ in true }, setAllowed: { _, _ in }, allowsFuture: false, setFuture: { _ in },
                allowAll: {}, blockAll: {}
            )
            try await DesktopSnapshotRenderer.renderVisibleWindow(
                picker.padding(24).environment(DesktopStore(startRuntime: false, monitorPrerequisites: false)),
                name: "assistant-sources-\(name)", size: CGSize(width: 640, height: 560)
            ) { hosting in
                XCTAssertEqual((try? DesktopAccessibilityDriver.element("assistant-sources-search", in: hosting)) != nil, name == "long")
                guard name == "long" else { return }
                try DesktopAccessibilityDriver.type("book 7", into: "assistant-sources-search", in: hosting)
                try await Task.sleep(for: .milliseconds(300))
                XCTAssertNotNil(try? DesktopAccessibilityDriver.element("assistant-sources-notes:7", in: hosting))
                XCTAssertNil(try? DesktopAccessibilityDriver.element("assistant-sources-notes:3", in: hosting))
            }
        }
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
        XCTAssertEqual(stale.errorDescription, "These permissions changed elsewhere, so nothing was saved. Look at them again.")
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
