// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Settings never offers an action the library can't carry out: it leaves the control out and, where
/// the person would wonder, says in one line what would make it available.
@MainActor
final class DesktopSettingsUnavailableActionsTests: XCTestCase {
    private static func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func store(phase: String) throws -> DesktopStore {
        let store = DesktopStore.preview()
        store.state = try Self.decode(DesktopState.self, """
        {"phase":"\(phase)","mode":"home","encrypted":true,"connection":{"url":"https://gateway.example.com","token":"fixture-only"}}
        """)
        return store
    }

    private func render(_ view: some View, store: DesktopStore, name: String, validate: @escaping (NSView) throws -> Void) async throws {
        try await DesktopSnapshotRenderer.render(
            NavigationStack { view }.environment(store),
            name: "settings-unavailable-" + name, size: CGSize(width: 860, height: 900), validate: validate
        )
    }

    private func identifiers(in view: NSView) throws -> Set<String> {
        try Set(DesktopAccessibilityDriver.elements(in: view).compactMap { $0.accessibilityIdentifier() }.filter { !$0.isEmpty })
    }

    func testTheWebPageIsOfferedOnlyOnceTheLibraryCanOpenIt() async throws {
        let starting = try store(phase: "waiting")
        starting.settingsTab = DesktopSettingsTab.general.rawValue
        try await render(DesktopSettingsView(), store: starting, name: "general-starting") { view in
            XCTAssertFalse(try self.identifiers(in: view).contains("settings-open-portal"))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Available once your library is running.", in: view))
        }
        let ready = try store(phase: "ready")
        ready.settingsTab = DesktopSettingsTab.general.rawValue
        try await render(DesktopSettingsView(), store: ready, name: "general-ready") { view in
            XCTAssertTrue(try self.identifiers(in: view).contains("settings-open-portal"))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Available once your library is running.", in: view))
        }
    }

    func testAnUpdateWithoutTheRuntimesConfirmationOffersNoStepAndNoEmptyMenu() async throws {
        let store = try store(phase: "ready")
        let valid = String(repeating: "a", count: 64)
        for (confirmation, offered) in [(valid, true), ("not-a-confirmation", false)] {
            store.update = try Self.decode(DesktopUpdatePresentation.self, """
            {"kind":"desktopUpdate","phase":"candidateStarted","currentVersion":"1.0.0","targetVersion":"1.1.0",
             "message":"Check the new version.","confirmationId":"\(confirmation)"}
            """)
            try await render(DesktopUpdatesView(loadStatus: false), store: store, name: "updates-\(offered)") { view in
                let shown = try self.identifiers(in: view)
                XCTAssertEqual(shown.contains("update-primary"), offered)
                XCTAssertEqual(shown.contains("update-actions"), offered, "The go-back menu exists only when its one entry can act")
            }
        }
    }

    func testASavedFileOmnesisCantReadHasNoActionsAndSaysWhy() async throws {
        let store = try store(phase: "ready")
        let created = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-3600))
        let artifacts = try Self.decode([DesktopArtifact].self, """
        [{"id":"\(String(repeating: "c", count: 64))","kind":"backup","createdAt":"\(created)","bytes":1024,"encrypted":true,"protection":"encrypted-payloads"},
         {"id":"unreadable","kind":"backup","createdAt":"\(created)","bytes":2048,"encrypted":true,"protection":"encrypted-payloads"}]
        """)
        try await render(DesktopBackupsView(initialArtifacts: artifacts), store: store, name: "backups-unreadable") { view in
            let shown = try self.identifiers(in: view)
            XCTAssertTrue(shown.contains("backup-actions-" + String(repeating: "c", count: 64)))
            XCTAssertFalse(shown.contains("backup-actions-unreadable"))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("so it can’t save a copy", in: view))
        }
    }

    func testAFailedSettingsActionNamesTheProblemAndCancellationStaysQuiet() {
        let failure = DesktopSettingsError.failure(URLError(.cannotConnectToHost), "The backup didn’t start. Try again.")
        XCTAssertEqual(failure.localizedDescription, "Omnesis couldn’t reach your library. Try again in a moment.")
        let other = DesktopSettingsError.failure(DesktopAPIError.message("fixture internal detail"), "The backup didn’t start. Try again.")
        XCTAssertEqual(other.localizedDescription, "The backup didn’t start. Try again.")
        XCTAssertTrue(DesktopSettingsError.failure(CancellationError(), "unused") is CancellationError)
    }

    func testGeneralSaysALaptopPausesAndADesktopShowsHowItComesBackAfterARestart() async throws {
        let cases: [(String, DesktopMacServerPowerObservation, String, Bool)] = [
            ("laptop", .init(status: .sleepEnabled, laptop: true, restart: .waitsForSignIn(fileVault: false)), "Pauses asleep", false),
            ("desktop-ready", .init(status: .ready, restart: .automatic), "After a restart, Omnesis starts by itself", false),
            ("desktop-waits", .init(status: .ready, restart: .waitsForSignIn(fileVault: false)), "After a restart, Omnesis waits until you sign in", true),
        ]
        for (name, observation, shown, offersUsers) in cases {
            let store = DesktopStore(startRuntime: false, serverPower: DesktopMacServerPowerFlow(probe: { observation }))
            store.state = try Self.decode(DesktopState.self, #"{"phase":"ready","mode":"home","encrypted":true}"#)
            store.settingsTab = DesktopSettingsTab.general.rawValue
            await store.serverPower.refresh()
            try await render(DesktopSettingsView(), store: store, name: "general-power-" + name) { view in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(shown, in: view))
                let ids = try self.identifiers(in: view)
                XCTAssertEqual(ids.contains("settings-restart"), name != "laptop", "A laptop gets no restart row in Settings")
                XCTAssertEqual(ids.contains("settings-users-and-groups"), offersUsers)
            }
        }
    }
}
