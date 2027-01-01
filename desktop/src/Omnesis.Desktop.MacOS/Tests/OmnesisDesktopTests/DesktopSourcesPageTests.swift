// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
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

    func testSummaryRequiresFreshReportsFromEverySource() {
        let ready = DesktopSourceStatus(kind: .ready, label: "Up to date")
        let paused = DesktopSourceStatus(kind: .paused, label: "Paused")
        let offline = DesktopSourceStatus(kind: .off, label: "Computer offline")
        let history = DesktopSourceStatus(kind: .off, label: "History only")
        let signingIn = DesktopSourceStatus(kind: .attention, label: "Sign in again")
        XCTAssertEqual(DesktopSourceStatus.summary([ready, ready], reachable: true).label, "All up to date")
        let pictures = PictureActivity(work: .reading, percent: 55)
        XCTAssertEqual(
            DesktopSourceStatus.summary([ready, ready], reachable: true, pictures: pictures),
            DesktopSourceStatus(kind: .working, label: "Reading pictures 55%")
        )
        XCTAssertEqual(DesktopSourceStatus.summary([ready, signingIn], reachable: true, pictures: pictures).kind, .attention)
        XCTAssertEqual(DesktopSourceStatus.summary([ready], reachable: false).kind, .off)
        XCTAssertEqual(DesktopSourceStatus.summary([ready, nil], reachable: true).kind, .off)
        XCTAssertEqual(DesktopSourceStatus.summary([ready, paused, offline], reachable: true).kind, .off)
        XCTAssertEqual(DesktopSourceStatus.summary([paused], reachable: true), paused)
        XCTAssertEqual(DesktopSourceStatus.summary([offline], reachable: true), offline)
        XCTAssertEqual(DesktopSourceStatus.summary([history], reachable: true), history)
        XCTAssertEqual(DesktopSourceStatus.summary([signingIn, paused], reachable: true).kind, .attention)
        XCTAssertEqual(DesktopSourceStatus.summary([], reachable: true).kind, .working)
    }

    func testCountsFollowThePortalPriority() {
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: 40, analytics: nil, primaryCount: nil), 40)
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: 10, analytics: 7, primaryCount: nil), 7)
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: nil, analytics: 0, primaryCount: nil), 10)
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: 40, analytics: 7, primaryCount: "documents"), 10)
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: 40, analytics: 7, primaryCount: "analytics"), 7)
        XCTAssertEqual(DesktopSourceCounts.resolve(documents: 10, units: nil, analytics: nil, primaryCount: "analytics"), 10)
    }

    func testTextNeverShowsInternalNames() throws {
        let local = try decode(
            DesktopSource.self,
            #"{"id":"notes:local","type":"notes","accountId":"local","enabled":true,"deviceId":"d1"}"#
        )
        let typed = try decode(
            DesktopSource.self,
            #"{"id":"notes:notes","type":"notes","accountId":"notes","enabled":true,"deviceId":"d1"}"#
        )
        let person = try decode(
            DesktopSource.self,
            #"{"id":"mail:maya","type":"mail","accountId":"maya.reeves@example.com","enabled":true,"deviceId":"d1"}"#
        )
        XCTAssertNil(DesktopSourceText.account(local, among: []))
        XCTAssertNil(DesktopSourceText.account(typed, among: []))
        XCTAssertEqual(DesktopSourceText.account(person, among: []), "maya.reeves@example.com")
        let devices = try decode([DesktopDevice].self, #"[{"id":"d2","name":"Studio iMac","kind":"collector"}]"#)
        XCTAssertEqual(DesktopSourceText.computer("d1", devices: devices, localId: "d1"), "This Mac")
        XCTAssertEqual(DesktopSourceText.computer("d2", devices: devices, localId: "d1"), "Studio iMac")
        XCTAssertEqual(DesktopSourceText.computer("example-collector-7", devices: devices, localId: "d1"), "Another computer")
        let names = ["This Mac", "Studio iMac", "Another computer"]
        XCTAssertEqual(names.map(DesktopSourceText.inSentence), ["this Mac", "Studio iMac", "another computer"])
        XCTAssertEqual(names.map(DesktopSourceText.collectorInSentence), ["this Mac", "Studio iMac", "the computer that collects it"])
        XCTAssertEqual(names.map(DesktopSourceText.inTitle), ["This Mac", "Studio iMac", "Another Computer"])
        XCTAssertEqual(DesktopSourceText.count(1, unitName: "emails"), "1 email")
        XCTAssertEqual(DesktopSourceText.count(1, unitName: "address"), "1 address")
        XCTAssertEqual(DesktopSourceText.count(1200, unitName: nil).filter(\.isNumber), "1200")
        XCTAssertTrue(DesktopSourceText.count(1200, unitName: nil).hasSuffix(" items"))
        XCTAssertEqual(DesktopSourceText.relative(Date().addingTimeInterval(-10)), "just now")
    }

    func testAccountLabelsRequireMatchingIdentityAndDistinguishSiblings() throws {
        func source(_ id: String, _ label: String, type: String = "notes", declared: String? = nil) throws -> DesktopSource {
            try decode(DesktopSource.self, #"""
            {"id":"\#(type):\#(id)","type":"\#(type)","accountId":"\#(id)","deviceId":"device","enabled":true,
             "account":{"id":"\#(declared ?? id)","label":"\#(label)"}}
            """#)
        }
        let first = try source("opaque-1", " Fieldwork ")
        let second = try source("opaque-2", "fieldwork")
        let unrelated = try source("other", "Fieldwork", type: "calendar")
        XCTAssertEqual(DesktopSourceText.account(first, among: [first, unrelated]), "Fieldwork")
        XCTAssertEqual(DesktopSourceText.account(first, among: [first, second]), "opaque-1")
        XCTAssertEqual(DesktopSourceText.account(second, among: [first, second]), "opaque-2")
        XCTAssertEqual(DesktopSourceText.account(first, among: [first], sourceName: "Fieldwork"), "opaque-1")
        let legacy = try source("Fieldwork", "")
        XCTAssertEqual(DesktopSourceText.account(first, among: [first, legacy]), "opaque-1")
        XCTAssertEqual(DesktopSourceText.account(legacy, among: [legacy]), "Fieldwork")
        let mismatched = try source("opaque-3", "Fieldwork", declared: "opaque-1")
        XCTAssertEqual(DesktopSourceText.account(mismatched, among: [mismatched]), "opaque-3")
    }

    func testRawFailuresAreReplacedWithPlainSentences() {
        let fallback = "Omnesis couldn’t finish this."
        XCTAssertEqual(DesktopSourceText.plain(DesktopAPIError.message("Choose a folder."), fallback: fallback), "Choose a folder.")
        XCTAssertEqual(
            DesktopSourceText.plain(
                DesktopAPIError.refusal(status: 409, code: "revision_conflict", message: "expectedRevision stale"),
                fallback: fallback
            ),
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
        let legacy = #"{"sourceId":"s","deviceId":"d1","state":"error","errorMessage":"Unlinked. Run 'omnesis sources reauth demo:a' to reconnect."}"#
        XCTAssertEqual(try status(legacy)?.problem, .signIn(deviceId: "d1"))
        XCTAssertEqual(try decode(DesktopSourceHealth.self, legacy).displayError, "Sign in again to resume collection.")
        XCTAssertNil(try status(legacy.replacingOccurrences(of: "d1", with: "unknown"))?.problem)
        XCTAssertEqual(try status(legacy.replacingOccurrences(of: "reauth", with: "resync"))?.problem, .failed)
        XCTAssertEqual(try status(#"{"sourceId":"s","state":"error"}"#)?.problem, .failed)
        let syncing = try XCTUnwrap(status(#"{"sourceId":"s","state":"syncing","progress":{"percentComplete":25}}"#))
        XCTAssertEqual(syncing.kind, .working)
        XCTAssertEqual(syncing.progress ?? 0, 0.25, accuracy: 0.001)
        XCTAssertFalse(syncing.needsPerson)
        XCTAssertEqual(try status(#"{"sourceId":"s","state":"synced"}"#)?.label, "Up to date")
        let expiring = try XCTUnwrap(status(#"{"sourceId":"s","deviceId":"d1","state":"auth-expiring"}"#))
        XCTAssertEqual(expiring.label, "Sign in soon")
        XCTAssertEqual(expiring.problem, .expiring(deviceId: "d1"))
        XCTAssertTrue(expiring.needsPerson)
        let paused = try decode(
            DesktopSource.self,
            #"{"id":"s","type":"t","accountId":"a","enabled":false,"deviceId":"d1","members":["d1"]}"#
        )
        XCTAssertEqual(DesktopSourceStatus.make(source: paused, health: nil, devices: devices)?.label, "Paused")
    }

    func testADeviceThatMustConnectAgainComesBeforeWhatItLastReported() throws {
        let source = try decode(
            DesktopSource.self,
            #"{"id":"s","type":"t","accountId":"a","enabled":true,"deviceId":"d1","members":["d1","d2"],"multiDeviceMode":"replicated"}"#
        )
        let devices = try decode([DesktopDevice].self, """
        [{"id":"d1","name":"Example Mac","kind":"collector","online":true},
         {"id":"d2","name":"Studio","kind":"collector","online":false,"needsPairing":true}]
        """)
        func status(_ json: String) throws -> DesktopSourceStatus? {
            try DesktopSourceStatus.make(source: source, health: decode(DesktopSourceHealth.self, json), devices: devices)
        }
        let lost = try XCTUnwrap(status(#"{"sourceId":"s","deviceId":"d2","state":"unavailable"}"#))
        XCTAssertEqual(lost.label, "Needs reconnecting")
        XCTAssertEqual(lost.kind, .attention)
        XCTAssertEqual(lost.problem, .reconnect(deviceId: "d2"))
        XCTAssertNotEqual(try status(#"{"sourceId":"s","deviceId":"d1","state":"synced"}"#)?.label, "Needs reconnecting")
    }

    func testSuggestionsHideConnectedDevicesAndRetainedSources() throws {
        let descriptors = try decode([DesktopDescriptor].self, SourceRenderFixtures.descriptorsJSON())
        func options(
            _ devices: String,
            sources: String = "[]",
            safari: DesktopSafariCaptureProgress = .init()
        ) throws
            -> DesktopSourceSuggestions {
            try DesktopSourceSuggestions(
                devices: decode([DesktopDevice].self, devices), sources: decode([DesktopSource].self, sources),
                descriptors: descriptors, capture: safari, assistant: false
            )
        }
        let connected = #"[{"id":"p","name":"Handset","kind":"ios","online":false},{"id":"b","name":"Browser","kind":"browser"}]"#
        XCTAssertEqual(try options(connected, safari: .init(extensionState: .on, pageSeen: true)).count, 0)
        let removed = #"[{"id":"p","name":"Handset","kind":"android","revokedAt":10}]"#
        XCTAssertEqual(try options(removed, safari: .init(extensionState: .off)).count, 3)
        let retained = """
        [{"id":"health:a","type":"health","accountId":"a","enabled":false,"deviceId":"p"},
         {"id":"web:b","type":"web","accountId":"b","enabled":true,"deviceId":"b"}]
        """
        XCTAssertEqual(try options(removed, sources: retained).count, 0)
        XCTAssertFalse(try options(#"[{"id":"p","name":"Handset","kind":"android"}]"#).phone)
    }

    func testAssistantSuggestionRequiresOAuthAndNoCurrentPrincipal() throws {
        func visible(_ principals: String, oauth: String = #"{"resource":"https://library.example.com/mcp"}"#) throws -> Bool {
            let access = try decode(DesktopAccessEnvelope.self, """
            {"principals":[\(principals)],"sources":[],"policyFamilies":[],"oauth":\(oauth)}
            """)
            return access.canConnectFirstAssistant
        }
        XCTAssertTrue(try visible(""))
        XCTAssertFalse(try visible("", oauth: "null"))
        XCTAssertTrue(try visible(#"{"id":"a","name":"Example","kind":"agent","grants":[],"revokedAt":1}"#))
        XCTAssertFalse(try visible(#"{"id":"a","name":"Example","kind":"agent","grants":[]}"#))
        XCTAssertEqual(DesktopSourceSuggestions.assistants, [.claude, .chatgpt, .grok, .muse, .antigravity, .openclaw, .hermes])
    }

    func testStarterSuggestionsIncludeQuickPairingEvenWhenItSortsLast() throws {
        let descriptors = try decode([DesktopDescriptor].self, """
        [
          {"id":"files","name":"Files","description":"Local","hasAuthFlow":false,"hasDiscover":false},
          {"id":"lab","name":"Lab","description":"Preview","hasAuthFlow":true,"hasDiscover":false,"authType":"qr","experimental":true},
          {"id":"chat","name":"Web Chat","description":"Scan","hasAuthFlow":true,"hasDiscover":false,"authType":"qr"}
        ]
        """)
        XCTAssertEqual(DesktopAddSourceCatalog.suggestions(descriptors, limit: 1).map(\.id), ["chat"])
        XCTAssertEqual(DesktopAddSourceCatalog.suggestions(descriptors).map(\.id), ["chat", "files"])
    }

    func testAddSourceCatalogGroupsByWhatEachDescriptorDeclares() throws {
        let descriptors = try decode([DesktopDescriptor].self, SourceRenderFixtures.descriptorsJSON())
        let byId = Dictionary(uniqueKeysWithValues: descriptors.map { ($0.id, $0) })
        XCTAssertEqual(try DesktopAddSourceCatalog.group(XCTUnwrap(byId["notes"])), .thisMac)
        XCTAssertEqual(try DesktopAddSourceCatalog.group(XCTUnwrap(byId["mail"])), .accounts)
        XCTAssertEqual(try DesktopAddSourceCatalog.group(XCTUnwrap(byId["health"])), .apps)
        XCTAssertEqual(try DesktopAddSourceCatalog.group(XCTUnwrap(byId["bookmarks"])), .experimental)
        XCTAssertEqual(
            DesktopAddSourceCatalog.choices(descriptors).map(\.id),
            ["mail", "messages", "notes", "calendar", "files", "tasks", "web", "bookmarks", "health"],
            "Ranked types first, in the order their descriptors ask for, then the rest by name"
        )
        XCTAssertEqual(
            DesktopAddSourceCatalog.suggestions(descriptors, limit: 4).map(\.id), ["mail", "messages", "notes", "calendar"]
        )
        XCTAssertFalse(DesktopAddSourceCatalog.suggestions(descriptors, limit: 20).contains { $0.experimental == true })
        XCTAssertEqual(DesktopAddSourceCatalog.browserCapture(descriptors)?.id, "web")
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

    func testSourcesTableShrinksAfterShowingAllColumns() async throws {
        var measured: CGFloat = 0
        let table = DesktopSourcesTable(lines: [], open: { _ in }) { _ in EmptyView() }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { measured = $0 }
        let hosting = NSHostingView(rootView: table)
        hosting.sizingOptions = []
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 300),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.contentView = hosting
        defer { window.contentView = nil }
        for width in [CGFloat(1100), 540, 960, 560] {
            window.setContentSize(NSSize(width: width, height: 300))
            let deadline = ContinuousClock.now + .seconds(2)
            repeat {
                hosting.layoutSubtreeIfNeeded()
                try await Task.sleep(for: .milliseconds(20))
            } while abs(measured - width) > 1 && ContinuousClock.now < deadline
            XCTAssertEqual(measured, width, accuracy: 1)
        }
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
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("sources-table", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("5 sources · 74,977 documents", in: hosting))
            let mail = try DesktopAccessibilityDriver.element("source-row-mail:maya", in: hosting).accessibilityLabel() ?? ""
            for fact in [
                "Mail",
                "maya.reeves@example.com",
                "Collecting",
                "Reading messages from 2024 · 42%",
                "18,204 emails",
                "87% searchable",
                "collected 1 hour ago",
                "newest item 30 minutes ago",
                "collected by This Mac",
            ] {
                XCTAssertTrue(mail.contains(fact), "The mail row says \(fact): \(mail)")
            }
            let files = try DesktopAccessibilityDriver.element("source-row-files:projects", in: hosting).accessibilityLabel() ?? ""
            XCTAssertTrue(files.contains("Project archive"))
            XCTAssertFalse(files.contains("folder-0001"))
            XCTAssertTrue(files.contains("Paused"))
            XCTAssertFalse(files.contains("searchable"), "Nothing indexed is said only as a dash")
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("local", in: hosting), "Internal account keys stay hidden")
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Refresh", in: hosting))
            let adds = try DesktopAccessibilityDriver.elements(in: hosting)
                .filter { ($0.accessibilityIdentifier() ?? "").hasPrefix("add-source") }
            XCTAssertEqual(adds.compactMap { $0.accessibilityIdentifier() }, ["add-source"], "One Add a source action")
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("sources-browser-extension", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-actions-mail:maya", in: hosting))
            XCTAssertNil(try DesktopAccessibilityDriver.elements(in: hosting).first {
                ($0.accessibilityIdentifier() ?? "").hasPrefix("source-fix-")
            }, "Nothing needs the person")
        }
    }

    func testTheSummarySaysHowFarPicturesAre() async throws {
        let documents = #""documents":{"total":200}"#
        for (extra, name, label) in [
            (#","imageSearch":{"state":"indexing","images":300,"embedded":190,"failed":9}"#, "reading", "Reading pictures 66%"),
            (
                #","imageSearch":{"state":"ready","images":300},"imageCaptions":{"state":"describing","images":300,"described":50,"waiting":50}"#,
                "describing", "Describing pictures 50%"
            ),
            ("", "older-library", "All up to date"),
        ] {
            let library = try SourceRenderFixtures.library(
                sources: "[\(SourceRenderFixtures.source("notes:local", "notes", account: "local"))]", routes: ["/status": "{\(documents)\(extra)}"]
            )
            defer { library.close() }
            let store = await store(library.api)
            let counts = try await library.api.sourceCounts(sources: store.sources, descriptors: store.descriptors)
            let statuses = try SourceRenderFixtures.health(messagesNeedAccess: false).filter { $0.sourceId == "notes:local" }
            try await DesktopSnapshotRenderer.render(
                NavigationStack {
                    DesktopSourcesView(
                        initialHealth: DesktopSourceHealthMonitor(initialStatuses: statuses), initialCounts: counts, observeHealth: false
                    )
                }.environment(store),
                name: "sources-pictures-" + name,
                size: CGSize(width: 1000, height: 420)
            ) { hosting in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(label, in: hosting), name)
            }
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

    private func joinedCatalog(port: Int = 17604, token: String = "fixture", collector: String = "collector") throws -> DesktopState {
        try decode(DesktopState.self, #"""
        {"phase":"ready","mode":"joined","installationId":"desktop-0000000000000001","encrypted":true,"collecting":true,
         "connection":{"url":"http://127.0.0.1:\#(port)","token":"\#(token)","deviceId":"viewer","collectorDeviceId":"\#(collector)",
         "capture":{"url":"https://library.example.com","fingerprint":"fixture"}}}
        """#)
    }

    func testAddSourceKeepsSearchButDropsAPIWhileJoinedLibraryReconnects() throws {
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.state = try joinedCatalog()
        store.destination = .sources
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        store.api = library.api
        store.sourceCatalog = DesktopSourceCatalogSelection(query: "cal")
        store.state = DesktopState(phase: .waiting, mode: "joined", collecting: true)
        XCTAssertNil(store.api)
        XCTAssertNil(store.apiContext)
        store.state = try joinedCatalog(port: 17605)
        XCTAssertEqual(store.sourceCatalog?.query, "cal")
        store.destination = .ask
        XCTAssertNil(store.sourceCatalog)
    }

    func testAddSourceDoesNotResumeAcrossIdentityChangesOrLongDisconnects() throws {
        let ready = try joinedCatalog()
        let waiting = DesktopState(phase: .waiting, mode: "joined", collecting: true)
        let start = SuspendingClock.now
        for other in [
            try joinedCatalog(token: "replaced"),
            try joinedCatalog(collector: "replacement"),
            DesktopState(phase: .waiting, mode: "joined", installationId: "desktop-0000000000000002"),
            DesktopState(phase: .waiting, mode: "joined", pending: "update"),
            DesktopState(phase: .error, mode: "joined", pairingRepairRequired: true),
            DesktopState(phase: .accountRequired)
        ] {
            let selection = DesktopSourceCatalogSelection()
            XCTAssertTrue(selection.follows(waiting, from: ready, at: start))
            XCTAssertFalse(selection.follows(other, from: waiting, at: start + .seconds(2)))
        }
        let selection = DesktopSourceCatalogSelection()
        XCTAssertTrue(selection.follows(waiting, from: ready, at: start))
        XCTAssertTrue(selection.follows(waiting, from: waiting, at: start + .seconds(30)))
        XCTAssertFalse(selection.follows(ready, from: waiting, at: start + .seconds(46)))
    }

    func testAddSourceSearchWaitsForCollectorsEvenWhenGatewayAdvertisesASource() async throws {
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.descriptors = try decode([DesktopDescriptor].self, #"""
        [{"id":"example","name":"Example","description":"Example","gatewayHosted":true,"hasAuthFlow":false,"hasDiscover":false}]
        """#)
        XCTAssertTrue(store.findingSources)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopAddSourceFilteredFixture() }.environment(store),
            name: "add-source-waiting",
            size: CGSize(width: 1000, height: 550)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Finding available sources", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("No source matches “cal”", in: hosting))
        }
    }

    func testAddSourceGridAndFilter() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        XCTAssertFalse(store.findingSources)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopAddSourcePage() }.environment(store),
            name: "add-source-grid",
            size: CGSize(width: 1000, height: 820)
        ) { hosting in
            for id in ["mail", "messages", "notes", "calendar", "files", "health", "bookmarks", "tasks"] {
                XCTAssertNoThrow(try DesktopAccessibilityDriver.element("add-source-\(id)", in: hosting))
            }
            let mail = try DesktopAccessibilityDriver.element("add-source-mail", in: hosting)
            XCTAssertEqual(mail.accessibilityLabel(), "Mail, added")
            let frame = mail.accessibilityFrame()
            XCTAssertGreaterThanOrEqual(frame.width, 139)
            XCTAssertLessThan(frame.width, 160, "Six tiles fit across the source picker")
            XCTAssertGreaterThanOrEqual(frame.height, 107)
            XCTAssertLessThan(frame.height, 120)
            for group in ["On your computer", "Online accounts", "Apps and devices", "Experimental"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(group, in: hosting))
            }
            try DesktopAccessibilityDriver.press("add-source-devices", in: hosting)
            XCTAssertEqual(store.destination, .devices, "What this library has no device for begins with connecting one")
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

    /// A type that is there opens what there is of it: its one source, or the list of its accounts.
    func testAddSourceOpensWhatIsThereAlready() async throws {
        let sources = "[" + [
            SourceRenderFixtures.source("mail:maya", "mail", account: "maya.reeves@example.com"),
            SourceRenderFixtures.source("mail:team", "mail", account: "team@example.org"),
            SourceRenderFixtures.source("notes:local", "notes", account: "local", enabled: false),
        ].joined(separator: ",") + "]"
        let library = try SourceRenderFixtures.library(sources: sources)
        defer { library.close() }
        let store = await store(library.api)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopAddSourcePage() }.environment(store), name: "add-source-added", size: CGSize(width: 1000, height: 820)
        ) { hosting in
            @MainActor func status(_ id: String) throws -> String? {
                try DesktopAccessibilityDriver.element("add-source-\(id)", in: hosting).accessibilityTextValue()
            }
            XCTAssertEqual(try status("mail"), "2 accounts added")
            XCTAssertEqual(try status("notes"), "Paused")
            XCTAssertEqual(try status("calendar"), "Add")
        }
        let mail = try XCTUnwrap(store.descriptors.first { $0.id == "mail" })
        let statuses = try SourceRenderFixtures.health(messagesNeedAccess: false)
        try await DesktopSnapshotRenderer.render(
            NavigationStack {
                DesktopAddedSourcesPage(descriptor: mail, health: DesktopSourceHealthMonitor(initialStatuses: statuses))
            }.environment(store),
            name: "added-sources",
            size: CGSize(width: 1000, height: 520)
        ) { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("added-source-mail:maya", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("added-source-mail:team", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("added-sources-another", in: hosting))
        }
        try await checkDesktopNestedPage(
            DesktopAddSourcePage(), store: store, action: "add-source-notes", destination: "Notes is paused"
        )
        try await checkDesktopNestedPage(
            DesktopAddSourcePage(), store: store, action: "add-source-mail", destination: "team@example.org",
            childPages: [("added-source-mail:maya", "Manage")]
        )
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
        // The page reads its Omnesis settings when it appears; a render does not wait for that read.
        await flow.omnesisSettings.load()
        XCTAssertNil(flow.omnesisSettings.loadError)
        let health = try DesktopSourceHealthMonitor(initialStatuses: SourceRenderFixtures.health(messagesNeedAccess: false))
        try await DesktopSnapshotRenderer.render(
            NavigationStack {
                DesktopSourceSettingsView(flow: flow, health: health, live: DesktopSourcesLive(counts: SourceRenderFixtures.counts))
            }.environment(store),
            name: "source-detail",
            size: CGSize(width: 1000, height: 1200)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("This Mac", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("18,204", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Folders to collect", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-setting-syncInterval", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-settings-collect", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-settings-another-account", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-settings-remove", in: hosting))
            let buttons = try DesktopAccessibilityDriver.elements(in: hosting).filter { $0.accessibilityRole() == .button }
                .compactMap { $0.accessibilityTextValue() ?? $0.accessibilityLabel() }
            XCTAssertFalse(buttons.contains("Done"))
            XCTAssertFalse(buttons.contains("Refresh settings"))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("local store", in: hosting))
        }
        flow.cancelPresentation()
    }

    func testRowActionsFollowTheBrowsersOrder() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let shared = try decode(
            DesktopSource.self,
            #"{"id":"notes:shared","type":"notes","accountId":"local","enabled":true,"deviceId":"local","members":["local","studio"],"multiDeviceMode":"replicated","joinCandidates":["spare"]}"#
        )
        XCTAssertTrue(DesktopSourceMember.shared(shared))
        XCTAssertFalse(try DesktopSourceMember.shared(XCTUnwrap(store.sources.first { $0.id == "mail:maya" })))
        XCTAssertEqual(DesktopSourceAction.join("spare").failureTitle("Notes"), "Couldn’t add a computer to Notes")
        XCTAssertEqual(DesktopSourceAction.detach("studio").failureTitle("Notes"), "Couldn’t stop collecting Notes there")
    }

    func testTableDropsLeastNeededColumnsFirstOnNarrowWindows() {
        XCTAssertEqual(DesktopSourcesTableColumn.fitting(2000), DesktopSourcesTableColumn.allCases)
        let narrow = DesktopSourcesTableColumn.fitting(780)
        XCTAssertTrue(narrow.contains(.state))
        XCTAssertFalse(narrow.contains(.lastActivity))
        XCTAssertEqual(DesktopSourcesTableColumn.fitting(300), [.state])
    }

    func testEmptySourcesOffersOneAddActionAndRankedStarts() async throws {
        let library = try SourceRenderFixtures.library(sources: "[]")
        defer { library.close() }
        let store = await store(library.api)
        XCTAssertTrue(store.sources.isEmpty)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopSourcesView(observeHealth: false) }.environment(store),
            name: "sources-empty-start",
            size: CGSize(width: 1000, height: 760)
        ) { hosting in
            let adds = try DesktopAccessibilityDriver.elements(in: hosting)
                .filter { ($0.accessibilityIdentifier() ?? "").hasPrefix("add-source") }
            XCTAssertEqual(adds.compactMap { $0.accessibilityIdentifier() }, ["add-source-empty"], "One Add a source action")
            let starts = try DesktopAccessibilityDriver.elements(in: hosting)
                .compactMap { $0.accessibilityIdentifier() }.filter { $0.hasPrefix("sources-start-") }
            // The tiles follow `DesktopAddSourceCatalog.suggestions`, whose order is checked above.
            XCTAssertEqual(Set(starts), Set(DesktopAddSourceCatalog.suggestions(store.descriptors).map { "sources-start-\($0.id)" }))
            XCTAssertFalse(starts.contains("sources-start-bookmarks"), "Experimental types are not suggested")
            XCTAssertEqual(try DesktopAccessibilityDriver.element("sources-start-mail", in: hosting).accessibilityRole(), .button)
        }
    }

    func testBrowserExtensionSetupLinksTheStoreAndPairsInPlace() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let web = try XCTUnwrap(DesktopAddSourceCatalog.browserCapture(store.descriptors))
        let pairing = DesktopCodePairing(code: PendingPairing(
            pairingCode: "B4R-71K",
            expiresAt: Int64(Date().timeIntervalSince1970 * 1000) + 540_000
        ))
        try await DesktopSnapshotRenderer.render(
            NavigationStack {
                ScrollView {
                    SourceCompanionGuideView(
                        descriptor: web, openLink: { _ in }, pairingModel: pairing,
                        safariCapture: DesktopSafariCapture(preview: .init(extensionState: .off, skipped: true))
                    ).padding(32)
                }
            }.environment(store),
            name: "source-browser-extension",
            size: CGSize(width: 760, height: 880)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.element("safari-capture-tile", in: hosting).isAccessibilityEnabled())
            XCTAssertEqual(try DesktopAccessibilityDriver.element("source-guide-link-0", in: hosting).accessibilityRole(), .button)
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Install Browser Extension", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Already installed? Pair it", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("B4R-71K", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("docs", in: hosting))
        }
    }

    func testConnectADeviceOffersNoBrowserCodeTheExtensionWouldRefuse() {
        XCTAssertFalse(DesktopAddDeviceView.offered.contains(.portal))
        XCTAssertTrue(DesktopAddDeviceView.offered.contains(.browser))
    }

    func testBrowserSignInIsOneButtonThenAWaitAndAsksForTheLinkOnlyWhenNeeded() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let mail = try XCTUnwrap(store.descriptors.first { $0.id == "mail" })
        let auth = try decode(
            AuthSnapshot.self,
            #"{"state":"awaiting-user","pendingChallenge":{"id":"q","expectsAnswer":true,"challenge":{"kind":"redirect","title":"Allow Omnesis to read your mail","instructions":"Sign in and approve the access Omnesis asks for.","url":"https://accounts.example.com/authorize","via":"loopback"}}}"#
        )
        func render(
            _ name: String,
            host: String? = nil,
            openedAt: Date? = nil,
            stalled: Bool = false,
            validate: @escaping (NSView) throws -> Void
        ) async throws {
            let flow = DesktopSourceFlow(descriptor: mail, api: library.api, hostId: host)
            flow.auth = auth
            try await DesktopSnapshotRenderer.render(
                NavigationStack {
                    VStack(alignment: .leading, spacing: 16) {
                        SourceSignInStep(flow: flow, auth: auth, openedAt: openedAt, redirectStalled: stalled)
                    }.frame(width: 600).padding(32).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                }.environment(store),
                name: name,
                size: CGSize(width: 700, height: 560),
                validate: validate
            )
        }
        try await render("source-sign-in-start") { hosting in
            let open = try DesktopAccessibilityDriver.element("source-auth-open", in: hosting)
            XCTAssertEqual(open.accessibilityRole(), .button)
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Sign In with Example Mail", in: hosting))
            XCTAssertNil(
                try DesktopAccessibilityDriver.elements(in: hosting).first { $0.accessibilityIdentifier() == "source-auth-answer" },
                "No link to paste by default"
            )
        }
        try await render("source-sign-in-waiting", openedAt: Date()) { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-auth-waiting", in: hosting))
            XCTAssertNil(try DesktopAccessibilityDriver.elements(in: hosting)
                .first { $0.accessibilityIdentifier() == "source-auth-answer" })
            XCTAssertNil(try DesktopAccessibilityDriver.elements(in: hosting).first { $0.accessibilityIdentifier() == "source-auth-open" })
        }
        try await render("source-sign-in-stalled", openedAt: Date().addingTimeInterval(-120), stalled: true) { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-auth-answer", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Did your browser show an error page?", in: hosting))
        }
        try await render("source-sign-in-elsewhere", host: "studio") { hosting in
            let shown = Set(try DesktopAccessibilityDriver.elements(in: hosting).compactMap { $0.accessibilityIdentifier() })
            XCTAssertTrue(shown.isSuperset(of: ["source-auth-copy-link", "source-auth-paste"]))
            XCTAssertTrue(shown.isDisjoint(with: ["source-auth-open", "source-auth-answer"]), "Pasting is a choice of its own")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Sign in on", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Paste it yourself", in: hosting))
        }
    }

    func testASignInForAnotherComputerComesBackToThisMacAndKeepsPastingFoldedAway() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let mail = try XCTUnwrap(store.descriptors.first { $0.id == "mail" })
        let auth = try decode(
            AuthSnapshot.self,
            #"{"state":"awaiting-user","pendingChallenge":{"id":"q","expectsAnswer":true,"challenge":{"kind":"redirect","title":"Allow Omnesis to read your mail","instructions":"Sign in and approve the access Omnesis asks for.","url":"https://accounts.example.com/authorize?state=s&redirect_uri=http%3A%2F%2Flocalhost%3A38518%2Fcb","via":"loopback","catchable":true}}}"#
        )
        let states: [(name: String, openedAt: Date?, ways: Bool, paste: Bool, shown: Set<String>)] = [
            ("start", nil, false, false, ["source-auth-open"]),
            ("waiting", Date(), false, false, ["source-auth-waiting", "source-auth-reopen", "source-auth-paste-instead"]),
            ("ways", Date(), true, false, [
                "source-auth-waiting", "source-auth-reopen", "source-auth-paste-instead", "source-auth-paste",
            ]),
            ("paste", Date(), true, true, [
                "source-auth-waiting", "source-auth-paste-instead", "source-auth-paste", "source-auth-open", "source-auth-answer",
                "source-auth-submit",
            ]),
        ]
        for state in states {
            let flow = DesktopSourceFlow(descriptor: mail, api: library.api, hostId: "studio")
            flow.auth = auth
            try await DesktopSnapshotRenderer.render(
                NavigationStack {
                    VStack(alignment: .leading, spacing: 16) {
                        SourceSignInStep(flow: flow, auth: auth, openedAt: state.openedAt, showingWays: state.ways, pasting: state.paste)
                    }.frame(width: 600).padding(32).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                }.environment(store),
                name: "source-sign-in-here-\(state.name)",
                size: CGSize(width: 700, height: 560)
            ) { hosting in
                let shown = try DesktopAccessibilityDriver.elements(in: hosting).compactMap { $0.accessibilityIdentifier() }
                XCTAssertEqual(Set(shown.filter { $0.hasPrefix("source-auth-") }), state.shown, state.name)
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("Sign in on", in: hosting))
            }
        }
    }

    func testAnotherWayIsOfferedWhereTheSignInDidNotComeBack() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let mail = try XCTUnwrap(store.descriptors.first { $0.id == "mail" })
        for (name, via, ways, offered) in [
            ("waiting", "gateway", false, false), ("stuck", "gateway", true, true), ("elsewhere", "loopback", false, true),
        ] {
            let auth = try decode(
                AuthSnapshot.self,
                #"{"state":"awaiting-user","pendingChallenge":{"id":"q","expectsAnswer":true,"challenge":{"kind":"redirect","title":"Allow Omnesis to read your mail","instructions":"Sign in and approve the access Omnesis asks for.","url":"https://accounts.example.com/authorize","via":"\#(via)","otherWay":["way-1"],"catchable":true}}}"#
            )
            let flow = DesktopSourceFlow(descriptor: mail, api: library.api, hostId: "studio")
            flow.auth = auth
            try await DesktopSnapshotRenderer.render(
                NavigationStack {
                    VStack(alignment: .leading, spacing: 16) {
                        SourceSignInStep(flow: flow, auth: auth, openedAt: Date(), showingWays: ways)
                    }.frame(width: 600).padding(32).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                }.environment(store),
                name: "source-sign-in-another-way-\(name)",
                size: CGSize(width: 700, height: 600)
            ) { hosting in
                let shown = try DesktopAccessibilityDriver.elements(in: hosting).compactMap { $0.accessibilityIdentifier() }
                XCTAssertEqual(shown.contains("source-auth-other-way"), offered, name)
                XCTAssertEqual(shown.contains("source-auth-paste"), offered, name)
                XCTAssertFalse(shown.contains("source-auth-answer"), name)
            }
        }
    }

    func testTheWaysAreListedAndTheOneInUseCannotBePressed() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let mail = try XCTUnwrap(store.descriptors.first { $0.id == "mail" })
        func challenge(_ via: String, current: Int) -> String {
            let ways = [
                ("gateway", "https://library.example.com/oauth/callback"), ("page", "https://signin.example.com/return"),
                ("loopback", "http://localhost:3103/callback"),
            ].enumerated().map { index, way in
                #"{"via":"\#(way.0)","address":"\#(way.1)","skip":["w"],"current":\#(index == current),"passedOver":\#(index == 0)}"#
            }.joined(separator: ",")
            return #"{"state":"awaiting-user","pendingChallenge":{"id":"q","expectsAnswer":true,"challenge":{"kind":"redirect","title":"Allow Omnesis to read your mail","url":"https://accounts.example.com/authorize","via":"\#(via)","ways":[\#(ways)],"catchable":true}}}"#
        }
        for (name, via, current, pasting) in [
            ("listed", "page", 1, false), ("pasting", "page", 1, true), ("elsewhere", "loopback", 2, false),
        ] {
            let auth = try decode(AuthSnapshot.self, challenge(via, current: current))
            let flow = DesktopSourceFlow(descriptor: mail, api: library.api, hostId: "studio")
            flow.auth = auth
            try await DesktopSnapshotRenderer.render(
                NavigationStack {
                    VStack(alignment: .leading, spacing: 16) {
                        SourceSignInStep(flow: flow, auth: auth, openedAt: Date(), showingWays: true, pasting: pasting)
                    }.frame(width: 600).padding(32).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                }.environment(store),
                name: "source-sign-in-ways-\(name)",
                size: CGSize(width: 700, height: 680)
            ) { hosting in
                for row in 0 ..< 3 {
                    let element = try DesktopAccessibilityDriver.element("source-auth-way-\(row + 1)", in: hosting)
                    XCTAssertEqual(element.accessibilityRole() == .button, row != current, "\(name) \(row)")
                }
                for text in ["Your gateway", "Omnesis sign-in page", "Skipped last time", "Paste it yourself"] {
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains(text, in: hosting), text)
                }
                XCTAssertEqual(try DesktopAccessibilityDriver.contains("Using this one", in: hosting), !pasting, name)
                XCTAssertEqual(try DesktopAccessibilityDriver.contains("This Mac", in: hosting), via == "page")
                let shown = Set(try DesktopAccessibilityDriver.elements(in: hosting).compactMap { $0.accessibilityIdentifier() })
                XCTAssertEqual(shown.contains("source-auth-open"), pasting)
                XCTAssertFalse(shown.contains("source-auth-open") && shown.contains("source-auth-reopen"))
            }
        }
    }

    func testAReturnAddressIsChosenOnItsStepAndNeverTyped() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let descriptor = try decode(
            DesktopDescriptor.self,
            #"{"id":"invented-mail","name":"Invented Mail","description":"Mail from an invented provider","hasAuthFlow":true,"hasDiscover":false,"provider":{"id":"invented","name":"Example Cloud"},"devices":[{"id":"local","name":"This Mac"}],"credentials":{"fileKey":"invented","required":true,"fields":[{"name":"client_id","label":"Client ID"},{"name":"address","label":"Return address","hidden":true,"default":"https://library.example.com/oauth/callback","options":[{"value":"https://library.example.com/oauth/callback","label":"library.example.com"},{"value":"https://signin.example.com/return","label":"signin.example.com"}]}],"wizard":{"intro":"Omnesis needs a client ID.","why":"The provider reviews apps that read mail.","estMinutes":5,"steps":[{"kind":"instruction","title":"Create a project","body":"Any name will do."},{"kind":"open-url","title":"Create the client","body":"Choose **Web app** and paste `https://library.example.com/oauth/callback` as its redirect address.","choose":"address","url":"https://console.cloud.example.com/credentials"}]}}}"#
        )
        let flow = DesktopSourceFlow(descriptor: descriptor, api: library.api)
        flow.credentialsStep = 1
        flow.credentials = ["address": "https://signin.example.com/return"]
        try await DesktopSnapshotRenderer.render(
            NavigationStack { SourceCredentialsView(flow: flow).padding(32).frame(width: 640) }.environment(store),
            name: "source-credentials-choice",
            size: CGSize(width: 700, height: 460)
        ) { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-credentials-choice", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("https://signin.example.com/return", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("https://library.example.com/oauth/callback", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Copy https://signin.example.com/return", in: hosting))
        }
        flow.credentialsStep = 2
        try await DesktopSnapshotRenderer.render(
            NavigationStack { SourceCredentialsView(flow: flow).padding(32).frame(width: 640) }.environment(store),
            name: "source-credentials-hidden",
            size: CGSize(width: 700, height: 400)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Paste your Client ID", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Return address", in: hosting))
        }
    }

    func testEveryValueToEnterElsewhereHasACopyButton() async throws {
        let list = "Add every **address**:\n`http://localhost:3103/callback`\n  • `https://signin.example.com/return`\n\nThen click **Create**."
        XCTAssertEqual(SourceStepText.parts(list), [
            .text("Add every **address**:"),
            .line("`http://localhost:3103/callback`", value: "http://localhost:3103/callback"),
            .line("  • `https://signin.example.com/return`", value: "https://signin.example.com/return"),
            .text("Then click **Create**."),
        ])
        XCTAssertEqual(SourceStepText.parts("Enter `a.example.com`,\nthen `b.example.com`."), [
            .text("Enter `a.example.com`,\nthen `b.example.com`."), .value("a.example.com"), .value("b.example.com"),
        ])
        XCTAssertEqual(SourceStepText.parts("One.\n\nTwo."), [.text("One.\n\nTwo.")])
        try await DesktopSnapshotRenderer.render(
            SourceStepText(text: list).padding(32).frame(width: 640),
            name: "source-credentials-values",
            size: CGSize(width: 700, height: 300)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Copy http://localhost:3103/callback", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Copy https://signin.example.com/return", in: hosting))
        }
    }

    func testCredentialStepsOpenEachPageThenAskForTheNamedValues() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let descriptor = try decode(
            DesktopDescriptor.self,
            #"{"id":"invented-mail","name":"Invented Mail","description":"Mail from an invented provider","hasAuthFlow":true,"hasDiscover":false,"provider":{"id":"invented","name":"Example Cloud"},"devices":[{"id":"local","name":"This Mac"}],"credentials":{"fileKey":"invented","required":true,"fields":[{"name":"client_id","label":"Client ID","placeholder":"1234-abc.example.com","pattern":"^[0-9]+-[a-z]+\\.example\\.com$","patternHint":"Looks like 1234-abc.example.com"},{"name":"client_secret","label":"Client secret","secret":true}],"wizard":{"intro":"Omnesis needs a client ID and a client secret from a free project of your own.","why":"The provider reviews apps that read mail; a project of your own reads only your account.","estMinutes":5,"steps":[{"kind":"open-url","title":"Create a project","body":"Open the console and create a project with any name.","url":"https://console.cloud.example.com/projectcreate"},{"kind":"open-url","title":"Create the client","body":"Choose **Desktop app**, then **Create**.","url":"https://console.cloud.example.com/credentials"}]}}}"#
        )
        XCTAssertEqual(try SourceCredentialsView.names(XCTUnwrap(descriptor.credentials).fields), "Client ID and Client secret")
        XCTAssertEqual(SourceCredentialsView.siteName("console.cloud.example.com"), "Example Cloud")
        let first = DesktopSourceFlow(descriptor: descriptor, api: library.api)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { SourceCredentialsView(flow: first).padding(32).frame(width: 640) }.environment(store),
            name: "source-credentials-step",
            size: CGSize(width: 700, height: 560)
        ) { hosting in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-credentials-why", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Open Example Cloud", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Step 1 of 2", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("docs", in: hosting))
        }
        let pasting = DesktopSourceFlow(descriptor: descriptor, api: library.api)
        pasting.credentialsStep = 2
        pasting.credentials = ["client_id": "not-a-client-id"]
        try await DesktopSnapshotRenderer.render(
            NavigationStack { SourceCredentialsView(flow: pasting).padding(32).frame(width: 640) }.environment(store),
            name: "source-credentials-paste",
            size: CGSize(width: 700, height: 520)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Paste your Client ID and Client secret", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Looks like 1234-abc.example.com", in: hosting))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("source-credentials-steps", in: hosting))
        }
    }

    func testRecentItemsAndHistoryImportPages() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = await store(library.api)
        let mail = try XCTUnwrap(store.sources.first { $0.id == "mail:maya" })
        let client = SearchClient(baseURL: library.api.connection.url, token: library.api.connection.token, session: library.api.session)
        guard case .documents(let recent) = try await client.recentItems(sourceId: mail.id, limit: 50).content else {
            return XCTFail("The invented library lists recent mail")
        }
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopSourceRecentPage(source: mail, name: "Mail", documents: recent) }.environment(store),
            name: "source-recent-items",
            size: CGSize(width: 1000, height: 560)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Q4 budget review", in: hosting))
        }
        let spec = try decode(
            DesktopDescriptor.HistoryImport.self,
            #"{"label":"Import full history","description":"Read an older backup into your library.","fields":[{"key":"kind","label":"Backup from","type":"select","required":true,"options":[{"value":"phone","label":"A phone backup"},{"value":"export","label":"An export file"}]},{"key":"folder","label":"Backup folder","type":"directory","required":true,"when":{"field":"kind","equals":"phone"}},{"key":"file","label":"Export file","type":"file","required":true,"when":{"field":"kind","equals":"export"}},{"key":"password","label":"Backup password","type":"secret"}]}"#
        )
        XCTAssertEqual(DesktopHistoryImport.visible(spec.fields, values: ["kind": "phone"]).map(\.key), ["kind", "folder", "password"])
        XCTAssertTrue(DesktopHistoryImport.missingRequired(spec.fields, values: ["kind": "phone"]))
        XCTAssertFalse(DesktopHistoryImport.missingRequired(spec.fields, values: ["kind": "phone", "folder": "/Backups"]))
        XCTAssertEqual(
            DesktopHistoryImport.submission(spec.fields, values: ["kind": "phone", "folder": "/Backups", "file": "/stale.zip"]),
            ["kind": "phone", "folder": "/Backups"], "A hidden branch sends nothing"
        )
        let descriptor = try XCTUnwrap(store.descriptors.first { $0.id == "mail" })
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopHistoryImportPage(source: mail, descriptor: descriptor, spec: spec, api: library.api) }
                .environment(store),
            name: "source-history-import",
            size: CGSize(width: 1000, height: 620)
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Backup folder", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Export file", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.element("history-import-start", in: hosting).isAccessibilityEnabled())
        }
    }

    func testSharedFullDiskAccessKeepsSeparateChecksAndOneAction() async throws {
        let descriptors = SourceRenderFixtures.descriptorsJSON().replacingOccurrences(
            of: #""unitName":"notes""#,
            with: #""unitName":"notes","permissionRequirements":\#(SourceRenderFixtures.fullDiskAccess)"#
        )
        let library = try SourceRenderFixtures.library(permission: "unavailable", routes: [
            "/admin/sources/descriptors": #"{"deviceId":"local","items":\#(descriptors)}"#,
        ])
        defer { library.close() }
        let store = await store(library.api)
        await store.refreshPrerequisiteMetadata()
        let targets = store.requiredAccessTargets.filter { ["messages", "notes"].contains($0.descriptorId) }
        XCTAssertEqual(targets.count, 2)
        store.collectionAccess.configure(targets: targets, api: library.api, context: store.permissionContext)
        for flow in store.collectionAccess.flows.values {
            await flow.check(api: library.api)
            XCTAssertEqual(flow.shownState, .checking)
        }
        for denied in [false, true] {
            if denied {
                for flow in store.collectionAccess.flows.values {
                    flow.observeDenial(scopeDigest: String(repeating: "a", count: 64), checkedAt: "2030-01-01T12:00:00Z")
                }
            }
            try await DesktopSnapshotRenderer.render(
                NavigationStack { DesktopAccessCoach() }.environment(store),
                name: denied ? "access-group-denied" : "access-group-starting",
                size: CGSize(width: 960, height: 480)
            ) { hosting in
                let buttons = try DesktopAccessibilityDriver.elements(in: hosting).filter {
                    $0.accessibilityRole() == .button && $0.accessibilityIdentifier() == "collection-access-settings"
                }
                XCTAssertEqual(buttons.count, denied ? 1 : 0)
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(denied ? "Full Disk Access" : "Checking access", in: hosting))
            }
            XCTAssertFalse(store.collectionAccess.ready)
        }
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
        DesktopAddSourcePage(selection: DesktopSourceCatalogSelection(query: "cal"))
    }
}
