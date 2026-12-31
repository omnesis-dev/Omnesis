// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopLevelReviewTests: XCTestCase {
    private let everything = AccessSourceBoundary(mode: .all, sourceIds: [])
    private let sources = ["mail:maya", "notes:local"]

    private func answer(_ sources: AccessSourceBoundary, policy: String = "balanced") -> DesktopGrantDraft.Answer {
        DesktopGrantDraft.Answer(sources: sources, reviewed: true, policyFamilyId: policy, watches: .off)
    }

    private func changes(
        _ before: DesktopGrantDraft, _ after: DesktopGrantDraft, name: (before: String, after: String) = ("Everyday", "Everyday")
    )
        -> DesktopLevelChanges {
        DesktopLevelChanges(
            name: name, before: before, after: after, sources: sources,
            policies: [.init(id: "balanced", name: "Balanced", revision: "1"), .init(id: "strict", name: "Strict", revision: "1")]
        )
    }

    private func filter(_ id: String) -> ScopePolicy {
        var policy = ScopePolicy.empty(sourceId: "mail:maya", levelId: "everyday", capability: "answer")
        policy.rules[0].match = [.membership(field: "labels", id: id)]
        return policy
    }

    func testNothingIsListedWhenNothingChanged() {
        let draft = DesktopGrantDraft(answer: answer(everything))
        let same = changes(draft, draft)
        XCTAssertNil(same.name)
        XCTAssertNil(same.permissions)
        XCTAssertTrue(same.accounts.isEmpty)
        XCTAssertTrue(same.rest.isEmpty)
    }

    func testANameAPermissionAndAPolicyAreSaidBeforeAndAfter() {
        let before = DesktopGrantDraft(answer: answer(everything))
        let after = DesktopGrantDraft(answer: answer(everything, policy: "strict"), notes: true)
        let changed = changes(before, after, name: ("Everyday", "Every day"))
        XCTAssertEqual(changed.name?.after, "Every day")
        XCTAssertEqual(changed.permissions?.before, "Ask questions")
        XCTAssertEqual(changed.permissions?.after, "Ask questions, Add notes")
        XCTAssertEqual(changed.rest.map(\.id), ["release"])
        XCTAssertEqual(changed.rest.first?.before, "Reviewed under Balanced")
        XCTAssertEqual(changed.rest.first?.after, "Reviewed under Strict")
    }

    func testOnlyTheAccountsThatChangeAreListed() {
        let before = DesktopGrantDraft(answer: answer(everything))
        let after = DesktopGrantDraft(answer: answer(AccessSourceBoundary(mode: .denylist, sourceIds: ["mail:maya"])))
        let changed = changes(before, after)
        XCTAssertEqual(changed.accounts.map(\.id), ["answer-data"])
        XCTAssertEqual(changed.accounts.first?.sources, [.init(id: "mail:maya", change: "All content → Not shared")])
        XCTAssertTrue(changed.rest.isEmpty, "New sources are shared as before")
    }

    func testAFilterWithOtherItemsOfTheSameNumberIsSaid() {
        var before = DesktopGrantDraft(answer: answer(everything)), after = before
        before.answer?.filters.policies = [filter("travel")]
        after.answer?.filters.policies = [filter("invoices")]
        let row = changes(before, after).accounts.first?.sources.first
        XCTAssertEqual(row?.id, "mail:maya")
        XCTAssertEqual(row?.change.hasSuffix("· different items"), true)
    }

    func testAWithdrawnCapabilityBlocksItsAccounts() {
        let changed = changes(
            DesktopGrantDraft(answer: answer(everything), direct: everything),
            DesktopGrantDraft(answer: answer(everything))
        )
        XCTAssertEqual(changed.accounts.map(\.id), ["direct-data"])
        XCTAssertEqual(changed.accounts.first?.sources.map(\.change), ["All content → Blocked", "All content → Blocked"])
        XCTAssertEqual(changed.rest.map(\.id), ["future"])
    }
}
