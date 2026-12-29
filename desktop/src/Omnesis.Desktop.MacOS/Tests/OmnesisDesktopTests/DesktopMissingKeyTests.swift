// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The Keychain answers, but this Mac's key is gone from it.
@MainActor
final class DesktopMissingKeyTests: XCTestCase {
    private static let size = CGSize(width: 1080, height: 740)
    private static let message = "Your library's key is no longer in your Mac's Keychain."

    private func store(mode: String) throws -> DesktopStore {
        let store = DesktopStore.preview()
        store.state = try JSONDecoder().decode(DesktopState.self, from: JSONSerialization.data(withJSONObject: [
            "phase": "error", "mode": mode, "keyMissing": true, "message": Self.message,
        ]))
        store.failure = Self.message
        return store
    }

    private func enabled(_ identifier: String, in view: NSView) throws -> Bool {
        try DesktopAccessibilityDriver.element(identifier, in: view).isAccessibilityEnabled()
    }

    private func has(_ identifier: String, in view: NSView) throws -> Bool {
        try DesktopAccessibilityDriver.elements(in: view).contains { $0.accessibilityIdentifier() == identifier }
    }

    private func wait(_ condition: () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while try !condition() {
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(25))
        }
    }

    func testALibraryWithoutItsKeyLeadsToTheRecoveryFileAndBack() async throws {
        let store = try self.store(mode: "home")
        try await DesktopSnapshotRenderer.renderVisibleWindow(
            DesktopRootView().environment(store), name: "library-key-missing", size: CGSize(width: 860, height: 600)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your library’s key is missing", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Did you save a recovery key?", in: view))
            XCTAssertFalse(try self.has("runtime-error", in: view), "The reason for the page is not a second failure")
            XCTAssertTrue(try self.enabled("onboarding-error-retry", in: view))
            XCTAssertTrue(try self.enabled("setup-settings", in: view))
            try DesktopAccessibilityDriver.press("key-missing-recover", in: view)
            try await self.wait { try self.has("recovery-import-code", in: view) }
            try DesktopAccessibilityDriver.press("recovery-import-cancel", in: view)
            try await self.wait { try !store.presentRecovery && self.has("key-missing-recover", in: view) }
            try await self.wait { view.window?.title == "Omnesis" }
        }
    }

    func testTheRecoveryPageOffersNoNewKeyAndKeepsARefusedFileInView() async throws {
        let store = try self.store(mode: "home")
        // A saved key whose check fails without the library's key would otherwise offer a new one.
        store.recoveryStatus = try JSONDecoder().decode(
            DesktopRecoveryStatus.self, from: Data(#"{"available":true,"hasEnvelope":true,"envelopeValid":false}"#.utf8)
        )
        let page = NavigationStack { DesktopRecoveryView() }.environment(store)
        let size = CGSize(width: 860, height: 600)
        try await DesktopSnapshotRenderer.renderVisibleWindow(page, name: "recovery-without-key", size: size) { view in
            try await self.wait { try self.has("recovery-import-code", in: view) }
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Create New Key", in: view))
            XCTAssertFalse(try self.has("recovery-protection-error", in: view), "Nothing has failed on this page yet")
        }
        try await DesktopSnapshotRenderer.renderVisibleWindow(page, name: "recovery-without-key-refused", size: size) { view in
            try await self.wait { try self.has("recovery-import-code", in: view) }
            // The next status check gives the library's own reason again; the refusal stays.
            store.recoveryImportFailure = "Recovery was not completed. Check the file and the code."
            store.failure = Self.message
            try await self.wait { try self.has("recovery-protection-error", in: view) }
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Recovery was not completed.", in: view))
        }
    }

    func testAMacThatLostTheKeyToItsConnectionCanConnectAgain() async throws {
        let store = try self.store(mode: "joined")
        try await DesktopSnapshotRenderer.render(
            DesktopRootView().environment(store), name: "connection-key-missing", size: Self.size
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Connect this Mac again", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Connect Again…", in: view))
            XCTAssertTrue(try self.enabled("account-other-library", in: view))
            XCTAssertTrue(try self.enabled("onboarding-error-retry", in: view))
            XCTAssertTrue(try self.enabled("setup-settings", in: view))
            XCTAssertFalse(try self.has("key-missing-recover", in: view), "The recovery key belongs to the library, not to this Mac")
        }
    }
}
