// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
@testable import OmnesisDesktop
import XCTest

final class DesktopSourceFilterEditorTests: XCTestCase {
    private let source = AccessSourceInstance(id: "archive:a", name: "Archive")
    private let field = FilterEditorField(
        field: "labels", capability: "membership", noun: .init(one: "label", many: "labels"), picker: "list"
    )
    private let first = ScopeRef.membership(field: "labels", id: "first")
    private let second = ScopeRef.membership(field: "labels", id: "second")

    private func draft(
        _ initial: ScopePolicy? = nil,
        enabled: Bool = true,
        connected: Bool = true
    ) -> DesktopSourceFilterDraft {
        DesktopSourceFilterDraft(
            source: source,
            levelId: "new",
            capability: "direct",
            initialPolicy: initial,
            authoringEnabled: enabled,
            editor: .init(sourceId: source.id, sourceType: "archive", connected: connected, fields: [field])
        )
    }

    private func saved(_ mode: ScopeFilterMode) -> ScopePolicy {
        var value = ScopePolicy.empty(sourceId: source.id, levelId: "original", capability: "answer")
        value.rules[0].match = [first, second]
        return mode.applying(to: value)
    }

    func testNewPolicyPreservesSelectionsWhenChangingModeAndNormalizesEmptyExclusions() {
        var value = draft()
        XCTAssertEqual(value.commit, .apply(nil))
        XCTAssertFalse(value.dirty)
        value.mode = .only
        XCTAssertEqual(value.commit, .blocked)
        value.toggle([first, second])
        XCTAssertTrue(value.dirty)
        XCTAssertEqual(value.previewPolicy.rules.first?.action, "share")
        XCTAssertEqual(value.previewPolicy.otherwise, "hide")
        XCTAssertEqual(value.commit, .apply(value.previewPolicy))
        value.mode = .all
        XCTAssertEqual(value.commit, .apply(nil))
        value.mode = .except
        XCTAssertEqual(value.previewPolicy.rules.first?.match, [first, second])
        XCTAssertEqual(value.previewPolicy.rules.first?.action, "hide")
        XCTAssertEqual(value.previewPolicy.otherwise, "share")
        value.toggle([second, first])
        XCTAssertEqual(value.commit, .apply(nil))
    }

    func testCopyRebindsAudienceWithoutEditingOriginal() {
        let initial = saved(.only)
        var value = draft(initial)
        XCTAssertFalse(value.dirty)
        value.remove(second)
        XCTAssertEqual(value.commit, .apply(value.previewPolicy))
        XCTAssertEqual(value.previewPolicy.audience.accessLevel, "new")
        XCTAssertEqual(value.previewPolicy.audience.capability, "direct")
        XCTAssertEqual(initial.audience.accessLevel, "original")
        XCTAssertEqual(initial.rules[0].match.count, 2)
    }

    func testDisconnectedAccountAllowsOnlyShorteningExistingFilter() {
        var value = draft(saved(.only), connected: false)
        XCTAssertEqual(value.commit, .blocked)
        value.toggle([first])
        XCTAssertEqual(value.refs, [first, second])
        value.remove(first)
        XCTAssertEqual(value.commit, .apply(value.previewPolicy))
        value.remove(second)
        XCTAssertEqual(value.commit, .blocked)
        var excluding = draft(saved(.except), connected: false)
        excluding.remove(second)
        excluding.remove(first)
        XCTAssertEqual(excluding.commit, .apply(nil))
    }

    func testUnavailableFieldRestoresSavedBoundaryBeforeRemoval() {
        var value = draft(saved(.only))
        value.toggle([.membership(field: "labels", id: "third")])
        value.mode = .except
        value.accept(.init(sourceId: source.id, sourceType: "archive", fields: []))
        XCTAssertTrue(value.removalOnly)
        XCTAssertEqual(value.mode, .only)
        XCTAssertEqual(value.refs, [first, second])
        XCTAssertEqual(value.commit, .blocked)
    }

    func testNewSelectionsCannotSurviveDisconnectedOrRemovedFields() {
        for connected in [true, false] {
            var value = draft()
            value.mode = .only
            value.toggle([first])
            value.accept(.init(sourceId: source.id, sourceType: "archive", connected: connected, fields: []))
            XCTAssertTrue(value.refs.isEmpty)
            XCTAssertEqual(value.mode, .all)
            XCTAssertEqual(value.commit, connected ? .apply(nil) : .blocked)
        }
    }

    func testPreparationBlocksNewMatchesUntilAccountIsReady() {
        var value = draft(saved(.only))
        var pending = field
        pending.field = "folders"
        pending.state = .needsResync(cost: nil, text: "Resync this account.")
        value.accept(.init(sourceId: source.id, sourceType: "archive", fields: [field, pending]))
        XCTAssertFalse(value.ready)
        value.toggle([first])
        XCTAssertEqual(value.refs, [first, second])
        XCTAssertEqual(value.commit, .blocked)
        value.accept(.init(sourceId: "other", sourceType: "archive", fields: [field]))
        XCTAssertFalse(value.ready)
        value.accept(.init(sourceId: source.id, sourceType: "archive", fields: [field]))
        XCTAssertTrue(value.ready)
    }

    func testReadOnlyAndUnknownPoliciesCannotBeClearedOrModified() {
        var unknown = saved(.except)
        unknown.rules.append(unknown.rules[0])
        for var value in [draft(saved(.only), enabled: false), draft(unknown)] {
            let before = value.policy
            value.remove(first)
            value.mode = .all
            XCTAssertEqual(value.policy, before)
            XCTAssertEqual(value.commit, .blocked)
        }
    }

    func testEntryLimitCountsEachIdentifierInAPerson() {
        var value = draft()
        let person = ScopeRef.person(
            label: "Example team",
            identifiers: (0 ..< scopeFilterMaxEntries).map { ScopeIdentifier(type: "email", value: "team\($0)@example.org") }
        )
        value.mode = .only
        value.toggle([person])
        XCTAssertEqual(value.commit, .apply(value.previewPolicy))
        value.toggle([first])
        XCTAssertEqual(value.commit, .blocked)
    }
}
