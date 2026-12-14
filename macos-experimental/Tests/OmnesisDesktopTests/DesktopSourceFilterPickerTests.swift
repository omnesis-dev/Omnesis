// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
@testable import OmnesisDesktop
import XCTest

final class DesktopSourceFilterPickerTests: XCTestCase {
    private let device = ScopeRef.tree(field: "folders", id: "", device: "desk")
    private let folder = ScopeRef.tree(field: "folders", id: "inbox/studio", device: "desk")

    func testSearchSpansTheOpenDeviceAndClearingItRestoresTheFolder() {
        var location = DesktopSourceFilterPickerLocation(sourceId: "archive:one", field: "folders", trail: [device, folder])
        XCTAssertEqual(location.request.device, "desk")
        XCTAssertEqual(location.request.parentId, "inbox/studio")
        location.query = "Lab + archive"
        XCTAssertEqual(location.request.query, "Lab + archive")
        XCTAssertEqual(location.request.device, "desk")
        XCTAssertNil(location.request.parentId)
        location.query = ""
        XCTAssertEqual(location.request.parentId, "inbox/studio")
        let deviceRoot = location.ancestor(1).request
        XCTAssertEqual(deviceRoot.device, "desk")
        XCTAssertNil(deviceRoot.parentId)
        let root = location.ancestor(0).request
        XCTAssertNil(root.device)
        XCTAssertNil(root.parentId)
        XCTAssertEqual(root.sourceId, "archive:one")
        XCTAssertEqual(root.field, "folders")
    }

    func testPagingRetainsTheScrollAnchorAcrossRefreshButNeverAcrossAccountsFieldsOrTrails() throws {
        let location = DesktopSourceFilterPickerLocation(sourceId: "archive:one", field: "folders", trail: [device])
        let item = ScopeOption(ref: folder, label: "Studio", count: nil)
        let first = ScopeOptions(sourceId: location.sourceId, field: location.field, items: [item], nextCursor: "page2", retryAfterMs: 800)
        var history = DesktopSourceFilterPickerHistory()
        history.record(first, at: location)
        let anchor = ScopePickerItemIdentity(folder)
        history.remember(anchor, at: location)
        var refreshed = item
        refreshed.count = 5
        let added = ScopeOption(ref: .tree(field: "folders", id: "notes", device: "desk"), label: "Notes", count: 7)
        let next = ScopeOptions(sourceId: location.sourceId, field: location.field, items: [refreshed, added])
        history.record(try appendScopeOptions(next, to: history.page(at: location)), at: location)
        XCTAssertEqual(history.page(at: location)?.items, [refreshed, added])
        XCTAssertNil(history.page(at: location)?.nextCursor)
        XCTAssertEqual(history.position(at: location), anchor)
        let others: [DesktopSourceFilterPickerLocation] = [
            .init(sourceId: "archive:two", field: "folders", trail: [device]),
            .init(sourceId: location.sourceId, field: "groups", trail: [device]),
            .init(sourceId: location.sourceId, field: "folders", query: "studio", trail: [device]),
            location.ancestor(0),
        ]
        for other in others {
            XCTAssertNil(history.page(at: other))
            XCTAssertNil(history.position(at: other))
        }
        history.record(.init(sourceId: "archive:two", field: location.field, items: []), at: location)
        history.record(.init(sourceId: location.sourceId, field: "groups", items: []), at: location)
        XCTAssertEqual(history.page(at: location)?.items.count, 2)
        history.record(.init(sourceId: location.sourceId, field: location.field, items: [added]), at: location)
        XCTAssertNil(history.position(at: location))
    }

    func testEvictionDiscardsBothPagesAndPositions() {
        var history = DesktopSourceFilterPickerHistory()
        let first = DesktopSourceFilterPickerLocation(sourceId: "archive:one", field: "folders")
        let item = ScopeOption(ref: folder, label: "Studio", count: 4)
        let page = ScopeOptions(sourceId: first.sourceId, field: first.field, items: [item])
        history.record(page, at: first)
        history.remember(ScopePickerItemIdentity(folder), at: first)
        var search = first
        for index in 1 ... 16 {
            search.query = "query \(index)"
            history.record(page, at: search)
        }
        XCTAssertNil(history.page(at: first))
        XCTAssertNil(history.position(at: first))
        XCTAssertEqual(history.page(at: search)?.items, [item])
    }
}
