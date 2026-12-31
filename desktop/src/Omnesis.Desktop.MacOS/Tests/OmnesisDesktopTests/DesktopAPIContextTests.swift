// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopAPIContextTests: XCTestCase {
    func testActualAppearancePickerMenuPersistsChoicesAndRemountsWithoutWritingTheBindingDirectly() async throws {
        @MainActor final class ActionReceipt { var count = 0 }
        let receipt = ActionReceipt()
        let suite = "dev.omnesis.picker-action-tests." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        var windows: [NSWindow] = []
        var menus: [NSMenu] = []
        var observers: [NSObjectProtocol] = []
        defer {
            observers.forEach { NotificationCenter.default.removeObserver($0) }
            menus.forEach { $0.cancelTracking() }
            for window in windows {
                window.contentView = nil
                window.close()
            }
            defaults.removePersistentDomain(forName: suite)
        }
        @MainActor func mountPicker() -> (window: NSWindow, host: NSView) {
            let host = NSHostingView(rootView: DesktopAppearancePicker().padding(24)
                .omnesisTheme().defaultAppStorage(defaults))
            host.frame = NSRect(x: 0, y: 0, width: 520, height: 240)
            let window = NSWindow(
                contentRect: host.frame,
                styleMask: [.titled, .closable],
                backing: .buffered,
                defer: false
            )
            window.isReleasedWhenClosed = false
            window.contentView = host
            windows.append(window)
            window.center()
            window.makeKeyAndOrderFront(nil)
            return (window, host)
        }
        @MainActor func picker(in mounted: (window: NSWindow, host: NSView)) throws -> (NSPopUpButton, NSCell, NSMenu) {
            let identified = try DesktopAccessibilityDriver.element("desktop-appearance", in: mounted.host)
            let cell = try XCTUnwrap(identified.object as? NSCell, "Observe the actual identified native picker cell")
            let picker = try XCTUnwrap(cell.controlView as? NSPopUpButton)
            let menu = try XCTUnwrap(picker.menu)
            XCTAssertTrue(picker.window === mounted.window && picker.isDescendant(of: mounted.host))
            XCTAssertTrue(picker.cell === cell && cell.controlView === picker)
            XCTAssertEqual(identified.accessibilityRole(), .popUpButton)
            XCTAssertTrue(identified.isAccessibilityEnabled())
            let frame = identified.accessibilityFrame()
            XCTAssertGreaterThan(frame.width, 0)
            XCTAssertGreaterThan(frame.height, 0)
            XCTAssertTrue(mounted.window.frame.contains(frame))
            if !menus.contains(where: { $0 === menu }) {
                menus.append(menu)
                observers.append(NotificationCenter.default.addObserver(
                    forName: NSMenu.didSendActionNotification, object: menu, queue: .main
                ) { _ in MainActor.assumeIsolated { receipt.count += 1 } })
            }
            return (picker, cell, menu)
        }
        let mounted = mountPicker()
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait { (try? DesktopAccessibilityDriver.element("desktop-appearance", in: mounted.host)) != nil }
        let initial = try picker(in: mounted)
        XCTAssertEqual(initial.0.titleOfSelectedItem, "System")
        XCTAssertNil(
            defaults.persistentDomain(forName: suite)?[DesktopAppearance.storageKey],
            "Merely mounting a default System picker must not persist a selection"
        )
        XCTAssertEqual(receipt.count, 0)
        var expectedActions = 0
        for mode in [DesktopAppearance.light, .dark, .system, .dark] {
            let (control, cell, menu) = try picker(in: mounted)
            let selection = DesktopOwnedPopupTracking(
                picker: control,
                cell: cell,
                menu: menu,
                root: mounted.host,
                window: mounted.window,
                title: mode.title
            )
            try await selection.select()
            expectedActions += 1
            try await wait {
                let stored = defaults.persistentDomain(forName: suite)?[DesktopAppearance.storageKey] as? String
                let expectedAppearance: NSAppearance.Name? = mode == .system
                    ? NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua])
                    : (mode == .light ? .aqua : .darkAqua)
                return stored == mode.rawValue && control.titleOfSelectedItem == mode.title &&
                    mounted.window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == expectedAppearance &&
                    (mode != .system || mounted.window.appearance == nil)
            }
            XCTAssertEqual(receipt.count, expectedActions, "Each actual menu selection must dispatch exactly one action")
            XCTAssertTrue(control.window === mounted.window && mounted.window.contentView === mounted.host)
        }
        XCTAssertEqual(expectedActions, 4)
        XCTAssertEqual(receipt.count, 4)
        mounted.window.contentView = nil
        mounted.window.close()
        let remounted = mountPicker()
        XCTAssertFalse(remounted.window === mounted.window)
        try await wait { (try? DesktopAccessibilityDriver.element("desktop-appearance", in: remounted.host)) != nil }
        let restored = try picker(in: remounted)
        try await wait {
            restored.0.titleOfSelectedItem == "Dark" &&
                remounted.window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        }
        XCTAssertEqual(defaults.persistentDomain(forName: suite)?[DesktopAppearance.storageKey] as? String, "dark")
        XCTAssertEqual(receipt.count, 4, "Remounting must not dispatch another observed menu action")
    }

    @MainActor
    private final class ObservationResources {
        private var cleanups: [@MainActor () -> Void] = []
        var retainedObservation: DesktopOwnedUIObservation?
        func add(_ cleanup: @escaping @MainActor () -> Void) {
            cleanups.append(cleanup)
        }

        func dispose() {
            for cleanup in cleanups.reversed() {
                cleanup()
            }
            cleanups.removeAll()
        }
    }

    private static var retainedObservationResources: [ObservationResources] = []

    private func withOwnedUIObservation(
        _ selected: DesktopOwnedUIObservation.Case,
        body: @MainActor (DesktopOwnedUIObservation, ObservationResources) async throws -> Void
    ) async throws {
        let observation = DesktopOwnedUIObservation(selected)
        let previous = DesktopAccessibilityDriver.observation
        let resources = ObservationResources()
        // XCTest's hosted target is nonparallel. Restore only the hook this exact invocation owns.
        DesktopAccessibilityDriver.observation = observation
        var failure: Error?
        do { try await body(observation, resources) } catch { failure = error }
        recordContextStage(.observationJoinStarting)
        let joined = await observation.close()
        recordContextStage(.observationJoinReturned)
        if DesktopAccessibilityDriver.observation === observation { DesktopAccessibilityDriver.observation = previous }
        if joined { resources.dispose() }
        else {
            resources.retainedObservation = observation
            Self.retainedObservationResources.append(resources)
            recordContextStage(.observationCleanupBlocked)
        }
        if let failure { throw failure }
        XCTAssertTrue(joined, "Owned diagnostic cleanup is unconfirmed; fixture resources are retained")
    }

    /// Opens the fixture service's key page the way a person does: More AI services, then the service.
    private func openCredentialPage(_ mounted: Mounted) async throws {
        try await wait { (try? DesktopAccessibilityDriver.element("ai-provider-more", in: mounted.host)) != nil }
        try DesktopAccessibilityDriver.press("ai-provider-more", in: mounted.host)
        let tile = "ai-provider-credential-fixture-key"
        try await wait { (try? DesktopAccessibilityDriver.element(tile, in: mounted.host)) != nil }
        try DesktopAccessibilityDriver.press(tile, in: mounted.host)
        try await wait { (try? DesktopAccessibilityDriver.element("model-credential-fixture-key-apiKey", in: mounted.host)) != nil }
    }

    func testMountedCredentialDraftCannotFollowReplacementApiAndFailedMetadata() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        try await pair.configureA(Self.modelRoutes)
        try await pair.configureB([
            "GET /admin/models": ["status": 500, "body": [:]],
            "GET /admin/model-credentials": ["status": 500, "body": [:]],
        ])
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let mounted = mount(.models, store: store)
        defer { mounted.window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        let field = "model-credential-fixture-key-apiKey"
        try await openCredentialPage(mounted)
        try type("invented-scope-a-key", into: field, in: mounted.host)
        let old = try DesktopAccessibilityDriver.element("model-credential-save-fixture-key", in: mounted.host)
        XCTAssertTrue(old.isAccessibilityEnabled())
        store.api = pair.apiB
        try await wait { (try? DesktopAccessibilityDriver.element(field, in: mounted.host)) == nil }
        _ = old.accessibilityPerformPress()
        try await wait { try await !(pair.requestsB()).isEmpty }
        // The retired key page leaves with its navigation transition; nothing of library A may stay after it.
        try await wait { try !DesktopAccessibilityDriver.contains("Fictional provider A", in: mounted.host) }
        try await assertNoWrites(pair)
    }

    func testMountedCredentialSaveUsesItsReviewedApiAndOrdinaryClient() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        try await pair.configureA(Self.modelRoutes)
        let decoded = try await pair.apiA.admin.listModelCredentials()
        XCTAssertEqual(decoded.map(\.fileKey), ["fixture-key"], "The mounted form must receive the real paginated credentials contract")
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let mounted = mount(.models, store: store)
        defer { mounted.window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await openCredentialPage(mounted)
        try type("invented-scoped-key", into: "model-credential-fixture-key-apiKey", in: mounted.host)
        try DesktopAccessibilityDriver.press("model-credential-save-fixture-key", in: mounted.host)
        try await wait { try await (pair.writesA()).count == 1 }
        let writes = try await pair.writesA()
        let written = try XCTUnwrap(writes.first)
        XCTAssertEqual(written.path, "/admin/model-credentials/fixture-key")
        XCTAssertEqual(written.body?["fields"] as? [String: String], ["apiKey": "invented-scoped-key"])
        let replacementWrites = try await pair.writesB()
        XCTAssertTrue(replacementWrites.isEmpty)
    }

    func testCleanupFailureSurvivesTheFollowingStorageMeasurement() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        try await pair.configureA([
            "GET /admin/storage": ["body": Self.storage],
            "POST /admin/storage/cleanup/jobs": ["status": 500, "body": [:]],
        ])
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let mounted = mount(.storage, store: store)
        defer { mounted.window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait {
            (try? DesktopAccessibilityDriver.element("storage-review-cleanup", in: mounted.host).isAccessibilityEnabled()) == true
        }
        try DesktopAccessibilityDriver.press("storage-review-cleanup", in: mounted.host)
        try await wait { (try? self.control("storage-confirm-cleanup", mounted: mounted)) != nil }
        var refreshed = Self.storage
        refreshed["pressure"] = ["state": "warning", "reasons": ["disk-used"]]
        try await pair.configureA([
            "GET /admin/storage": ["body": refreshed],
            "POST /admin/storage/cleanup/jobs": ["status": 500, "body": [:]],
        ])
        let confirm = try control("storage-confirm-cleanup", mounted: mounted)
        XCTAssertTrue(confirm.accessibilityPerformPress())
        try await wait { try DesktopAccessibilityDriver.contains("Storage is running low", in: mounted.host) }
        XCTAssertTrue(try DesktopAccessibilityDriver.contains("The cleanup didn’t start", in: mounted.host))
    }

    func testStorageConfirmationAndPolicyActionsCannotCrossApiReplacement() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        try await pair.configureA(["GET /admin/storage": ["body": Self.storage]])
        try await pair.configureB(["GET /admin/storage": ["status": 500, "body": [:]]])
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let mounted = mount(.storage, store: store)
        defer { mounted.window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        // Cleanup can be reviewed only once the library's storage has been measured.
        try await wait {
            (try? DesktopAccessibilityDriver.element("storage-review-cleanup", in: mounted.host).isAccessibilityEnabled()) == true
        }
        let oldSave = try DesktopAccessibilityDriver.element("storage-save-limit", in: mounted.host)
        try DesktopAccessibilityDriver.press("storage-review-cleanup", in: mounted.host)
        try await wait { (try? self.control("storage-confirm-cleanup", mounted: mounted)) != nil }
        let oldConfirm = try control("storage-confirm-cleanup", mounted: mounted)
        store.api = pair.apiB
        try await wait { try await !(pair.requestsB()).isEmpty }
        _ = oldConfirm.accessibilityPerformPress()
        _ = oldSave.accessibilityPerformPress()
        try await assertNoWrites(pair)
        XCTAssertFalse(try DesktopAccessibilityDriver.contains("Storage has room for new information.", in: mounted.host))
    }

    func testQueuedOldContextWritesAreRefusedIncludingAbaAndCachedRosterClearsSynchronously() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let first = try XCTUnwrap(store.apiContext)
        store.sources = try JSONDecoder().decode(
            [DesktopSource].self,
            from: Data(#"[{"id":"old-source","type":"example","accountId":"old-account","enabled":true,"deviceId":"old-device"}]"#.utf8)
        )
        store.devices = try JSONDecoder().decode(
            [DesktopDevice].self,
            from: Data(#"[{"id":"old-device","kind":"collector","name":"Old fixture computer"}]"#.utf8)
        )
        let pending = first.run { scope in
            try? await scope.mutate("PATCH", "admin/config", body: ["fictionalKey": "never-dispatched"])
        }
        store.api = pair.apiB
        XCTAssertTrue(store.sources.isEmpty)
        XCTAssertTrue(store.devices.isEmpty)
        XCTAssertFalse(store.sourcesLoaded)
        XCTAssertFalse(first.isCurrent)
        store.api = nil
        store.api = pair.apiA
        let replacement = try XCTUnwrap(store.apiContext)
        XCTAssertGreaterThan(replacement.id, first.id)
        await pending?.value
        do {
            try await first.mutate("POST", "admin/storage/cleanup/jobs", body: ["target": "conversations"])
            XCTFail("An old context cannot regain mutation authority when its API object reappears")
        } catch is CancellationError {} catch { XCTFail("Unexpected refusal type") }
        try await assertNoWrites(pair)
    }

    func testLateOldModelsCannotPopulateReplacementWhenReplacementFails() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        var held = Self.modelRoutes
        held["GET /admin/models"] = ["body": Self.models, "hold": true]
        try await pair.configureA(held)
        try await pair.configureB([
            "GET /admin/models": ["status": 500, "body": [:]],
            "GET /admin/model-credentials": ["status": 500, "body": [:]],
        ])
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let mounted = mount(.models, store: store)
        defer { mounted.window.close() }
        try await wait { try await (pair.requestsA()).contains { $0.path == "/admin/models" } }
        store.api = pair.apiB
        try await pair.releaseA()
        try await wait { try await !(pair.requestsB()).isEmpty }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        XCTAssertFalse(try DesktopAccessibilityDriver.contains("Fictional provider A", in: mounted.host))
        XCTAssertNil(try? DesktopAccessibilityDriver.element("model-credential-save-fixture-key", in: mounted.host))
        let replacementWrites = try await pair.writesB()
        XCTAssertTrue(replacementWrites.isEmpty)
    }

    func testLateMintedPhoneCodeIsWithdrawnOnlyFromIssuingApi() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        try await pair.configureA([
            "GET /admin/devices": ["body": ["items": []]],
            "POST /admin/devices/pair": ["body": ["pairingCode": "invented-late-a-code", "expiresAt": expiry], "hold": true],
            "DELETE /admin/devices/pair": ["body": ["revoked": true]],
        ])
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let context = try XCTUnwrap(store.apiContext)
        let model = DesktopPhonePairing()
        let starting = Task { await model.start(context: context, gatewayOrigin: URL(string: "https://library.example.com")!) }
        try await wait { try await (pair.requestsA()).contains { $0.method == "POST" && $0.path == "/admin/devices/pair" } }
        store.api = pair.apiB
        try await pair.releaseA()
        await starting.value
        await model.cancel()
        let deletes = try await pair.writesA().filter { $0.method == "DELETE" }
        XCTAssertEqual(deletes.count, 1)
        XCTAssertEqual(deletes.first?.body?["pairingCode"] as? String, "invented-late-a-code")
        let replacementWrites = try await pair.writesB()
        XCTAssertTrue(replacementWrites.isEmpty)
        XCTAssertNil(model.payload)
    }

    func testIssuedPhoneCodeRetiresWithoutDependingOnWindowDisappearance() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        try await pair.configureA([
            "GET /admin/devices": ["body": ["items": []]],
            "POST /admin/devices/pair": ["body": ["pairingCode": "invented-ready-code", "expiresAt": expiry]],
            "POST /admin/devices/pair-addresses": ["body": ["platform": "ios", "addresses": [[
                "gatewayUrl": "https://library.example.com", "host": "library.example.com", "label": "Fixture library",
                "usable": true, "systemTrust": false, "kind": "relay",
            ]]]],
            "POST /admin/devices/pair-qr": ["body": ["qrPayload": "invented-ready-qr"]],
            "DELETE /admin/devices/pair": ["body": ["revoked": true]],
        ])
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let context = try XCTUnwrap(store.apiContext)
        let model = DesktopPhonePairing()
        try await model.start(context: context, gatewayOrigin: XCTUnwrap(URL(string: "https://library.example.com")))
        XCTAssertEqual(model.payload, "invented-ready-qr")
        store.api = pair.apiB
        await context.drain()
        XCTAssertNil(model.payload)
        XCTAssertNil(model.pending)
        await model.cancel()
        let writes = try await pair.writesA()
        let withdrawn = writes.filter { $0.method == "DELETE" }
        XCTAssertEqual(withdrawn.count, 1)
        XCTAssertEqual(withdrawn.first?.body?["pairingCode"] as? String, "invented-ready-code")
        let replacementWrites = try await pair.writesB()
        XCTAssertTrue(replacementWrites.isEmpty)
    }

    func testDormantIntermediateContextsAndNilTransitionsJoinLateIssuanceBeforeSuccessorDispatch() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        try await pair.configureA([
            "GET /admin/devices": ["body": ["items": []]],
            "POST /admin/devices/pair": ["body": ["pairingCode": "invented-drained-code", "expiresAt": expiry], "hold": true],
            "DELETE /admin/devices/pair": ["body": ["revoked": true], "hold": true],
        ])
        try await pair.configureB(["PATCH /admin/config": ["body": [:]]])
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let first = try XCTUnwrap(store.apiContext)
        let model = DesktopPhonePairing()
        let starting = Task { await model.start(context: first, gatewayOrigin: URL(string: "https://library.example.com")!) }
        try await wait { try await (pair.requestsA()).contains { $0.method == "POST" } }
        store.api = pair.apiB
        store.api = nil
        store.api = pair.apiA
        store.api = nil
        store.api = pair.apiB
        let successor = try XCTUnwrap(store.apiContext)
        let next = successor.run { scope in
            do { try await scope.mutate("PATCH", "admin/config", body: ["fixture": "current-library-only"]) }
            catch { XCTFail("Current successor request failed: \(error)") }
        }
        await Task.yield()
        let premature = try await pair.writesB()
        XCTAssertTrue(premature.isEmpty, "Dormant intermediate contexts must not hide a physical predecessor request")
        try await pair.releaseA()
        try await wait { try await (pair.writesA()).contains { $0.method == "DELETE" } }
        let whileCleanupPending = try await pair.writesB()
        XCTAssertTrue(whileCleanupPending.isEmpty, "Successor dispatch must wait for exact issuing-API cleanup to complete")
        try await pair.releaseA()
        await starting.value
        await next?.value
        await model.cancel()
        let issuingWrites = try await pair.writesA()
        XCTAssertEqual(issuingWrites.map(\.method), ["POST", "DELETE"])
        XCTAssertEqual(issuingWrites.last?.body?["pairingCode"] as? String, "invented-drained-code")
        let successorWrites = try await pair.writesB()
        XCTAssertEqual(successorWrites.count, 1)
        XCTAssertEqual(successorWrites.first?.path, "/admin/config")
    }

    func testSearchResultsAndOpenDocumentAreDiscardedOnReplacement() async throws {
        let first = try await ScriptedAgentFixture.start()
        let second = try await ScriptedAgentFixture.start()
        defer { first.stop()
            second.stop()
        }
        let store = DesktopStore(startRuntime: false)
        store.api = try ContextHTTPPair.api(first.url)
        let mounted = mount(.search, store: store)
        defer { mounted.window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try type("Fictional outline", into: "library-search-input", in: mounted.host)
        try DesktopAccessibilityDriver.press("library-search-submit", in: mounted.host)
        try await wait { (try? DesktopAccessibilityDriver.element("search-document-fictional-document", in: mounted.host)) != nil }
        try DesktopAccessibilityDriver.press("search-document-fictional-document", in: mounted.host)
        try await wait { (try? DesktopAccessibilityDriver.element("chat-document-content", in: mounted.host)) != nil }
        store.api = try ContextHTTPPair.api(second.url)
        try await wait {
            (try? DesktopAccessibilityDriver.element("chat-document-content", in: mounted.host)) == nil &&
                (try? DesktopAccessibilityDriver.element("search-document-fictional-document", in: mounted.host)) == nil
        }
        let status = try await second.status()
        XCTAssertEqual(status.documentReads, 0)
        XCTAssertEqual(status.sends, 0)
    }

    func testMemoryReadingDisappearsWhenRefreshFailsAndReturnsOnRecovery() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let healthy: [String: Any] = [
            "GET /admin/config": ["body": ["config": ["gateway": [:]]]],
            "GET /admin/process-vitals": ["body": ["memory": ["current": ["rssBytes": 2048]]]],
        ]
        try await pair.configureA(healthy)
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let mounted = mount(.memory, store: store)
        defer { mounted.window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait { try DesktopAccessibilityDriver.contains("Your library is using", in: mounted.host) }
        try await pair.configureA(["GET /admin/process-vitals": ["status": 503, "body": [:]]])
        NotificationCenter.default.post(name: NSApplication.didBecomeActiveNotification, object: NSApp)
        try await wait { try DesktopAccessibilityDriver.contains("Memory use is unavailable", in: mounted.host) }
        XCTAssertFalse(try DesktopAccessibilityDriver.contains("Your library is using", in: mounted.host))
        try await pair.configureA(healthy)
        NotificationCenter.default.post(name: NSApplication.didBecomeActiveNotification, object: NSApp)
        try await wait { try DesktopAccessibilityDriver.contains("Your library is using", in: mounted.host) }
    }

    func testBackupRefreshesTheSavedFileWithoutWaitingForTheIdlePoll() async throws {
        try await exerciseGeneration(kind: "backup")
    }

    func testExportRefreshesWhileItsPageIsVisible() async throws {
        try await exerciseGeneration(kind: "export")
    }

    private func exerciseGeneration(kind: String) async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let fileID = String(repeating: "a", count: 64)
        let file: [String: Any] = [
            "id": fileID, "kind": kind, "createdAt": "2026-01-10T10:00:00Z", "bytes": 1024, "encrypted": true,
        ]
        func routes(running: Bool, saved: Bool) -> [String: Any] {
            func status(_ operation: String) -> [String: Any] {
                var completed: [String: Any] = ["running": false]
                if operation == "export", kind == operation {
                    completed["lastResult"] = ["ok": true, "exportId": "fictional-run"] as [String: Any]
                }
                if saved { return ["body": completed] }
                var route: [String: Any] = ["body": ["running": running && kind == operation]]
                if running { route["next"] = ["hold": true, "body": completed] as [String: Any] }
                return route
            }
            return [
                "GET /admin/artifacts": ["body": ["items": saved ? [file] : []]],
                "GET /admin/backup/status": status("backup"),
                "GET /admin/export/status": status("export"),
                "POST /admin/\(kind)": ["hold": true, "status": 202, "body": ["\(kind)Id": "fictional-run"]],
            ]
        }
        try await pair.configureA(routes(running: false, saved: false))
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        let mounted = mount(.backups, store: store)
        defer { mounted.window.close() }
        let host = mounted.host
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait { try DesktopAccessibilityDriver.contains("Nothing saved yet", in: host) }
        if kind == "export" {
            let open = try XCTUnwrap(DesktopAccessibilityDriver.elements(in: host).first {
                $0.accessibilityRole() == .button && $0.hasAccessibleName("Export your information")
            })
            XCTAssertTrue(open.accessibilityPerformPress())
            try await wait { (try? DesktopAccessibilityDriver.element("export-create", in: host).isAccessibilityEnabled()) == true }
        }
        try DesktopAccessibilityDriver.press("\(kind)-create", in: host)
        try await wait { try await pair.writesA().count == 1 }
        try await pair.configureA(routes(running: true, saved: false))
        let start = try await pair.requestsA().count
        try await pair.releaseA()
        let working = kind == "backup" ? "Backing up your library" : "Exporting…"
        try await wait { try DesktopAccessibilityDriver.contains(working, in: host) }
        if kind == "backup" { XCTAssertFalse(try DesktopAccessibilityDriver.contains("Nothing saved yet", in: host)) }
        // The first read sees work in progress. Hold both responses to the next poll
        // even if that poll started before the accessibility tree finished rendering.
        try await wait {
            let paths = try await pair.requestsA().dropFirst(start).map(\.path)
            guard let catalog = paths.firstIndex(of: "/admin/artifacts") else { return false }
            let poll = paths.suffix(from: catalog + 1)
            return poll.contains("/admin/backup/status") && poll.contains("/admin/export/status")
        }
        let waiting = try await pair.requestsA()
        XCTAssertEqual(waiting.dropFirst(start).filter { $0.path == "/admin/artifacts" }.count, 1)
        try await pair.configureA(routes(running: false, saved: true))
        try await pair.releaseA()
        try await wait {
            if kind == "backup" {
                return try DesktopAccessibilityDriver.elements(in: host).contains {
                    $0.accessibilityIdentifier() == "backup-actions-" + fileID
                }
            }
            return try !DesktopAccessibilityDriver.contains(working, in: host) &&
                DesktopAccessibilityDriver.contains("Your export is ready", in: host) &&
                DesktopAccessibilityDriver.element("export-create", in: host).isAccessibilityEnabled()
        }
        let requests = try await pair.requestsA()
        let writes = requests.filter { $0.method == "POST" }
        XCTAssertEqual(writes.map(\.path), ["/admin/\(kind)"])
        if kind == "export" { XCTAssertEqual(writes.first?.body?["format"] as? String, "json") }
        XCTAssertTrue(requests.dropFirst(waiting.count).contains { $0.path == "/admin/artifacts" })
    }

    func testMemoryAndBackupButtonsCannotReuseReviewedOldContext() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        try await pair.configureA([
            "GET /admin/config": ["body": ["config": ["gateway": ["memoryLimitMb": 4096]]]],
            "GET /admin/process-vitals": ["body": ["memory": ["current": ["rssBytes": 2048]]]],
            "GET /admin/artifacts": ["body": ["items": []]],
            "GET /admin/backup/status": ["body": ["running": false]],
            "GET /admin/export/status": ["body": ["running": false]],
        ])
        try await pair.configureB([:])
        for (screen, identifier) in [(Screen.memory, "memory-save"), (.backups, "backup-create")] {
            let store = DesktopStore(startRuntime: false)
            store.api = pair.apiA
            let mounted = mount(screen, store: store)
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            if screen == .memory {
                try await wait {
                    (try? DesktopAccessibilityDriver.element("memory-library-size", in: mounted.host).isAccessibilityEnabled()) == true
                }
                _ = try DesktopAccessibilityDriver.type("2048", into: "memory-library-size", in: mounted.host)
            }
            try await wait { (try? DesktopAccessibilityDriver.element(identifier, in: mounted.host).isAccessibilityEnabled()) == true }
            let oldAction = try DesktopAccessibilityDriver.element(identifier, in: mounted.host)
            store.api = pair.apiB
            try await wait { store.apiContext?.api === pair.apiB }
            _ = oldAction.accessibilityPerformPress()
            await Task.yield()
            mounted.window.close()
        }
        try await assertNoWrites(pair)
    }

    func testControlTimeoutEndsAnActualHeldRequestAndKeepsItsSessionUsable() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        try await pair.configureA([
            "GET /fixture-owned-held-response": ["hold": true, "body": ["released": true]],
        ])
        let began = ContinuousClock.now
        do {
            try await pair.heldControlA()
            XCTFail("The actual held control response must time out")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .timedOut)
        }
        XCTAssertLessThan(began.duration(to: .now), .seconds(5), "Control transport must finish within the fixture polling bound")
        let requests = try await pair.requestsA()
        XCTAssertEqual(requests.filter { $0.method == "GET" && $0.path == "/fixture-owned-held-response" }.count, 1)
        // The timed-out task is complete. Release the server's owned hold and prove
        // the same control session still handles subsequent real requests.
        try await pair.releaseA()
        let afterRelease = try await pair.requestsA()
        XCTAssertEqual(afterRelease.count, requests.count)
        try await assertNoWrites(pair)
    }

    /// The off-host fixture: one answering model on a service outside the library's computer.
    private static func offHostOverview() -> [String: Any] {
        var overview = models
        overview["capabilities"] = [["role": "agent", "title": "Questions", "description": "Fixture answers", "icon": "sparkles"]]
        overview["inference"] = ["allowRemoteInference": false, "assignments": [:], "backends": [
            "remote": [
                "type": "http",
                "status": "ok",
                "url": "https://model.example.com",
                "models": ["fictional-chat"],
                "modelRoles": ["fictional-chat": ["agent"]],
            ],
        ]]
        return overview
    }

    /// Opens the answering capability's page and chooses the off-host model, which asks for consent.
    private func chooseOffHostModel(
        _ mounted: Mounted, observation: DesktopOwnedUIObservation, starting: DesktopContextStage, returned: DesktopContextStage
    ) async throws {
        recordContextStage(.capabilityWaiting)
        try await wait { (try? DesktopAccessibilityDriver.element("model-capability-agent", in: mounted.host)) != nil }
        recordContextStage(.capabilityPressStarting)
        try DesktopAccessibilityDriver.press("model-capability-agent", in: mounted.host)
        recordContextStage(.capabilityPressReturned)
        let choice = "model-choice-agent-remote/fictional-chat"
        recordContextStage(.modelChoiceWaiting)
        try await wait { (try? DesktopAccessibilityDriver.element(choice, in: mounted.host)) != nil }
        recordContextStage(.modelChoiceObserved)
        XCTAssertTrue(try DesktopAccessibilityDriver.contains("Not set up", in: mounted.host))
        recordContextStage(starting)
        let saveObservation = observation.begin(.save)
        try DesktopAccessibilityDriver.press(choice, in: mounted.host)
        observation.end(saveObservation)
        recordContextStage(returned)
    }

    func testOffMacModelConfirmationCannotAuthorizeReplacementContext() async throws {
        try await withOwnedUIObservation(.staleOffMac) { observation, resources in
            recordContextStage(.offMacEntered)
            recordContextStage(.fixturesStarting)
            let pair = try await ContextHTTPPair.start()
            recordContextStage(.fixturesReady)
            resources.add {
                recordContextStage(.fixtureCleanupStarting)
                pair.stop()
                recordContextStage(.fixtureCleanupReturned)
            }
            var routes = Self.modelRoutes
            routes["GET /admin/models"] = ["body": Self.offHostOverview()]
            recordContextStage(.configurationStarting)
            try await pair.configureA(routes)
            try await pair.configureB([:])
            recordContextStage(.configurationReturned)
            recordContextStage(.modelReadStarting)
            let decoded = try await pair.apiA.admin.modelOverview()
            recordContextStage(.modelReadReturned)
            let decodedChoices = DesktopModelSelection.choices(for: "agent", overview: decoded)
            XCTAssertEqual(decodedChoices.map(\.id), ["remote/fictional-chat"], "The actual client must decode the off-host fixture choice")
            XCTAssertEqual(decodedChoices.map(\.onHost), [false], "This selection must require the real off-host consent")
            let store = DesktopStore(startRuntime: false)
            store.api = pair.apiA
            recordContextStage(.mountStarting)
            let mounted = mount(.models, store: store)
            recordContextStage(.mountReturned)
            resources.add {
                recordContextStage(.windowCleanupStarting)
                mounted.window.close()
                recordContextStage(.windowCleanupReturned)
            }
            recordContextStage(.materializeStarting)
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            recordContextStage(.materializeReturned)
            try await chooseOffHostModel(mounted, observation: observation, starting: .savePressStarting, returned: .savePressReturned)
            recordContextStage(.consentWaiting)
            let consentObservation = observation.begin(.consent)
            try await wait { (try? self.control("model-role-confirm-agent", mounted: mounted)) != nil }
            let oldConfirmation = try control("model-role-confirm-agent", mounted: mounted)
            observation.end(consentObservation)
            recordContextStage(.consentObserved)
            recordContextStage(.contextReplacementStarting)
            store.api = pair.apiB
            recordContextStage(.contextReplacementReturned)
            await Task.yield()
            recordContextStage(.retiredConsentPressStarting)
            _ = oldConfirmation.accessibilityPerformPress()
            recordContextStage(.retiredConsentPressReturned)
            recordContextStage(.writeCheckStarting)
            try await assertNoWrites(pair)
            recordContextStage(.writeCheckReturned)
        }
    }

    func testCurrentOffMacModelConsentSavesOnlyItsReviewedApiAndShowsFreshSelectedRole() async throws {
        try await withOwnedUIObservation(.currentOffMac) { observation, resources in
            let pair = try await ContextHTTPPair.start()
            resources.add {
                recordContextStage(.currentFixtureCleanupStarting)
                pair.stop()
                recordContextStage(.currentFixtureCleanupReturned)
            }
            var routes = Self.modelRoutes
            let overview = Self.offHostOverview()
            routes["GET /admin/models"] = ["body": overview]
            routes["PATCH /admin/config"] = ["hold": true, "body": [:]]
            try await pair.configureA(routes)
            try await pair.configureB([:])
            let decoded = try await pair.apiA.admin.modelOverview()
            XCTAssertEqual(DesktopModelSelection.choices(for: "agent", overview: decoded).map(\.id), ["remote/fictional-chat"])
            let store = DesktopStore(startRuntime: false)
            store.api = pair.apiA
            let mounted = mount(.models, store: store)
            resources.add {
                recordContextStage(.currentWindowCleanupStarting)
                mounted.window.close()
                recordContextStage(.currentWindowCleanupReturned)
            }
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await chooseOffHostModel(mounted, observation: observation, starting: .currentSaveStarting, returned: .currentSaveReturned)
            recordContextStage(.currentConsentWaiting)
            let consentObservation = observation.begin(.consent)
            try await wait { (try? self.control("model-role-confirm-agent", mounted: mounted)) != nil }
            observation.end(consentObservation)
            recordContextStage(.currentConsentObserved)
            recordContextStage(.currentNoWritesStarting)
            try await assertNoWrites(pair)
            recordContextStage(.currentNoWritesReturned)
            XCTAssertTrue(store.api === pair.apiA)
            XCTAssertTrue(store.apiContext?.isCurrent == true)
            recordContextStage(.currentConsentLookupStarting)
            let actionObservation = observation.begin(.consentAction)
            let consent = try control("model-role-confirm-agent", mounted: mounted)
            XCTAssertTrue(consent.isAccessibilityEnabled())
            recordContextStage(.currentConsentLookupReturned)
            recordContextStage(.currentConsentPressStarting)
            XCTAssertTrue(consent.accessibilityPerformPress())
            observation.end(actionObservation)
            recordContextStage(.currentConsentPressReturned)
            recordContextStage(.currentFirstWriteWaiting)
            let writeReceiptObservation = observation.begin(.writeReceipt)
            observation.record(.writeReceipt, .entered)
            try await wait { try await pair.writesA().count == 1 }
            observation.record(.writeReceipt, .returned)
            observation.end(writeReceiptObservation)
            recordContextStage(.currentFirstWriteObserved)
            recordContextStage(.currentHeldWriteReadStarting)
            let heldWrites = try await pair.writesA()
            let policy = try XCTUnwrap(heldWrites.first)
            XCTAssertEqual(policy.method, "PATCH")
            XCTAssertEqual(policy.path, "/admin/config")
            XCTAssertEqual((policy.body?["inference"] as? [String: Any])?["allowRemoteInference"] as? Bool, true)
            recordContextStage(.currentHeldWriteReadReturned)
            recordContextStage(.currentUnacknowledgedAXStarting)
            XCTAssertFalse(
                try DesktopAccessibilityDriver.contains("Using fictional-chat", in: mounted.host),
                "An unacknowledged policy write cannot show the model as in use"
            )
            recordContextStage(.currentUnacknowledgedAXReturned)
            var selectedOverview = overview
            selectedOverview["assignmentDisplays"] = ["agent": [
                "providerId": "remote", "providerLabel": "Fictional remote", "modelName": "fictional-chat",
                "available": true, "configured": true,
            ]]
            var inference = try XCTUnwrap(overview["inference"] as? [String: Any])
            inference["allowRemoteInference"] = true
            inference["assignments"] = ["agent": [
                "kind": "http",
                "available": true,
                "model": "fictional-chat",
                "backendKey": "remote",
                "onHost": false,
            ]]
            selectedOverview["inference"] = inference
            routes["GET /admin/models"] = ["body": selectedOverview]
            routes["PATCH /admin/config"] = ["body": [:]]
            routes["POST /admin/inference/backends/remote/verify"] = ["body": ["supported": true]]
            recordContextStage(.currentRouteUpdateStarting)
            try await pair.configureA(routes)
            recordContextStage(.currentRouteUpdateReturned)
            recordContextStage(.currentReleaseStarting)
            let acknowledgementObservation = observation.begin(.acknowledgement)
            observation.record(.acknowledgement, .entered)
            try await pair.releaseA()
            observation.record(.acknowledgement, .returned)
            observation.end(acknowledgementObservation)
            recordContextStage(.currentReleaseReturned)
            recordContextStage(.currentFreshAXWaiting)
            try await wait {
                guard try await pair.writesA().count == 3 else { return false }
                return try DesktopAccessibilityDriver.contains("Using fictional-chat", in: mounted.host)
                    && DesktopAccessibilityDriver.contains("Now using fictional-chat.", in: mounted.host)
            }
            recordContextStage(.currentFreshAXObserved)
            recordContextStage(.currentFinalProofStarting)
            let writes = try await pair.writesA()
            // The model is tried once the owner's permission is saved, and used only after it passed.
            XCTAssertEqual(writes.map(\.method), ["PATCH", "POST", "PATCH"])
            XCTAssertEqual(writes.map(\.path), ["/admin/config", "/admin/inference/backends/remote/verify", "/admin/config"])
            XCTAssertEqual(writes[1].body?["model"] as? String, "fictional-chat")
            XCTAssertEqual(writes[1].body?["role"] as? String, "agent")
            let assignment = try XCTUnwrap(writes.last?.body?["inference"] as? [String: Any])
            XCTAssertEqual(assignment["assignments"] as? [String: String], ["agent": "remote/fictional-chat"])
            let replacementWrites = try await pair.writesB()
            XCTAssertTrue(replacementWrites.isEmpty)
            let requests = try await pair.requestsA()
            let lastWrite = try XCTUnwrap(requests.lastIndex { $0.method == "PATCH" && $0.path == "/admin/config" })
            XCTAssertTrue(
                requests.indices.contains { $0 > lastWrite && requests[$0].method == "GET" && requests[$0].path == "/admin/models" },
                "The model shown in use must come from a fresh read after the actual writes"
            )
            recordContextStage(.currentFinalProofReturned)
        }
    }

    private func assertNoWrites(_ pair: ContextHTTPPair) async throws {
        let first = try await pair.writesA(), second = try await pair.writesB()
        XCTAssertTrue(first.isEmpty)
        XCTAssertTrue(second.isEmpty)
    }

    private enum Screen { case models, storage, search, memory, backups, notes }
    private struct Root: View {
        @Environment(DesktopStore.self) private var store
        let screen: Screen
        /// Each mounted page sits under a titled root, as Settings does in the app, so a replaced
        /// stack's pushed page cannot leave its title on the window.
        var body: some View {
            Group {
                switch screen {
                case .notes:
                    if store.destination == .notes {
                        DesktopLibraryStack { DesktopNotesView(context: store.apiContext) }
                    } else { Color.clear }
                case .models: NavigationStack { DesktopModelsView(context: store.apiContext).navigationTitle("Settings") }
                case .storage: DesktopStorageView(context: store.apiContext)
                case .search: DesktopLibraryStack { DesktopSearchView(context: store.apiContext) }
                case .memory: DesktopMemoryView(context: store.apiContext)
                case .backups: NavigationStack { DesktopBackupsView(context: store.apiContext).navigationTitle("Settings") }
                }
            }.id(store.apiContextEpoch).omnesisTheme()
        }
    }

    private struct Mounted { let window: NSWindow
        let host: NSView
    }

    private func mount(_ screen: Screen, store: DesktopStore) -> Mounted {
        let host = NSHostingView(rootView: Root(screen: screen).environment(store))
        host.frame = NSRect(x: 0, y: 0, width: 900, height: 900)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        return Mounted(window: window, host: host)
    }

    private func control(_ id: String, mounted: Mounted) throws -> DesktopAccessibilityDriver.Element {
        let sheetElement = DesktopAccessibilityDriver.observed(.consentSheet) { () -> DesktopAccessibilityDriver.Element? in
            if let sheet = mounted.window.attachedSheet?.contentView,
               let element = try? DesktopAccessibilityDriver.element(id, in: sheet) { return element }
            return nil
        }
        if let sheetElement { return sheetElement }
        return try DesktopAccessibilityDriver.observed(.consentRoot) { try DesktopAccessibilityDriver.element(id, in: mounted.host) }
    }

    private func type(_ value: String, into identifier: String, in host: NSView) throws {
        let control = try DesktopAccessibilityDriver.element(identifier, in: host)
        func fields(_ view: NSView) -> [NSTextField] {
            (view as? NSTextField).map { [$0] } ?? view.subviews.flatMap(fields)
        }
        let matches = fields(host).filter { field in
            guard field.isEditable, !field.isHiddenOrHasHiddenAncestor, let window = field.window else { return false }
            let frame = window.convertToScreen(field.convert(field.bounds, to: nil))
            return abs(frame.midX - control.accessibilityFrame().midX) <= 2 && abs(frame.midY - control.accessibilityFrame().midY) <= 2
        }
        let field = try XCTUnwrap(matches.count == 1 ? matches.first : nil)
        let window = try XCTUnwrap(field.window)
        XCTAssertTrue(window.makeFirstResponder(field))
        field.selectText(nil)
        let editor = try XCTUnwrap(field.currentEditor() as? NSTextView)
        editor.insertText(value, replacementRange: NSRange(location: 0, length: editor.string.utf16.count))
        XCTAssertEqual(editor.string, value)
    }

    private func wait(_ condition: () async throws -> Bool) async throws {
        try await DesktopContextWait.run(condition)
    }

    func testWaitRejectsTrueAtOrAfterItsOriginalDeadline() async throws {
        let start = ContinuousClock.now
        for elapsed in [Duration.seconds(5), .seconds(1100)] {
            var now = start
            var calls = 0
            var pauses = 0
            do {
                try await DesktopContextWait.run(now: { now }, pause: { pauses += 1 }) {
                    calls += 1
                    now = start + elapsed
                    return true
                }
                XCTFail("A late true condition must not escape its original deadline")
            } catch let error as URLError {
                XCTAssertEqual(error.code, .timedOut)
            }
            XCTAssertEqual(calls, 1)
            XCTAssertEqual(pauses, 0)
        }
    }

    func testWaitAcceptsTimelyTrueWithoutRenewingItsDeadlineAfterPolling() async throws {
        let start = ContinuousClock.now
        var now = start
        var calls = 0
        var pauses = 0
        try await DesktopContextWait.run(now: { now }, pause: {
            pauses += 1
            now = start + .seconds(4)
        }) {
            calls += 1
            return calls == 2
        }
        XCTAssertEqual(calls, 2)
        XCTAssertEqual(pauses, 1)
        now = start
        calls = 0
        do {
            try await DesktopContextWait.run(now: { now }, pause: { now += .seconds(3) }) {
                calls += 1
                return false
            }
            XCTFail("Polling must not renew the five-second deadline")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .timedOut)
        }
        XCTAssertEqual(calls, 2)
    }

    func testWaitPreservesConditionErrorsAndPauseCancellation() async throws {
        do {
            try await DesktopContextWait.run { throw URLError(.badURL) }
            XCTFail("The condition error must propagate")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .badURL)
        }
        do {
            try await DesktopContextWait.run(pause: { throw CancellationError() }) { false }
            XCTFail("Pause cancellation must propagate")
        } catch is CancellationError {}
    }

    private static let models: [String: Any] = [
        "assignmentDisplays": [:], "capabilities": [], "catalog": [], "installed": [],
        "inference": ["backends": [:], "assignments": [:]],
    ]
    private static let credentials: [String: Any] = ["items": [[
        "fileKey": "fixture-key", "providerType": "http", "providerName": "Fictional provider A", "configured": false,
        "spec": ["fields": [["name": "apiKey", "label": "Fixture API key", "secret": true]]],
    ]], "pageInfo": ["hasMore": false, "limit": 100]]
    private static let modelRoutes: [String: Any] = [
        "GET /admin/models": ["body": models], "GET /admin/model-credentials": ["body": credentials],
        "POST /admin/model-credentials/fixture-key": ["body": [:]],
    ]
    private static let storage: [String: Any] = [
        "pressure": ["state": "normal"], "policy": [:], "cleanupJobs": [], "retention": [],
    ]
}

// MARK: Notes across sidebar navigation and connection replacement

extension DesktopAPIContextTests {
    private func note(_ id: String) -> [String: String] {
        [
            "id": id, "day": "2026-03-01", "text": "Fictional entry \(id)",
            "capturedAt": "2026-03-01T12:00:00Z", "updatedAt": "2026-03-01T12:00:00Z",
        ]
    }

    private func notesPage(_ ids: [String], next: String? = nil) -> [String: Any] {
        var info: [String: Any] = ["hasMore": next != nil]
        info["nextCursor"] = next
        return ["pageInfo": info, "entries": ids.map(note)]
    }

    func testReturningToNotesDuringFirstReadKeepsThatReadAndShowsItsResult() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let store = DesktopStore(startRuntime: false)
        store.api = pair.apiA
        store.destination = .notes
        let history = "GET /notes/history?limit=25"
        try await pair.configureA([history: ["hold": true, "body": notesPage(["first"])]])
        let mounted = mount(.notes, store: store)
        defer { mounted.window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait { try await pair.requestsA().contains { $0.path == "/notes/history" } }
        store.destination = .ask
        try await wait { (try? DesktopAccessibilityDriver.element("notes-save", in: mounted.host)) == nil }
        store.destination = .notes
        try await wait { (try? DesktopAccessibilityDriver.element("notes-save", in: mounted.host)) != nil }
        try await pair.releaseA()
        try await wait { try DesktopAccessibilityDriver.contains("Fictional entry first", in: mounted.host) }
        let requests = try await pair.requestsA().filter { $0.path == "/notes/history" }
        XCTAssertEqual(requests.count, 1)
    }

    func testHeldFirstNotesPageOffersRetryWithoutLosingTheDraft() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let context = DesktopAPIContext(api: pair.apiA, id: 1)
        let model = context.notes
        model.draft = "Unsaved thought"
        let history = "GET /notes/history?limit=25"
        try await pair.configureA([history: ["hold": true, "body": notesPage(["held"])]])
        await model.load(context: context, firstPageTimeout: .milliseconds(500))
        XCTAssertTrue(model.loaded)
        XCTAssertFalse(model.refreshing)
        XCTAssertNotNil(model.failure)
        try await pair.releaseA()
        try await pair.configureA([history: ["body": notesPage(["fresh"])]])
        await model.load(context: context)
        XCTAssertNil(model.failure)
        XCTAssertEqual(model.notes.map(\.id), ["fresh"])
        XCTAssertEqual(model.draft, "Unsaved thought")
        try await assertNoWrites(pair)
    }

    func testRetryingNotesHistoryRecoversTheListWithoutSubmittingTheDraft() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = pair.apiA
        store.destination = .notes
        let model = try XCTUnwrap(store.apiContext?.notes)
        model.draft = "Unfinished draft"
        let history = "GET /notes/history?limit=25"
        try await pair.configureA([history: ["status": 503, "body": [:]]])
        let mounted = mount(.notes, store: store)
        defer { mounted.window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()

        @MainActor func retryButton() throws -> DesktopAccessibilityDriver.Element? {
            try DesktopAccessibilityDriver.elements(in: mounted.host).first {
                $0.accessibilityRole() == .button && $0.hasAccessibleName("Try Again")
            }
        }
        try await wait { try retryButton()?.isAccessibilityEnabled() == true }
        XCTAssertNotNil(model.failure)
        XCTAssertTrue(model.notes.isEmpty)
        let failed = try await pair.requestsA().filter { $0.path == "/notes/history" }
        XCTAssertFalse(failed.isEmpty)
        try await pair.configureA([history: ["body": notesPage(["recovered"])]])
        let retry = try XCTUnwrap(retryButton())
        XCTAssertTrue(retry.accessibilityPerformPress())
        try await wait { try DesktopAccessibilityDriver.contains("Fictional entry recovered", in: mounted.host) }
        let attempts = try await pair.requestsA().filter { $0.path == "/notes/history" }
        XCTAssertEqual(attempts.count, failed.count + 1)
        XCTAssertNil(model.failure)
        XCTAssertNil(try retryButton())
        XCTAssertEqual(model.notes.map(\.id), ["recovered"])
        XCTAssertEqual(model.draft, "Unfinished draft")
        try await assertNoWrites(pair)
    }

    func testMountedNotesPageResumesDraftLoadsEarlierHistoryAndSavesOnReturn() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = pair.apiA
        store.destination = .notes
        let model = try XCTUnwrap(store.apiContext?.notes)
        try await pair.configureA([
            "GET /notes/history?limit=25": ["body": notesPage(["recent"], next: "earlier")],
            "GET /notes/history?limit=25&cursor=earlier": ["body": notesPage(["older"])],
            "POST /notes": ["body": note("draft")],
        ])
        let mounted = mount(.notes, store: store)
        defer { mounted.window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait { (try? DesktopAccessibilityDriver.element("notes-load-more", in: mounted.host)) != nil }
        try DesktopAccessibilityDriver.press("notes-load-more", in: mounted.host)
        try await wait { try DesktopAccessibilityDriver.contains("Fictional entry older", in: mounted.host) }
        model.draft = "Fictional entry draft"
        store.destination = .ask
        try await wait { (try? DesktopAccessibilityDriver.element("notes-save", in: mounted.host)) == nil }
        store.destination = .notes
        try await wait {
            let button = try? DesktopAccessibilityDriver.element("notes-save", in: mounted.host)
            return button?.isAccessibilityEnabled() == true
        }
        try DesktopAccessibilityDriver.press("notes-save", in: mounted.host)
        try await wait { model.justSaved && model.draft.isEmpty }
        let writes = try await pair.writesA()
        XCTAssertEqual(writes.map(\.path), ["/notes"])
        XCTAssertEqual(writes.first?.body?["text"] as? String, "Fictional entry draft")
    }

    func testNotesRetryAfterNavigationReusesCaptureIdentityAndKeepsNewTypingDuringHeldWrite() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = pair.apiA
        let context = try XCTUnwrap(store.apiContext)
        let model = context.notes
        store.destination = .notes
        model.draft = "Fictional entry first"
        try await pair.configureA(["POST /notes": ["status": 503, "body": [:]]])
        await model.save(context: context)
        XCTAssertNotNil(model.saveFailure)
        store.destination = .ask
        store.destination = .notes
        let resumed = try XCTUnwrap(store.apiContext?.notes)
        XCTAssertEqual(resumed.draft, "Fictional entry first")
        try await pair.configureA(["POST /notes": ["hold": true, "body": note("first")]])
        let saving = try XCTUnwrap(context.run { await resumed.save(context: $0) })
        try await wait { try await pair.writesA().count == 2 }
        store.destination = .ask
        store.destination = .notes
        XCTAssertTrue(resumed.saving)
        resumed.draft = "Fictional entry second"
        await resumed.save(context: context)
        try await pair.releaseA()
        await saving.value
        XCTAssertEqual(resumed.draft, "Fictional entry second")
        XCTAssertFalse(resumed.justSaved)
        XCTAssertNil(resumed.saveFailure)
        try await pair.configureA(["POST /notes": ["body": note("second")]])
        await resumed.save(context: context)
        let writes = try await pair.writesA()
        XCTAssertEqual(writes.count, 3)
        let ids = try writes.map { try XCTUnwrap($0.body?["id"] as? String) }
        let captures = try writes.map { try XCTUnwrap($0.body?["capturedAt"] as? String) }
        XCTAssertEqual(ids[0], ids[1])
        XCTAssertEqual(captures[0], captures[1])
        XCTAssertNotEqual(ids[1], ids[2])
        XCTAssertEqual(resumed.notes.map(\.id), ["second", "first"])
        XCTAssertTrue(resumed.draft.isEmpty)
        XCTAssertTrue(resumed.justSaved)
    }

    func testFailureWhileWritingANewDraftRetriesTheOriginalTextOnly() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let context = DesktopAPIContext(api: pair.apiA, id: 1)
        let model = context.notes
        try await pair.configureA(["POST /notes": ["hold": true, "status": 503, "body": [:]]])
        model.draft = "Fictional entry first"
        let saving = try XCTUnwrap(context.run { await model.save(context: $0) })
        try await wait { try await pair.writesA().count == 1 }
        model.draft = "Fictional entry second"
        try await pair.releaseA()
        await saving.value
        let previous = try XCTUnwrap(model.previousFailure?.text)
        XCTAssertEqual(previous, "Fictional entry first")
        try await pair.configureA(["POST /notes": ["body": note("first")]])
        await model.save(context: context)
        let blocked = try await pair.writesA()
        XCTAssertEqual(blocked.count, 1, "A second save must not replace the previous failed note")
        XCTAssertEqual(model.previousFailure?.text, previous)
        await model.save(text: previous, context: context)
        XCTAssertEqual(model.draft, "Fictional entry second")
        XCTAssertNil(model.previousFailure?.text)
        let writes = try await pair.writesA()
        XCTAssertEqual(writes.compactMap { $0.body?["text"] as? String }, [previous, previous])
        XCTAssertEqual(writes.first?.body?["id"] as? String, writes.last?.body?["id"] as? String)
    }

    func testDiscardingAFailedNoteKeepsTheNewDraftUntilItIsExplicitlySaved() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = pair.apiA
        store.destination = .notes
        let context = try XCTUnwrap(store.apiContext)
        let model = context.notes
        try await pair.configureA(["POST /notes": ["status": 503, "body": [:]]])
        model.draft = "Fictional entry first"
        await model.save(context: context)
        XCTAssertNotNil(model.saveFailure)
        model.draft = "Fictional entry second"
        try await pair.configureA([
            "GET /notes/history?limit=25": ["body": notesPage([])],
            "POST /notes": ["body": note("second")],
        ])
        try await DesktopSnapshotRenderer.render(
            DesktopLibraryStack { DesktopNotesView(context: context) }.environment(store),
            name: "library-notes-previous-save", size: CGSize(width: 640, height: 500)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Fictional entry first", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.element("notes-save", in: view).isAccessibilityEnabled())
            XCTAssertTrue(try DesktopAccessibilityDriver.element("notes-retry-previous", in: view).isAccessibilityEnabled())
        }
        let mounted = mount(.notes, store: store)
        defer { mounted.window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait { (try? DesktopAccessibilityDriver.element("notes-discard-previous", in: mounted.host)) != nil }
        try DesktopAccessibilityDriver.press("notes-discard-previous", in: mounted.host)
        try await wait { (try? self.control("notes-confirm-discard", mounted: mounted)) != nil }
        XCTAssertEqual(model.previousFailure?.text, "Fictional entry first")
        let discard = try control("notes-confirm-discard", mounted: mounted)
        XCTAssertTrue(discard.accessibilityPerformPress())
        try await wait {
            (try? DesktopAccessibilityDriver.element("notes-save", in: mounted.host).isAccessibilityEnabled()) == true
        }
        XCTAssertEqual(model.draft, "Fictional entry second")
        XCTAssertNil(model.previousFailure)
        XCTAssertNil(model.saveFailure)
        let prior = try await pair.writesA()
        XCTAssertEqual(prior.count, 1)
        try DesktopAccessibilityDriver.press("notes-save", in: mounted.host)
        try await wait { model.justSaved && model.draft.isEmpty }
        let writes = try await pair.writesA()
        XCTAssertEqual(writes.compactMap { $0.body?["text"] as? String }, ["Fictional entry first", "Fictional entry second"])
        XCTAssertNotEqual(writes.first?.body?["id"] as? String, writes.last?.body?["id"] as? String)
    }

    func testRetiredNotesCannotPublishAHeldWriteOrFollowTheNextAccount() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = pair.apiA
        let first = try XCTUnwrap(store.apiContext)
        first.notes.draft = "Only for this library"
        first.notes.editText = "Only in this editor"
        try await pair.configureA(["POST /notes": ["hold": true, "body": note("retired")]])
        let save = try XCTUnwrap(first.run { await first.notes.save(context: $0) })
        try await wait { try await pair.writesA().count == 1 }
        store.api = pair.apiB
        let second = try XCTUnwrap(store.apiContext)
        XCTAssertFalse(first.isCurrent)
        XCTAssertTrue(first.notes.draft.isEmpty)
        XCTAssertTrue(first.notes.editText.isEmpty)
        XCTAssertTrue(second.notes.draft.isEmpty)
        try await pair.releaseA()
        await save.value
        XCTAssertTrue(first.notes.notes.isEmpty)
        XCTAssertNil(first.notes.saveFailure)
        first.notes.draft = "Late input in the old editor"
        await first.notes.save(context: second)
        let writes = try await pair.writesB()
        XCTAssertTrue(writes.isEmpty)
        store.api = pair.apiA
        let returned = try XCTUnwrap(store.apiContext)
        XCTAssertFalse(returned.notes === first.notes)
        XCTAssertTrue(returned.notes.draft.isEmpty)
        XCTAssertTrue(returned.notes.notes.isEmpty)
    }

    func testOlderNotesSurviveRetryHeldPollAndFreshHeadWithoutDuplicates() async throws {
        let pair = try await ContextHTTPPair.start()
        defer { pair.stop() }
        let context = DesktopAPIContext(api: pair.apiA, id: 1)
        let model = context.notes
        let history = "GET /notes/history?limit=25"
        let older = history + "&cursor=earlier"
        let first = notesPage(["first", "second"], next: "earlier")
        try await pair.configureA([history: ["body": first]])
        await model.load(context: context)
        XCTAssertTrue(model.canLoadMore)
        try await pair.configureA([older: ["status": 503, "body": [:]]])
        await model.loadMore(context: context)
        XCTAssertNotNil(model.olderFailure)
        XCTAssertTrue(model.canLoadMore)
        try await pair.configureA([
            history: ["hold": true, "body": first],
            older: ["body": notesPage(["second", "third"])],
        ])
        let poll = try XCTUnwrap(context.run { await model.load(context: $0) })
        try await wait { try await pair.requestsA().count == 3 }
        await model.loadMore(context: context)
        try await pair.releaseA()
        await poll.value
        XCTAssertEqual(model.notes.map(\.id), ["first", "second", "third"])
        XCTAssertNil(model.olderFailure)
        XCTAssertFalse(model.canLoadMore)
        try await pair.configureA([history: ["body": notesPage(["new", "first"], next: "another")]])
        await model.load(context: context)
        XCTAssertEqual(model.notes.map(\.id), ["new", "first", "second", "third"])
        XCTAssertFalse(model.canLoadMore)
    }
}

/// A condition that returns after its deadline cannot establish timely readiness.
@MainActor
private enum DesktopContextWait {
    static func run(
        now: () -> ContinuousClock.Instant = { ContinuousClock.now },
        pause: () async throws -> Void = { try await Task.sleep(for: .milliseconds(25)) },
        _ condition: () async throws -> Bool
    ) async throws {
        let deadline = now() + .seconds(5)
        while now() < deadline {
            let satisfied = try await condition()
            guard now() < deadline else { throw URLError(.timedOut) }
            if satisfied { return }
            try await pause()
        }
        throw URLError(.timedOut)
    }
}

@MainActor
private final class ContextHTTPPair {
    struct Request {
        let method: String
        let path: String
        let body: [String: Any]?
    }

    let first: ScriptedAgentFixture
    let second: ScriptedAgentFixture
    let apiA: DesktopAPI
    let apiB: DesktopAPI
    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 3
        configuration.timeoutIntervalForResource = 3
        return URLSession(configuration: configuration)
    }()

    private init(_ first: ScriptedAgentFixture, _ second: ScriptedAgentFixture) throws {
        self.first = first
        self.second = second
        apiA = try Self.api(first.url)
        apiB = try Self.api(second.url)
    }

    static func start() async throws -> ContextHTTPPair {
        let first = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        do {
            let second = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
            return try ContextHTTPPair(first, second)
        } catch { first.stop()
            throw error
        }
    }

    static func api(_ url: URL) throws -> DesktopAPI {
        try DesktopAPI(connection: JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": url.absoluteString, "token": "gui-fixture-token",
        ])))
    }

    func stop() {
        session.invalidateAndCancel()
        first.stop()
        second.stop()
    }

    func configureA(_ routes: [String: Any]) async throws {
        _ = try await control(first.url, "fixture-config", body: ["routes": routes])
    }

    func configureB(_ routes: [String: Any]) async throws {
        _ = try await control(second.url, "fixture-config", body: ["routes": routes])
    }

    func releaseA() async throws {
        _ = try await control(first.url, "fixture-release", body: [:])
    }

    func heldControlA() async throws {
        _ = try await control(first.url, "fixture-owned-held-response")
    }

    func requestsA() async throws -> [Request] {
        try await requests(first.url)
    }

    func requestsB() async throws -> [Request] {
        try await requests(second.url)
    }

    func writesA() async throws -> [Request] {
        try await requestsA().filter { $0.method != "GET" }
    }

    func writesB() async throws -> [Request] {
        try await requestsB().filter { $0.method != "GET" }
    }

    private func requests(_ url: URL) async throws -> [Request] {
        let data = try await control(url, "fixture-context-status")
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let rows = try XCTUnwrap(object["requests"] as? [[String: Any]])
        return try rows.map { try .init(
            method: XCTUnwrap($0["method"] as? String),
            path: XCTUnwrap($0["path"] as? String),
            body: $0["body"] as? [String: Any]
        ) }
    }

    private func control(_ url: URL, _ path: String, body: [String: Any]? = nil) async throws -> Data {
        var request = URLRequest(url: url.appendingPathComponent(path))
        request.timeoutInterval = 3
        request.setValue("Bearer gui-fixture-token", forHTTPHeaderField: "Authorization")
        if let body { request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return data
    }
}

/// Runs only the exact mounted popup's ordinary AppKit tracking and item action.
@MainActor
private final class DesktopOwnedPopupTracking {
    private let picker: NSPopUpButton
    private let cell: NSCell
    private let menu: NSMenu
    private let root: NSView
    private let window: NSWindow
    private let title: String
    private var acceptingCallbacks = false
    private var began = false
    private var ended = false
    private var performedAction = false
    private var deadlineExpired = false
    private var trackingDeadline: ContinuousClock.Instant?
    private var refusal: String?
    private var stage = "not-started"
    private var choices: [String] = []
    private var namedPressSupported = false
    private var directPressSupported = false
    private var pressAccepted = false
    private var pressDispatch = "none"

    init(picker: NSPopUpButton, cell: NSCell, menu: NSMenu, root: NSView, window: NSWindow, title: String) {
        self.picker = picker
        self.cell = cell
        self.menu = menu
        self.root = root
        self.window = window
        self.title = title
    }

    private var owned: Bool {
        picker.window === window && picker.isDescendant(of: root) && window.contentView === root
            && picker.cell === cell && cell.controlView === picker && picker.menu === menu && window.isVisible
    }

    var facts: [String: Any] {
        [
            "stage": stage,
            "ownershipCurrent": owned,
            "began": began,
            "ended": ended,
            "controlEnabled": picker.isEnabled,
            "controlActionPresent": picker.action != nil,
            "namedPressSupported": namedPressSupported, "directPressSupported": directPressSupported,
            "pressAccepted": pressAccepted, "pressDispatch": pressDispatch,
            "nativeItemCount": menu.items.count,
            "selectedNativeTitle": String((picker.titleOfSelectedItem ?? "").prefix(240)),
            "nativeCellValue": String(cell.stringValue.prefix(240)),
            "performedItemAction": performedAction,
            "deadlineExpired": deadlineExpired,
            "refusal": refusal ?? "none",
            "choices": choices,
        ]
    }

    func select() async throws {
        guard owned, picker.isEnabled else {
            throw DesktopAccessibilityDriver.Failure("The exact owned popup must be enabled")
        }
        let object = cell as AnyObject
        namedPressSupported = (object.accessibilityActionNames?() ?? []).contains(.press)
            && object.accessibilityPerformAction != nil
        directPressSupported = object.accessibilityPerformPress != nil
        guard namedPressSupported || directPressSupported else {
            throw DesktopAccessibilityDriver.Failure("The exact observed popup cell must expose a public press action")
        }
        pressDispatch = namedPressSupported ? "named-public-press" : "public-press-selector"
        let deadline = ContinuousClock.now + .seconds(5)
        trackingDeadline = deadline
        acceptingCallbacks = true
        let center = NotificationCenter.default
        let begin = center.addObserver(forName: NSMenu.didBeginTrackingNotification, object: menu, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.trackingBegan() }
        }
        let end = center.addObserver(forName: NSMenu.didEndTrackingNotification, object: menu, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { if self?.acceptingCallbacks == true { self?.ended = true } }
        }
        let timer = Timer(timeInterval: 5, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.acceptingCallbacks else { return }
                self.deadlineExpired = true
                self.stage = "tracking-deadline"
                recordContextStage(.popupDeadline)
                self.menu.cancelTracking()
            }
        }
        RunLoop.main.add(timer, forMode: .default)
        RunLoop.main.add(timer, forMode: .eventTracking)
        defer {
            recordContextStage(.popupCleanupStarting)
            acceptingCallbacks = false
            timer.invalidate()
            center.removeObserver(begin)
            center.removeObserver(end)
            menu.cancelTracking()
            recordContextStage(.popupCleanupReturned)
        }
        stage = "dispatching-owned-public-press"
        recordContextStage(.popupPressStarting)
        pressAccepted = DesktopAccessibilityDriver.Element(object: object).accessibilityPerformPress()
        recordContextStage(.popupPressReturned)
        guard pressAccepted else {
            throw DesktopAccessibilityDriver.Failure("The exact popup's public press action was refused")
        }
        while !(began && performedAction && ended), !deadlineExpired, refusal == nil, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        try Task.checkCancellation()
        guard ContinuousClock.now < deadline, began, performedAction, ended, !deadlineExpired, refusal == nil else {
            throw DesktopAccessibilityDriver.Failure("The real owned popup tracking did not complete its expected item action")
        }
        stage = "owned-tracking-completed"
    }

    private func trackingBegan() {
        guard acceptingCallbacks, !began else { return }
        began = true
        stage = "tracking-began"
        recordContextStage(.popupTrackingBegan)
        RunLoop.main.perform(inModes: [.eventTracking]) { [weak self] in
            MainActor.assumeIsolated { self?.selectActualItem() }
        }
    }

    private func selectActualItem() {
        guard acceptingCallbacks, !performedAction, !ended, !deadlineExpired else { return }
        guard owned, menu.items.count <= 64 else { refuse("ownership-or-item-bound")
            return
        }
        choices = menu.items.map { String($0.title.prefix(240)) }
        let matches = menu.items.enumerated().filter { _, item in
            item.title == title && item.isEnabled && !item.isHidden && item.menu === menu
        }
        guard matches.count == 1, let (index, item) = matches.first,
              item.action != nil, item.target != nil else { refuse("unique-enabled-real-action-missing")
            return
        }
        stage = "sending-real-item-action"
        recordContextStage(.popupItemStarting)
        guard let trackingDeadline, ContinuousClock.now < trackingDeadline else {
            deadlineExpired = true
            refuse("tracking-deadline")
            return
        }
        performedAction = true
        menu.performActionForItem(at: index)
        recordContextStage(.popupItemReturned)
        stage = "real-item-action-returned"
        menu.cancelTracking()
    }

    private func refuse(_ reason: String) {
        refusal = reason
        stage = "tracking-refused"
        menu.cancelTracking()
    }
}

/// Fixed stage names only; emit before synchronous AppKit calls rather than
/// depending on a catch handler or an accessibility traversal after a blockage.
private enum DesktopContextStage: String {
    case capabilityWaiting = "capability-waiting"
    case capabilityPressStarting = "capability-press-starting"
    case capabilityPressReturned = "capability-press-returned"
    case modelChoiceWaiting = "model-choice-waiting"
    case modelChoiceObserved = "model-choice-observed"
    case currentSaveStarting = "current-save-starting"
    case currentSaveReturned = "current-save-returned"
    case currentConsentWaiting = "current-consent-waiting"
    case currentConsentObserved = "current-consent-observed"
    case currentNoWritesStarting = "current-no-writes-starting"
    case currentNoWritesReturned = "current-no-writes-returned"
    case currentConsentLookupStarting = "current-consent-lookup-starting"
    case currentConsentLookupReturned = "current-consent-lookup-returned"
    case currentConsentPressStarting = "current-consent-press-starting"
    case currentConsentPressReturned = "current-consent-press-returned"
    case currentFirstWriteWaiting = "current-first-write-waiting"
    case currentFirstWriteObserved = "current-first-write-observed"
    case currentHeldWriteReadStarting = "current-held-write-read-starting"
    case currentHeldWriteReadReturned = "current-held-write-read-returned"
    case currentUnacknowledgedAXStarting = "current-unacknowledged-axstarting"
    case currentUnacknowledgedAXReturned = "current-unacknowledged-axreturned"
    case currentRouteUpdateStarting = "current-route-update-starting"
    case currentRouteUpdateReturned = "current-route-update-returned"
    case currentReleaseStarting = "current-release-starting"
    case currentReleaseReturned = "current-release-returned"
    case currentFreshAXWaiting = "current-fresh-axwaiting"
    case currentFreshAXObserved = "current-fresh-axobserved"
    case currentFinalProofStarting = "current-final-proof-starting"
    case currentFinalProofReturned = "current-final-proof-returned"
    case currentWindowCleanupStarting = "current-window-cleanup-starting"
    case currentWindowCleanupReturned = "current-window-cleanup-returned"
    case currentFixtureCleanupStarting = "current-fixture-cleanup-starting"
    case currentFixtureCleanupReturned = "current-fixture-cleanup-returned"

    case observationJoinStarting = "observation-join-starting", observationJoinReturned = "observation-join-returned"
    case observationCleanupBlocked = "observation-cleanup-blocked"
    case offMacEntered = "off-mac-entered"
    case fixturesStarting = "fixtures-starting", fixturesReady = "fixtures-ready"
    case configurationStarting = "configuration-starting", configurationReturned = "configuration-returned"
    case modelReadStarting = "model-read-starting", modelReadReturned = "model-read-returned"
    case mountStarting = "mount-starting", mountReturned = "mount-returned"
    case materializeStarting = "materialize-starting", materializeReturned = "materialize-returned"
    case popupPressStarting = "popup-press-starting", popupPressReturned = "popup-press-returned"
    case popupTrackingBegan = "popup-tracking-began", popupDeadline = "popup-deadline"
    case popupItemStarting = "popup-item-starting", popupItemReturned = "popup-item-returned"
    case popupCleanupStarting = "popup-cleanup-starting", popupCleanupReturned = "popup-cleanup-returned"
    case savePressStarting = "save-press-starting", savePressReturned = "save-press-returned"
    case consentWaiting = "consent-waiting", consentObserved = "consent-observed"
    case contextReplacementStarting = "context-replacement-starting", contextReplacementReturned = "context-replacement-returned"
    case retiredConsentPressStarting = "retired-consent-press-starting", retiredConsentPressReturned = "retired-consent-press-returned"
    case writeCheckStarting = "write-check-starting", writeCheckReturned = "write-check-returned"
    case windowCleanupStarting = "window-cleanup-starting", windowCleanupReturned = "window-cleanup-returned"
    case fixtureCleanupStarting = "fixture-cleanup-starting", fixtureCleanupReturned = "fixture-cleanup-returned"
}

private func recordContextStage(_ stage: DesktopContextStage) {
    FileHandle.standardError.write(Data("desktop-context-stage:\(stage.rawValue)\n".utf8))
}
