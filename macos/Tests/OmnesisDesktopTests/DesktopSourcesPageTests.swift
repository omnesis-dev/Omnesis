// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The Sources pages: what each row says, how problems surface, the Add a source grid, a source's
/// page and the access page, rendered in both appearances from an invented library.
@MainActor
final class DesktopSourcesPageTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    // MARK: - Presentation

    func testCountsFollowThePortalPriority() {
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: 40, analytics: nil, primaryCount: nil), 40)
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: 10, analytics: 7, primaryCount: nil), 7)
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: nil, analytics: 0, primaryCount: nil), 10)
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: 40, analytics: 7, primaryCount: "documents"), 10)
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: 40, analytics: 7, primaryCount: "analytics"), 7)
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: nil, analytics: nil, primaryCount: "analytics"), 10)
    }

    func testTextNeverShowsInternalNames() throws {
        let local = try decode(DesktopSource.self, #"{"id":"notes:local","type":"notes","accountId":"local","enabled":true,"deviceId":"d1"}"#)
        let typed = try decode(DesktopSource.self, #"{"id":"notes:notes","type":"notes","accountId":"notes","enabled":true,"deviceId":"d1"}"#)
        let person = try decode(
            DesktopSource.self,
            #"{"id":"mail:maya","type":"mail","accountId":"maya.reeves@example.com","enabled":true,"deviceId":"d1"}"#
        )
        XCTAssertNil(DesktopSourceText.account(local, descriptor: nil))
        XCTAssertNil(DesktopSourceText.account(typed, descriptor: nil))
        XCTAssertEqual(DesktopSourceText.account(person, descriptor: nil), "maya.reeves@example.com")
        let devices = try decode([DesktopDevice].self, #"[{"id":"d2","name":"Studio iMac","kind":"collector"}]"#)
        XCTAssertEqual(DesktopSourceText.computer("d1", devices: devices, localId: "d1"), "This Mac")
        XCTAssertEqual(DesktopSourceText.computer("d2", devices: devices, localId: "d1"), "Studio iMac")
        XCTAssertEqual(DesktopSourceText.computer("example-collector-7", devices: devices, localId: "d1"), "Another computer")
        XCTAssertEqual(DesktopSourceText.count(1, unitName: "emails"), "1 email")
        XCTAssertEqual(DesktopSourceText.count(1, unitName: "address"), "1 address")
        XCTAssertEqual(DesktopSourceText.count(1200, unitName: nil).filter(\.isNumber), "1200")
        XCTAssertTrue(DesktopSourceText.count(1200, unitName: nil).hasSuffix(" items"))
        XCTAssertEqual(DesktopSourceText.relative(Date().addingTimeInterval(-10)), "just now")
    }

    func testRawFailuresAreReplacedWithPlainSentences() {
        let fallback = "Omnesis couldn’t finish this."
        XCTAssertEqual(DesktopSourceText.plain(DesktopAPIError.message("Choose a folder."), fallback: fallback), "Choose a folder.")
        XCTAssertEqual(
            DesktopSourceText.plain(DesktopAPIError.refusal(status: 409, code: "revision_conflict", message: "expectedRevision stale"), fallback: fallback),
            fallback
        )
        XCTAssertFalse(DesktopSourceText.plain(URLError(.notConnectedToInternet), fallback: fallback).contains("URLError"))
    }

    func testStatusPutsThePersonsProblemFirst() throws {
        let source = try decode(
            DesktopSource.self,
            #"{"id":"s","type":"t","accountId":"a","enabled":true,"deviceId":"d1","members":["d1"]}"#
        )
        let devices = try decode([DesktopDevice].self, #"[{"id":"d1","name":"Example Mac","kind":"collector","online":true}]"#)
        func status(_ json: String) throws -> DesktopSourceStatus? {
            try DesktopSourceStatus.make(source: source, health: decode(DesktopSourceHealth.self, json), devices: devices)
        }
        XCTAssertNil(DesktopSourceStatus.make(source: source, health: nil, devices: devices))
        let access = try XCTUnwrap(status(#"{"sourceId":"s","deviceId":"d1","state":"permission-degraded"}"#))
        XCTAssertEqual(access.label, "Needs permission")
        XCTAssertEqual(access.problem, .access(deviceId: "d1"))
        let signIn = try XCTUnwrap(status(#"{"sourceId":"s","deviceId":"d1","state":"needs-auth"}"#))
        XCTAssertEqual(signIn.problem, .signIn(deviceId: "d1"))
        XCTAssertEqual(try status(#"{"sourceId":"s","state":"error"}"#)?.problem, .failed)
        let syncing = try XCTUnwrap(status(#"{"sourceId":"s","state":"syncing","progress":{"percentComplete":25}}"#))
        XCTAssertEqual(syncing.kind, .working)
        XCTAssertEqual(syncing.progress ?? 0, 0.25, accuracy: 0.001)
        XCTAssertFalse(syncing.needsPerson)
        XCTAssertEqual(try status(#"{"sourceId":"s","state":"synced"}"#)?.label, "Up to date")
        let paused = try decode(DesktopSource.self, #"{"id":"s","type":"t","accountId":"a","enabled":false,"deviceId":"d1","members":["d1"]}"#)
        XCTAssertEqual(DesktopSourceStatus.make(source: paused, health: nil, devices: devices)?.label, "Paused")
    }

    func testAddSourceCatalogGroupsByWhatEachDescriptorDeclares() throws {
        let descriptors = try decode([DesktopDescriptor].self, SourceRenderFixtures.descriptorsJSON())
        let byId = Dictionary(uniqueKeysWithValues: descriptors.map { ($0.id, $0) })
        XCTAssertEqual(try DesktopAddSourceCatalog.group(XCTUnwrap(byId["notes"])), .thisMac)
        XCTAssertEqual(try DesktopAddSourceCatalog.group(XCTUnwrap(byId["mail"])), .accounts)
        XCTAssertEqual(try DesktopAddSourceCatalog.group(XCTUnwrap(byId["health"])), .apps)
        XCTAssertEqual(try DesktopAddSourceCatalog.group(XCTUnwrap(byId["bookmarks"])), .experimental)
        XCTAssertEqual(DesktopAddSourceCatalog.choices(descriptors).map(\.name).first, "Bookmarks")
        XCTAssertTrue(try DesktopAddSourceCatalog.matches(XCTUnwrap(byId["mail"]), query: "example mail"))
        XCTAssertFalse(try DesktopAddSourceCatalog.matches(XCTUnwrap(byId["notes"]), query: "calendar"))
    }

    // MARK: - Pages

    private func store(_ api: DesktopAPI) async -> DesktopStore {
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = api
        await store.refresh(reportFailure: false)
        return store
    }

    func testSourcesPageShowsEveryIconCountAndState() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        XCTAssertEqual(store.sources.count, 5)
        let statuses = try SourceRenderFixtures.health(messagesNeedAccess: false)
        try await DesktopSnapshotRenderer.render(
            NavigationStack {
                DesktopSourcesView(
                    initialHealth: DesktopSourceHealthMonitor(initialStatuses: statuses),
                    initialCounts: SourceRenderFixtures.counts,
                    observeHealth: false
                )
            }.environment(store),
            name: "sources-populated",
            size: CGSize(width: 1000, height: 820)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("maya.reeves@example.com", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("18,204 emails", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Collecting 42%", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Paused", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("local", in: hosting), "Internal account keys stay hidden")
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Refresh", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("add-source", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Mail", in: hosting))
            XCTAssertNil(try DesktopAccessibilityDriver.elements(in: hosting).first {
                ($0.accessibilityIdentifier() ?? "").hasPrefix("source-fix-")
            }, "Nothing needs the person")
        }
    }

    func testSourceNeedingPermissionFloatsToTheTopWithOneFix() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let statuses = try SourceRenderFixtures.health(messagesNeedAccess: true)
        try await DesktopSnapshotRenderer.render(
            NavigationStack {
                DesktopSourcesView(
                    initialHealth: DesktopSourceHealthMonitor(initialStatuses: statuses),
                    initialCounts: SourceRenderFixtures.counts,
                    observeHealth: false
                )
            }.environment(store),
            name: "sources-needs-permission",
            size: CGSize(width: 1000, height: 860)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis needs permission to read Messages", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("1 source needs you", in: hosting))
            let fix = try DesktopAccessibilityDriver.element("source-fix-messages:local", in: hosting)
            XCTAssertEqual(fix.accessibilityRole(), .button)
            XCTAssertTrue(fix.accessibilityPerformPress())
            XCTAssertTrue(store.presentAccess)
            XCTAssertEqual(store.accessFocus?.sourceId, "messages:local")
            store.presentAccess = false
            store.accessFocus = nil
        }
    }

    func testAddSourceGridAndFilter() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopAddSourcePage() }.environment(store),
            name: "add-source-grid",
            size: CGSize(width: 1000, height: 820)
        ) { hosting in
            for id in ["mail", "messages", "notes", "calendar", "files", "health", "bookmarks", "tasks"] {
                XCTAssertNoThrow(try DesktopAccessibilityDriver.element("add-source-\(id)", in: hosting))
            }
            XCTAssertEqual(try DesktopAccessibilityDriver.element("add-source-mail", in: hosting).accessibilityLabel(), "Mail, added")
            for group in ["On your computer", "Online accounts", "Apps and devices", "Experimental"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(group, in: hosting))
            }
        }
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopAddSourceFilteredFixture() }.environment(store),
            name: "add-source-filtered",
            size: CGSize(width: 1000, height: 520)
        ) { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("add-source-calendar", in: hosting))
            XCTAssertNil(try DesktopAccessibilityDriver.elements(in: hosting).first { $0.accessibilityIdentifier() == "add-source-notes" })
        }
    }

    func testSourceDetailPage() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let source = try XCTUnwrap(store.sources.first { $0.id == "mail:maya" })
        let descriptor = try XCTUnwrap(store.descriptors.first { $0.id == "mail" })
        let flow = DesktopSourceSettingsFlow(source: source, descriptor: descriptor, api: library.api)
        await flow.load()
        XCTAssertNil(flow.error)
        let health = DesktopSourceHealthMonitor(initialStatuses: try SourceRenderFixtures.health(messagesNeedAccess: false))
        try await DesktopSnapshotRenderer.render(
            NavigationStack {
                DesktopSourceSettingsView(flow: flow, health: health, live: DesktopSourcesLive(counts: SourceRenderFixtures.counts))
            }.environment(store),
            name: "source-detail",
            size: CGSize(width: 1000, height: 1000)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("This Mac", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("18,204", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Folders to collect", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-settings-collect", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-settings-remove", in: hosting))
            let buttons = try DesktopAccessibilityDriver.elements(in: hosting).filter { $0.accessibilityRole() == .button }
                .compactMap { $0.accessibilityTextValue() ?? $0.accessibilityLabel() }
            XCTAssertFalse(buttons.contains("Done"))
            XCTAssertFalse(buttons.contains("Refresh settings"))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("local store", in: hosting))
        }
        flow.cancelPresentation()
    }

    func testAccessPageOffersOneActionAndWatchesForTheGrant() async throws {
        let library = try SourceRenderFixtures.library(permission: "denied")
        defer { library.close() }
        let store = await store(library.api)
        let target = DesktopAccessTarget(
            descriptorId: "messages", deviceId: "local", sourceId: "messages:local", accountId: "local", params: [:]
        )
        store.accessFocus = target
        // The page adopts the app's shared access check for its target. Answer that check before the
        // first render, so the assertions read the settled page instead of racing the library's reply,
        // which a slow runner may not have delivered within the renderer's first layout passes.
        store.collectionAccess.configure(targets: [target], api: library.api, context: "render-\(target.id)")
        let flow = try XCTUnwrap(store.collectionAccess.flows[target.id])
        await flow.check(api: library.api)
        XCTAssertEqual(flow.state, .denied)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopAccessCoach() }.environment(store),
            name: "source-access-repair",
            size: CGSize(width: 1000, height: 520)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis needs Full Disk Access to read Messages", in: hosting))
            let buttons = try DesktopAccessibilityDriver.elements(in: hosting).filter { $0.accessibilityRole() == .button }
            XCTAssertEqual(buttons.compactMap { $0.accessibilityIdentifier() }.filter { !$0.isEmpty }, ["collection-access-settings"])
            for gone in ["Check access and continue", "Restart collection", "Continue", "Open advanced setup"] {
                XCTAssertFalse(buttons.contains { ($0.accessibilityTextValue() ?? $0.accessibilityLabel()) == gone })
            }
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("collector", in: hosting))
        }
    }
}

/// The Add a source page with a query already typed.
private struct DesktopAddSourceFilteredFixture: View {
    var body: some View {
        DesktopAddSourcePage(query: "cal")
    }
}
