// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class ScopeGroupSelectionTests: XCTestCase {
    private let primary = ScopeRef.membership(field: "extra.group", id: "primary")
    private let related = ScopeRef.membership(field: "extra.group", id: "related")

    func testOldExactSelectionStaysPartialUntilExplicitGroupSelection() throws {
        let option = ScopeOption(ref: primary, label: "Workshop", count: 7, relatedRefs: [related])
        let group = scopeOptionReferences(option)
        let saved = [primary]
        XCTAssertEqual(scopeGroupSelection(group, selected: saved), .partial)
        XCTAssertEqual(saved, [primary], "Opening or rendering a group must not expand saved access")
        let selected = scopeTogglingGroup(group, selected: saved)
        XCTAssertEqual(selected, [primary, related])
        XCTAssertEqual(scopeGroupSelection(group, selected: selected), .all)
        XCTAssertEqual(scopeTogglingGroup(group, selected: selected), [])
        var policy = ScopePolicy.empty(sourceId: "ledger:fictional", levelId: "example", capability: "direct")
        policy.rules[0].match = selected
        XCTAssertEqual(try JSONDecoder().decode(ScopePolicy.self, from: JSONEncoder().encode(policy)).rules[0].match, selected)
    }

    func testGroupSelectionRetainsUnrelatedEntriesAndIgnoresCrossFieldOrDeviceAliases() {
        let other = ScopeRef.membership(field: "extra.other", id: "other")
        let wrongDevice = ScopeRef.membership(field: "extra.group", id: "other", device: "another-device")
        let option = ScopeOption(ref: primary, label: "Workshop", count: 7, relatedRefs: [related, primary, other, wrongDevice])
        XCTAssertEqual(scopeOptionReferences(option), [primary, related])
        XCTAssertEqual(scopeTogglingGroup([primary, related], selected: [other]), [other, primary, related])
        XCTAssertEqual(scopeTogglingGroup([primary, related], selected: [other, primary, related]), [other])
        let tree = ScopeOption(ref: .tree(field: "extra.group", id: "root"), label: "Root", count: 2, relatedRefs: [related])
        XCTAssertEqual(scopeOptionReferences(tree), [tree.ref])
    }

    func testGroupedOptionCodecPreservesExplicitRefsAndSearchPath() throws {
        let option = ScopeOption(ref: primary, label: "Workshop", count: 7, relatedRefs: [related], path: ["Projects", "Workshop"])
        let decoded = try JSONDecoder().decode(ScopeOption.self, from: JSONEncoder().encode(option))
        XCTAssertEqual(decoded, option)
        XCTAssertEqual(scopeOptionReferences(decoded), [primary, related])
        XCTAssertEqual(scopeOptionPathHint(decoded), "Projects")
        var fullLabel = decoded
        fullLabel.label = "Projects/Workshop"
        XCTAssertNil(scopeOptionPathHint(fullLabel))
        fullLabel.path = ["Root", "Projects", "Workshop"]
        fullLabel.label = "Root/Projects/Workshop"
        XCTAssertNil(scopeOptionPathHint(fullLabel))
    }

    func testUncheckedPaginationPreservesReasonsDeduplicatesAndRejectsOtherAccount() throws {
        let page = try JSONDecoder().decode(
            ScopeUncheckedRecords.self,
            from: Data(
                #"""
                {
                  "sourceId": "ledger:fictional",
                  "items": [
                    {
                      "id": "older",
                      "title": "Example outline",
                      "reason": "older"
                    },
                    {
                      "id": "unknown",
                      "title": "Example notes",
                      "reason": "unknown"
                    }
                  ],
                  "nextCursor": "page-two"
                }
                """#
                .utf8
            )
        )
        XCTAssertEqual(page.items.map(\.reason), ["older", "unknown"])
        XCTAssertEqual(page.items.map(\.reasonLabel), ["Outdated filter details", "Missing filter details"])
        XCTAssertEqual(page.nextCursor, "page-two")
        let next = ScopeUncheckedRecords(
            sourceId: page.sourceId,
            items: [page.items[1], .init(id: "last", title: "Example plan", reason: "unknown")]
        )
        let combined = try scopeAppendingUnchecked(next, to: page)
        XCTAssertEqual(combined.items.map(\.id), ["older", "unknown", "last"])
        XCTAssertNil(combined.nextCursor)
        XCTAssertThrowsError(try scopeAppendingUnchecked(.init(sourceId: "ledger:another", items: []), to: page))
    }

    func testLegacyRepairCodecRetainsOriginalInvalidIdentifier() throws {
        let raw = #"""
        {
          "sourceId": "ledger:fictional",
          "total": 3,
          "visible": 0,
          "hidden": 3,
          "needsRepair": true,
          "items": [
            {
              "ref": {
                "capability": "person",
                "label": "Example person",
                "identifiers": [
                  {
                    "type": "email",
                    "value": "%20invalid@example.org"
                  }
                ]
              },
              "label": "Example person",
              "count": 0,
              "unreadableIdentifiers": [
                "%20invalid@example.org"
              ]
            }
          ]
        }
        """#
        let preview = try JSONDecoder().decode(ScopePreview.self, from: Data(raw.utf8))
        XCTAssertEqual(preview.needsRepair, true)
        XCTAssertEqual(preview.items.first?.unreadableIdentifiers, ["%20invalid@example.org"])
        XCTAssertEqual(preview.items.first?.ref.identifiers?.first?.value, "%20invalid@example.org")
        let old = try JSONDecoder().decode(
            ScopePreview.self,
            from: Data(#"{"sourceId":"ledger:fictional","total":0,"visible":0,"hidden":0,"items":[]}"#.utf8)
        )
        XCTAssertNil(old.needsRepair)
    }
}
