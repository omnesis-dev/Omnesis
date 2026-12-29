// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Settings while the library is closed says so instead of loading for ever.
@MainActor
final class DesktopClosedLibraryTests: XCTestCase {
    private func store(_ json: String) throws -> DesktopStore {
        let store = DesktopStore.preview()
        store.state = try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
        return store
    }

    func testSectionsOfTheLibrarySayWhyTheyAreClosed() async throws {
        let store = try store(#"{"phase":"waiting","mode":"joined"}"#)
        for tab in [DesktopSettingsTab.ai, .storage, .memory, .privacy, .backups] {
            store.settingsTab = tab.rawValue
            try await DesktopSnapshotRenderer.render(
                NavigationStack { DesktopSettingsView() }.environment(store), name: "settings-closed-\(tab.rawValue)",
                size: CGSize(width: 860, height: 620)
            ) { view in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Looking for your library", in: view), tab.rawValue)
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("Loading…", in: view), tab.rawValue)
            }
        }
    }

    func testBackupsStillOffersARestoreWhenTheLibraryCannotStart() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home","startFailure":"damaged"}"#)
        store.settingsTab = DesktopSettingsTab.backups.rawValue
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopSettingsView() }.environment(store), name: "settings-closed-restore", size: CGSize(width: 860, height: 620)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your library can’t start", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Restore from a backup", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Export your information", in: view))
        }
    }

    func testEveryStateHasItsOwnWords() throws {
        for (json, title) in [
            (#"{"phase":"waiting","mode":"home","stopped":true}"#, "Omnesis is stopped on this Mac"),
            (#"{"phase":"waiting","mode":"home","pending":"restore"}"#, "Finish restoring your backup"),
            (#"{"phase":"waiting","mode":"home","pending":"update"}"#, "Finish updating Omnesis"),
            (#"{"phase":"accountRequired","mode":"home"}"#, "Connect your Omnesis account"),
            (#"{"phase":"preparing","mode":"home"}"#, "Preparing your library"),
            (#"{"phase":"waiting","mode":"home"}"#, "Starting your library"),
            (#"{"phase":"error","mode":"joined","pairingRepairRequired":true}"#, "Reconnect this Mac"),
            (#"{"phase":"error","mode":"home","keyMissing":true}"#, "Your library’s key is missing"),
            (#"{"phase":"error","mode":"joined","keyMissing":true}"#, "Connect this Mac again"),
        ] {
            XCTAssertEqual(DesktopClosedLibraryCard.status(of: try store(json)).title, title)
        }
    }
}
