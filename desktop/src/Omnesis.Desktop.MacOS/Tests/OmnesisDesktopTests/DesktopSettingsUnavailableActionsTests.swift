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
        let cases: [(String?, String?, String, Bool, Bool)] = [
            (valid, "snapshot", "legacy", true, true),
            (valid, "none", "forward-only", true, false),
            (valid, nil, "unknown-recovery", true, false),
            ("not-a-confirmation", "snapshot", "invalid", false, false),
            (nil, "snapshot", "missing", false, false),
        ]
        for (confirmation, recovery, label, canFinish, canGoBack) in cases {
            let field = confirmation.map { #","confirmationId":"\#($0)""# } ?? ""
            let policy = recovery.map { #","recovery":"\#($0)""# } ?? ""
            store.update = try Self.decode(DesktopUpdatePresentation.self, """
            {"kind":"desktopUpdate","phase":"candidate-started","currentVersion":"1.0.0","targetVersion":"1.1.0",
             "message":"Check the new version."\(field)\(policy)}
            """)
            try await render(DesktopUpdatesView(loadStatus: false), store: store, name: "updates-\(label)") { view in
                let shown = try self.identifiers(in: view)
                XCTAssertEqual(shown.contains("update-primary"), canFinish)
                XCTAssertEqual(shown.contains("update-actions"), canGoBack, "The go-back menu exists only when its one entry can act")
            }
        }
    }

    func testASavedFileOmnesisCantReadHasNoActionsAndSaysWhy() async throws {
        let store = try store(phase: "ready")
        let created = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-3600))
        let artifacts = try Self.decode([DesktopArtifact].self, """
        [{"id":"\(String(
            repeating: "c",
            count: 64
        ))","kind":"backup","createdAt":"\(created)","bytes":1024,"encrypted":true,"protection":"encrypted-payloads"},
         {"id":"unreadable","kind":"backup","createdAt":"\(ISO8601DateFormatter()
            .string(from: Date()))","bytes":2048,"encrypted":true,"protection":"encrypted-payloads"}]
        """)
        try await render(DesktopBackupsView(initialArtifacts: artifacts), store: store, name: "backups-unreadable") { view in
            let shown = try self.identifiers(in: view)
            XCTAssertTrue(shown.contains("backup-actions-" + String(repeating: "c", count: 64)))
            XCTAssertFalse(shown.contains("backup-actions-unreadable"))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis couldn’t check the latest backup", in: view))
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
            ("battery", .init(status: .onBattery, laptop: true, staysAwakeOnPower: true), "On battery", false),
            ("laptop", .init(status: .sleepEnabled, laptop: true, restart: .waitsForSignIn(fileVault: false)), "Can sleep", false),
            ("desktop-ready", .init(status: .ready, restart: .automatic), "After a restart, Omnesis starts by itself", false),
            (
                "desktop-waits",
                .init(status: .ready, restart: .waitsForSignIn(fileVault: false)),
                "After a restart, Omnesis waits until you sign in",
                true
            ),
        ]
        for (name, observation, shown, offersUsers) in cases {
            let store = DesktopStore(startRuntime: false, serverPower: DesktopMacServerPowerFlow(probe: { observation }))
            store.state = try Self.decode(DesktopState.self, #"{"phase":"ready","mode":"home","encrypted":true}"#)
            store.settingsTab = DesktopSettingsTab.general.rawValue
            await store.serverPower.refresh()
            try await render(DesktopSettingsView(), store: store, name: "general-power-" + name) { view in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(shown, in: view))
                let ids = try self.identifiers(in: view)
                XCTAssertEqual(ids.contains("settings-restart"), !observation.laptop, "A laptop gets no restart row in Settings")
                XCTAssertEqual(ids.contains("settings-users-and-groups"), offersUsers)
            }
        }
    }

    func testStoragePreviewShowsBothSidesOfTheCutoffAndKeepsThePartialMonthSeparate() async throws {
        let store = try store(phase: "ready")
        let snapshot = try Self.decode(DesktopStorageSnapshot.self, """
        {"pressure":{"state":"normal"},"policy":{},"cleanupJobs":[],"retention":[],
         "logical":{"sources":[{"sourceId":"notes","payloadBytes":6000000,"months":[
         {"month":"2026-01","payloadBytes":3000000},{"month":"2026-02","payloadBytes":1000000},
         {"month":"2026-03","payloadBytes":2000000}]}]}}
        """)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-03-15T12:00:00Z"))
        let preview = snapshot.retentionPreview(sourceId: "notes", days: 30, now: now)
        let view = DesktopRetentionPreview(preview: preview, current: "Keep everything", days: 30)
        try await render(view.padding(24), store: store, name: "storage-preview") { hosting in
            for label in ["Keep the last 30 days", "Estimated removal", "Uncertain", "Storage by month"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(label, in: hosting), label)
            }
            for size: Int64 in [1_000_000, 2_000_000, 3_000_000] {
                let text = DesktopStorageSnapshot.size(size)
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(text, in: hosting), text)
            }
        }
    }

    func testStorageShowsTheDiskTheRuleItKeepsAndWhatEachSourceTakes() async throws {
        let store = try store(phase: "ready")
        store.sources = try Self.decode([DesktopSource].self, """
        [{"id":"notes-1","type":"example-notes","accountId":"local","enabled":true,"deviceId":"device-1"}]
        """)
        let snapshot = try Self.decode(DesktopStorageSnapshot.self, """
        {"pressure":{"state":"normal","usageBytes":5000000,"volumes":[{"id":"root","totalBytes":500000000000,"availableBytes":120000000000}],
          "policy":{"maxDiskUsedPercent":95,"minFreeBytes":2147483648}},
         "policy":{"maxBytes":null},"cleanupJobs":[],"retention":[],
         "logical":{"sources":[{"sourceId":"notes-1","documents":4,"payloadBytes":3000000,"months":[]}]}}
        """)
        try await render(DesktopStorageView(snapshot: snapshot), store: store, name: "storage-measured") { view in
            let free = DesktopStorageSnapshot.size(120_000_000_000)
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("The disk has \(free) free", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("95% full", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains(DesktopStorageSnapshot.size(3_000_000), in: view))
        }
    }
}
