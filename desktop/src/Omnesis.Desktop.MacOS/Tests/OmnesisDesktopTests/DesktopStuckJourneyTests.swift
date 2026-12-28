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
}
