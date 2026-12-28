// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The sidebar: how its selection follows the route, and that choosing in it never empties the window.
@MainActor enum DesktopSidebarDriver {
    // MARK: - Choosing in the sidebar

    /// The sidebar's own table: the leftmost table in the window.
    static func sidebarTable(_ hosting: NSView) throws -> NSTableView {
        func all(_ view: NSView) -> [NSView] {
            [view] + view.subviews.flatMap(all)
        }
        let tables = all(hosting).compactMap { $0 as? NSTableView }
        return try XCTUnwrap(tables.min { $0.convert($0.bounds, to: nil).minX < $1.convert($1.bounds, to: nil).minX })
    }

    /// The sidebar row that shows `identifier`.
    static func sidebarRow(_ identifier: String, in hosting: NSView) throws -> Int {
        let table = try sidebarTable(hosting)
        for row in 0 ..< table.numberOfRows {
            guard let view = table.rowView(atRow: row, makeIfNecessary: true) else { continue }
            let identifiers = try DesktopAccessibilityDriver.elements(in: view, includingOwnedWindow: false)
                .compactMap { $0.accessibilityIdentifier() }
            if identifiers.contains(identifier) { return row }
        }
        throw URLError(.fileDoesNotExist)
    }

    /// Chooses a sidebar row the way a click does: through the table's own selection.
    static func choose(_ row: Int, in hosting: NSView) throws {
        try sidebarTable(hosting).selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
    }
}

extension DesktopLibraryNavigationTests {
    private func assertWholeWindow(_ mounted: Mounted, _ when: String) {
        XCTAssertTrue(has("library-brand-title", mounted), "The sidebar keeps its header \(when)")
        XCTAssertTrue(has("sidebar-place-sources", mounted), "The sidebar keeps its places \(when)")
        XCTAssertEqual(has("sidebar-status", mounted), DesktopLibraryStatus.of(mounted.store).kind != .ready, "Only show a non-ready status \(when)")
    }

    /// Choosing places in the sidebar quickly, several within one frame, back and forth between Search (holding a
    /// query) and Sources, always leaves the whole window: the sidebar with its header, places, and the
    /// page last chosen in front.
    func testRapidSidebarChoicesKeepTheSidebarAndThePageInFront() async throws {
        let watchdog = MainThreadWatchdog()
        defer { watchdog.stop() }
        let mounted = try await mount(.search)
        defer { mounted.window.close()
            mounted.fixture.stop()
        }
        watchdog.enter("typing a search")
        try await wait("the search field") { has("library-search-input", mounted) }
        try DesktopAccessibilityDriver.type("fictional plan", into: "library-search-input", in: mounted.hosting)
        let rows = try [
            ("Sources", DesktopSidebarDriver.sidebarRow("sidebar-place-sources", in: mounted.hosting)),
            ("Search", DesktopSidebarDriver.sidebarRow("sidebar-place-search", in: mounted.hosting)),
            ("People", DesktopSidebarDriver.sidebarRow("sidebar-place-people", in: mounted.hosting)),
            ("Ask Omnesis", DesktopSidebarDriver.sidebarRow("sidebar-place-ask", in: mounted.hosting)),
        ]
        for round in 0 ..< 4 {
            watchdog.enter("choosing several places within one frame, round \(round)")
            for (_, row) in rows + rows.reversed() {
                try DesktopSidebarDriver.choose(row, in: mounted.hosting)
            }
            try await wait("Sources in front after a burst") { mounted.window.title == "Sources" }
            assertWholeWindow(mounted, "after a burst of choices")
            watchdog.enter("choosing places one frame apart, round \(round)")
            for (title, row) in rows + [rows[1], rows[0], rows[1]] {
                try DesktopSidebarDriver.choose(row, in: mounted.hosting)
                try await Task.sleep(for: .milliseconds(16))
                try await wait("\(title) in front") { mounted.window.title == title }
                assertWholeWindow(mounted, "showing \(title)")
            }
        }
        await capture(mounted, "library-sidebar-rapid-choices")

        watchdog.enter("clicking between rows")
        try DesktopSidebarDriver.sidebarTable(mounted.hosting).deselectAll(nil)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(mounted.store.destination, .search, "Choosing nothing keeps the page in front")
        XCTAssertEqual(mounted.window.title, "Search")
        assertWholeWindow(mounted, "after choosing nothing")

        watchdog.enter("a missing place")
        mounted.store.destination = nil
        try await wait("Ask for a missing place") { mounted.window.title == "Ask Omnesis" }
        assertWholeWindow(mounted, "with a missing place")
    }

    // MARK: - Sidebar selection

    func testTheSelectedRowFollowsTheRoute() {
        XCTAssertEqual(DesktopSidebarSelection.current(destination: nil, conversation: nil), .place(.ask))
        XCTAssertEqual(DesktopSidebarSelection.current(destination: .ask, conversation: "c-1"), .conversation("c-1"))
        XCTAssertEqual(DesktopSidebarSelection.current(destination: .search, conversation: "c-1"), .place(.search))
    }

    func testChoosingARowChangesTheRouteOnceAndChoosingNothingChangesNothing() {
        typealias Selection = DesktopSidebarSelection
        XCTAssertEqual(Selection.effect(of: nil, destination: .search, conversation: nil), .none)
        XCTAssertEqual(Selection.effect(of: .place(.search), destination: .search, conversation: nil), .none)
        XCTAssertEqual(Selection.effect(of: .place(.sources), destination: .search, conversation: "c-1"), .show(.sources))
        XCTAssertEqual(Selection.effect(of: .place(.ask), destination: .search, conversation: nil), .show(.ask))
        XCTAssertEqual(Selection.effect(of: .place(.ask), destination: .ask, conversation: nil), .none)
        XCTAssertEqual(Selection.effect(of: .place(.ask), destination: .ask, conversation: "c-1"), .newConversation)
        XCTAssertEqual(Selection.effect(of: .place(.ask), destination: .people, conversation: "c-1"), .newConversation)
        XCTAssertEqual(Selection.effect(of: .conversation("c-1"), destination: .ask, conversation: "c-1"), .none)
        XCTAssertEqual(Selection.effect(of: .conversation("c-2"), destination: .ask, conversation: "c-1"), .open("c-2"))
        XCTAssertEqual(Selection.effect(of: .conversation("c-1"), destination: .search, conversation: "c-1"), .open("c-1"))
    }
}
