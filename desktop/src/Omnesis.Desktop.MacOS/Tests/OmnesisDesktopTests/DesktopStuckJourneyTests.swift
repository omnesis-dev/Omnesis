// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Every state before the library opens leaves the person a way on: to try again, to change their mind,
/// or to reach Settings.
@MainActor
final class DesktopStuckJourneyTests: XCTestCase {
    private static let size = CGSize(width: 1080, height: 740)

    private func state(_ json: String) throws -> DesktopState {
        try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
    }

    private func enabled(_ identifier: String, in view: NSView) throws -> Bool {
        try DesktopAccessibilityDriver.element(identifier, in: view).isAccessibilityEnabled()
    }

    private func has(_ identifier: String, in view: NSView) throws -> Bool {
        try DesktopAccessibilityDriver.elements(in: view).contains { $0.accessibilityIdentifier() == identifier }
    }

    func testACancelledStartOffersAWorkingWayToStartAgain() async throws {
        let bridge = RuntimeBridge(preparation: { _ in
            try await Task.sleep(for: .seconds(30))
            throw CancellationError()
        })
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true)
        store.start()
        await store.cancelStartup()
        XCTAssertTrue(store.startupCancelled)
        XCTAssertEqual(DesktopLibraryStatus.of(store), .init(kind: .off, label: "Not running"))
        try await DesktopSnapshotRenderer.render(DesktopRootView().environment(store), name: "startup-cancelled", size: Self.size) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Start-up was cancelled", in: view))
            XCTAssertTrue(try self.enabled("startup-cancelled-retry", in: view))
        }
        store.start()
        XCTAssertFalse(store.startupCancelled)
        XCTAssertTrue(store.launchingRuntime)
        await store.cancelStartup()
    }

    func testALibraryThatCannotStartSaysWhyAndOffersABackupWhereOneHelps() async throws {
        for (reason, title, restores) in [
            ("damaged", "Your library is damaged", true),
            ("settings", "Your library’s settings are damaged", true),
            ("forbidden", "Omnesis can’t save in your library’s folder", false),
            ("full", "There isn’t enough free space on this Mac", false),
            ("newer", "Your library needs a newer version of Omnesis", false),
        ] {
            let memory = DesktopSetupMemory(defaults: nil)
            memory.markCompleted()
            let store = DesktopStore(startRuntime: false, nativeOwnerVerified: true, setupMemory: memory)
            store.state = try state(#"{"phase":"waiting","mode":"home","startFailure":"\#(reason)"}"#)
            XCTAssertFalse(store.showsStartingScreen, "A known reason is never shown as still starting")
            XCTAssertEqual(DesktopLibraryStatus.of(store).kind, .failed)
            try await DesktopSnapshotRenderer.render(DesktopRootView().environment(store), name: "start-failure-\(reason)", size: Self.size) { view in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your library can’t start", in: view))
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(title, in: view))
                XCTAssertTrue(try self.enabled("setup-settings", in: view))
                XCTAssertEqual(try self.has("library-start-restore", in: view), restores)
                if restores { XCTAssertTrue(try self.enabled("library-start-restore", in: view)) }
                XCTAssertEqual(try self.has("update-get-omnesis", in: view), reason == "newer")
            }
        }
    }

    func testAReasonThisVersionDoesNotKnowIsAnOrdinaryWait() throws {
        let store = DesktopStore.preview()
        store.setupMemory.markCompleted()
        store.state = try state(#"{"phase":"waiting","mode":"home","startFailure":"invented-reason"}"#)
        XCTAssertNil(store.state.startProblem)
        XCTAssertTrue(store.showsStartingScreen)
    }

    func testRestoringFromTheStartFailureKeepsItsPageWhileTheLibraryIsChecked() throws {
        let store = DesktopStore.preview()
        store.setupMemory.markCompleted()
        store.state = try state(#"{"phase":"waiting","mode":"home","startFailure":"damaged"}"#)
        store.presentRestore = true
        store.state = try state(#"{"phase":"waiting","mode":"home"}"#)
        XCTAssertFalse(store.showsStartingScreen, "A status check must not replace the backup being chosen")
        store.activeRestore = DesktopRestoreBackupFlow(of: store)
        XCTAssertFalse(store.presentRestore, "The running restore owns the window")
    }

    func testAJoinedMacCanFinishWithoutCollecting() async throws {
        let store = DesktopStore.preview()
        store.state = try state(#"{"phase":"waiting","mode":"joined","pendingSignIn":"collector"}"#)
        try await DesktopSnapshotRenderer.render(DesktopRootView().environment(store), name: "pending-collection-approval", size: Self.size) { view in
            for identifier in ["resume-library-sign-in", "resume-library-use-only", "setup-settings"] {
                XCTAssertTrue(try self.enabled(identifier, in: view), identifier)
            }
        }
        store.state = try state(#"{"phase":"waiting","mode":"joined","pendingSignIn":"interactive"}"#)
        try await DesktopSnapshotRenderer.render(DesktopRootView().environment(store), name: "pending-library-approval", size: Self.size) { view in
            XCTAssertFalse(try self.has("resume-library-use-only", in: view), "Nothing opens before the library is approved")
            XCTAssertTrue(try self.enabled("setup-settings", in: view))
        }
    }

    func testEveryWaitForAnInstalledLibraryReachesSettings() async throws {
        for (name, json) in [
            ("stopped", #"{"phase":"waiting","mode":"home","stopped":true}"#),
            ("elsewhere", #"{"phase":"waiting","mode":"joined","homeName":"Studio iMac"}"#),
            ("repair", #"{"phase":"error","mode":"joined","pairingRepairRequired":true}"#),
        ] {
            let store = DesktopStore.preview()
            store.state = try state(json)
            try await DesktopSnapshotRenderer.render(DesktopRootView().environment(store), name: "settings-link-\(name)", size: Self.size) { view in
                XCTAssertTrue(try self.enabled("setup-settings", in: view), name)
            }
        }
    }

    func testAJoinedMacThatCannotOpenItsLibraryCanUseAnother() async throws {
        let joined = #""mode":"joined","installationId":"desktop-0000000000000001""#
        for (name, json) in [
            ("sign-in", #"{"phase":"waiting","pendingSignIn":"interactive",\#(joined)}"#),
            ("elsewhere", #"{"phase":"waiting","homeName":"Studio iMac",\#(joined)}"#),
            ("repair", #"{"phase":"error","pairingRepairRequired":true,\#(joined)}"#),
            ("error", #"{"phase":"error","message":"Omnesis could not connect. Check your internet connection and try again.",\#(joined)}"#),
        ] {
            let store = DesktopStore.preview()
            store.state = try state(json)
            try await DesktopSnapshotRenderer.render(DesktopRootView().environment(store), name: "other-library-\(name)", size: Self.size) { view in
                XCTAssertTrue(try self.enabled("account-other-library", in: view), name)
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Use a Different Library…", in: view), name)
                XCTAssertTrue(try self.enabled("setup-settings", in: view), name)
            }
        }
        // Without the library's identity there is nothing the reset could check, so Settings is the way.
        let unnamed = DesktopStore.preview()
        unnamed.state = try state(#"{"phase":"waiting","mode":"joined","homeName":"Studio iMac"}"#)
        try await DesktopSnapshotRenderer.render(DesktopRootView().environment(unnamed), name: "other-library-unnamed", size: Self.size) { view in
            XCTAssertFalse(try self.has("account-other-library", in: view))
        }
    }

    private func refusedStore(needsPairing: Bool, sources: String = "[]") throws -> DesktopStore {
        let store = DesktopStore(startRuntime: false, nativeOwnerVerified: true, monitorPrerequisites: false)
        store.state = try state(#"""
        {"phase":"ready","mode":"joined","installationId":"desktop-0000000000000001","encrypted":true,"collecting":true,
         "connection":{"url":"http://127.0.0.1:17604","token":"fixture","deviceId":"viewer","collectorDeviceId":"here"}}
        """#)
        let connection = try XCTUnwrap(store.state.connection)
        store.api = try DesktopAPI(connection: connection)
        store.devices = try JSONDecoder().decode([DesktopDevice].self, from: Data(#"""
        [{"id":"here","kind":"collector","name":"Desk Mac","online":false,\#(needsPairing ? #""needsPairing":true"# : #""revokedAt":1"#)}]
        """#.utf8))
        store.sources = try JSONDecoder().decode([DesktopSource].self, from: Data(sources.utf8))
        return store
    }

    func testALibraryThatRefusesThisMacSaysSoAndLeadsToReconnecting() async throws {
        for needsPairing in [true, false] {
            let store = try refusedStore(needsPairing: needsPairing)
            XCTAssertTrue(store.collectorRefused)
            XCTAssertTrue(store.requiredSetupNeedsAction)
            XCTAssertFalse(store.requiredSetupReady)
            try await DesktopSnapshotRenderer.render(
                VStack(spacing: 24) {
                    DesktopSetupReadinessView()
                    DesktopFindingSources()
                }.padding(24).environment(store),
                name: "collector-refused-\(needsPairing ? "pairing" : "removed")", size: CGSize(width: 740, height: 520)
            ) { view in
                XCTAssertTrue(try self.enabled("setup-reconnect-collector", in: view))
                XCTAssertTrue(try self.enabled("finding-sources-reconnect", in: view))
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("so its sources can’t be added", in: view))
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("Finding available sources", in: view))
            }
            store.openCollecting()
            XCTAssertEqual(store.destination, .settings)
            XCTAssertTrue(store.showCollecting)
        }
        let collecting = try refusedStore(
            needsPairing: true,
            sources: #"[{"id":"notes","type":"example","accountId":"Notes","enabled":true,"deviceId":"here"}]"#
        )
        XCTAssertFalse(collecting.localCollectionIdentityReady)
        collecting.devices = try JSONDecoder().decode([DesktopDevice].self, from: Data(#"""
        [{"id":"here","kind":"collector","name":"Desk Mac","online":true},{"id":"old","kind":"collector","name":"Old Mac","online":false,"revokedAt":1}]
        """#.utf8))
        XCTAssertFalse(collecting.collectorRefused, "Another computer's removal says nothing about this one")
    }

    func testAPageNothingOpensSaysSo() throws {
        let store = DesktopStore.preview()
        var opens = false
        store.openURL = { _ in opens }
        XCTAssertFalse(store.openBrowser(try XCTUnwrap(URL(string: "https://example.com/account"))))
        XCTAssertEqual(store.failure, "Omnesis couldn’t open the page. Check that this Mac has a web browser.")
        XCTAssertTrue(DesktopFailureNotice.isPlain(store.failure ?? ""))
        store.failure = nil
        XCTAssertFalse(store.open(try XCTUnwrap(URL(string: "example-notes://note/1"))))
        XCTAssertFalse(store.failure?.contains("browser") ?? true)
        opens = true
        store.failure = nil
        XCTAssertTrue(store.openBrowser(try XCTUnwrap(URL(string: "https://example.com/account"))))
        XCTAssertNil(store.failure)
    }
}
