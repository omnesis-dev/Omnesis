// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window while a library is restored from a backup.
@MainActor
final class DesktopGalleryRestoreTests: XCTestCase {
    private typealias Service = DesktopGalleryService
    private static let id = "11b83913-f756-49de-b582-b53d7b76ff58"
    private static let backup = "A saved backup of the pictured library."

    // MARK: What the service answers

    private static func status(_ status: String, back: Bool = false, _ review: String = "") -> Service.Answer {
        .result(#"""
        {"kind":"desktopRestoreStatus","operationId":"\#(id)","status":"\#(status)","canRecover":\#(back),"recoveryCopyRetained":\#(back)\#(
            review
        )}
        """#)
    }

    private static let choices = #"""
    ,"review":{"version":1,"modelAssignments":{"agent":"Acme AI · acme-large","transcriber":"Acme AI · acme-voice"},
     "storageRetention":[{"sourceId":"mail:maya","maxAgeDays":90}],"activityRetention":{}}
    """#
    private static let noChoices = #","review":{"version":1,"modelAssignments":{},"storageRetention":[],"activityRetention":{}}"#

    private static let locked = Service.Answer.result(#"""
    {"kind":"desktopRestorePreview","importId":"\#(id)","status":"needs-recovery-code","needsRecoveryCode":true,"hasRecoveryEnvelope":true}
    """#)
    private static let lockedWithoutFile = Service.Answer.result(#"""
    {"kind":"desktopRestorePreview","importId":"\#(id)","status":"needs-recovery-code","needsRecoveryCode":true,"hasRecoveryEnvelope":false}
    """#)
    private static let holds = Service.Answer.result(#"""
    {"kind":"desktopRestorePreview","importId":"\#(id)","status":"ready","needsRecoveryCode":false,"hasRecoveryEnvelope":true,
     "protection":"encrypted-payloads","createdAt":"2026-05-01T10:00:00.000Z","version":"1.2.0",
     "confirmationId":"\#(DesktopGallerySettingsTests.confirmation)","willCreateRecoveryCopy":true,"willPauseModelRoles":true,
     "willPauseAutomaticDeletion":true,"summary":{"documents":8120,"sources":4,"watches":2,"analyticsRows":1200}}
    """#)

    private static let closed = #"{"phase":"waiting","mode":"home","encrypted":true}"#
    private static let applied = Service.Answer.state(closed, result: #"""
    {"kind":"desktopRestoreResult","status":"committed","modelRolesPaused":true,"automaticDeletionPaused":true,"runtimeStopped":true,
     "recoveryCopyRetained":true,"sourcesPaused":4,"watchesPaused":2}
    """#)

    private static func answers(_ more: [String: Service.Answer] = [:]) -> [String: Service.Answer] {
        [
            "restoreStatus": status("idle"),
            "restorePrepareImport": .result(#"{"kind":"desktopRestoreImport","importId":"\#(id)","maxBytes":1048576}"#),
            "restoreImport": .result(
                #"{"kind":"desktopRestoreImport","importId":"\#(id)","imported":true,"bytes":\#(backup.utf8.count)}"#
            ),
            "restorePreview": holds, "restoreApply": applied, "restoreImportCancel": .result("{}"),
        ].merging(more) { $1 }
    }

    // MARK: Getting there

    private struct Open {
        let library: DesktopGalleryLibrary
        let service: Service
        let page: DesktopGalleryPage
    }

    /// Settings › Backups › Restore from a backup, in an open library.
    private func restore(
        _ name: String, _ more: [String: Service.Answer] = [:], prepare: @MainActor (Open) async throws -> Void
    ) async throws {
        try await DesktopGalleryPanel.opening("Omnesis-backup.tar", Self.backup) {
            var open: (DesktopGalleryLibrary, Service)?
            try await DesktopGallery.photograph("gallery-lifecycle-restore-" + name) {
                let service = try await Service(Self.answers(more))
                let library = try await DesktopGalleryLibrary([
                    "GET /admin/artifacts": .json(#"{"items":[]}"#), "GET /admin/backup/status": .json(#"{"running":false}"#),
                    "GET /admin/export/status": .json(#"{"running":false}"#),
                    "GET /admin/recordings/restore-review": .json(#"""
                    {"reviewRequired":true,"hasPendingChunks":false,"keepAudioDays":30,"transcriberAssignment":null,"speakers":"off",
                     "version":"\#(String(repeating: "a", count: 64))"}
                    """#),
                ], bridge: service.bridge)
                open = (library, service)
                return library.settings(.backups, service: service)
            } prepare: { page in
                let (library, service) = try XCTUnwrap(open)
                // As in an app that has been open for a while, whether an update is under way is known.
                await library.store.performUpdateCommand("updateStatus")
                try await page.waits(for: "the update check") { !library.store.busy }
                try await page.press(titled: "Restore from a backup")
                try await prepare(Open(library: library, service: service, page: page))
            }
        }
    }

    private func choose(_ open: Open) async throws {
        try await open.page.press("restore-choose")
    }

    /// Up to the question before the library is replaced.
    private func ask(_ open: Open) async throws {
        try await choose(open)
        try await open.page.press("restore-replace")
        try await open.page.press("restore-apply")
        try await open.page.shows("Replace the library on this Mac?")
    }

    private func apply(_ open: Open, then status: Service.Answer) async throws {
        try await ask(open)
        open.service.answers["restoreStatus"] = status
        try await open.page.press(titled: "Replace Library")
    }

    /// Starts the library that is in place now.
    private func start(_ open: Open, then status: Service.Answer) async throws {
        let connection = open.library.fixture.api.connection
        let ready = #"""
        {"phase":"ready","mode":"home","encrypted":true,"installationId":"desktop-0000000000000001",
         "connection":{"url":"\#(connection.url.absoluteString)","token":"\#(connection.token)"}}
        """#
        open.service.answers["connect"] = .state(ready, result: ready)
        open.service.answers["restoreStatus"] = status
        try await open.page.press("restore-start-and-verify")
        try await open.page.waits(for: "the library to open") { open.library.store.state.canOpenLibrary }
        open.library.store.api = open.library.fixture.api
        await open.library.store.refreshPrerequisiteMetadata()
    }

    // MARK: Before the library is replaced

    func testAMacWithoutALibrary() async throws {
        try await DesktopGallery.photograph("gallery-lifecycle-restore-new-home") {
            try await DesktopGalleryBackground.scene(Service(Self.answers()), #"{"phase":"welcome"}"#)
        } prepare: { page in
            try await page.press("welcome-restore")
            try await page.shows("Your restored library will live on this Mac.")
        }
        try await DesktopGallery.photograph("gallery-lifecycle-restore-joined") {
            try await DesktopGalleryBackground.scene(
                Service(Self.answers()), #"{"phase":"waiting","mode":"joined","homeName":"Studio"}"#, setUp: true
            ) { $0.presentRestore = true }
        } prepare: { try await $0.shows("Your library is kept on Studio") }
    }

    func testChoosingABackup() async throws {
        try await restore("choose") { try await $0.page.shows("Choose a saved backup") }
        try await restore("reading") { open in
            open.service.answers["restoreImport"] = nil
            try await self.choose(open)
            try await open.page.shows("Working on the backup…")
        }
        try await restore("unlock", ["restorePreview": Self.locked]) { open in
            try await self.choose(open)
            try await open.page.shows(id: "restore-backup-code")
        }
        try await restore("holds") { open in
            try await self.choose(open)
            try await open.page.shows("In this backup")
            try await open.page.shows("8,120")
        }
        try await restore("unlock-with-file", ["restorePreview": Self.lockedWithoutFile]) { open in
            try await self.choose(open)
            try await open.page.type("MAPLE-RIVER-0042", into: "restore-backup-code")
            XCTAssertFalse(try open.page.enabled("restore-unlock"), "This backup also needs its recovery file")
        }
        try await restore("another") { open in
            try await self.choose(open)
            try await open.page.shows("In this backup")
            try await open.page.press("restore-another")
            try await open.page.shows("Choose a saved backup")
            try await open.page.shows(id: "restore-choose")
        }
        try await restore("question") { try await self.ask($0) }
    }

    func testABackupThatWasNotApplied() async throws {
        try await restore("not-applied", ["restoreApply": .fails("The backup could not be put in place.")]) { open in
            try await self.apply(open, then: Self.status("idle"))
            try await open.page.shows("The backup could not be put in place.")
            try await open.page.shows("Choose a saved backup")
        }
        try await restore("stopped-halfway", [
            "restoreApply": .state(Self.closed, result: "{}"),
        ]) { open in
            try await self.apply(open, then: Self.status("recovery-required", back: true))
            try await open.page.shows("An earlier restore isn’t finished")
        }
        try await restore("unknown", ["restoreApply": .state(Self.closed, result: "{}")]) { open in
            try await self.apply(open, then: .fails("The restore could not be checked."))
            try await open.page.shows("Omnesis doesn’t know yet whether the backup was applied")
        }
    }

    // MARK: In place, and not started yet

    func testABackupInPlace() async throws {
        try await restore("in-place") { open in
            try await self.apply(open, then: Self.status("pending", Self.choices))
            try await open.page.shows("Your backup is in place")
            try await open.page.shows("Your choices before the restore")
            XCTAssertEqual(open.library.store.restoredSourceName("mail:maya"), "Mail", "A closed library has not lost its sources")
        }
        try await restore("in-place-no-choices") { open in
            try await self.apply(open, then: Self.status("pending", Self.noChoices))
            try await open.page.shows("No model choices were saved")
        }
        for asks in [false, true] {
            try await restore(asks ? "back-question" : "way-back") { open in
                try await self.apply(open, then: Self.status("pending", back: true))
                try await open.page.shows("Your backup is in place")
                guard asks else { return }
                try await open.page.press("restore-go-back")
                try await open.page.shows("Go back to your previous library?")
            }
        }
    }

    func testARestoredLibraryThatNeedsAnAccount() async throws {
        for (name, policy, text) in [
            ("account", "invite", "Connect your account to finish the restore"), (
                "account-closed",
                "closed",
                "New accounts are closed for now."
            ),
        ] {
            let needed = #"""
            {"phase":"accountRequired","mode":"home","encrypted":true,
             "signup":{"policy":"\#(policy)","acmeTermsUrl":"https://ca.example.com/terms"}}
            """#
            try await restore(name, ["connect": .state(needed, result: needed)]) { open in
                try await self.apply(open, then: Self.status("pending"))
                try await open.page.press("restore-start-and-verify")
                try await open.page.shows(text)
            }
        }
    }

    /// The code to sign in with is on this page: the page that shows it otherwise is behind the restore.
    func testSigningInToFinishARestore() async throws {
        try await restore("sign-in") { open in
            try await self.apply(open, then: Self.status("pending"))
            try await open.page.press("restore-start-and-verify")
            try await open.page.waits(for: "the library to be started") { try open.service.received("connect") }
            try open.service.asks(#"""
            {"id":"connect-1","kind":"accountConnect","intent":"existing","stage":"signIn","url":"https://relay.example.com/sign-in",
             "code":"ABCD-EFGH","connectUrl":"https://relay.example.com/c"}
            """#)
            try await open.page.shows("ABCD-EFGH", in: "account-step-code")
            try await open.page.shows(id: "account-step-local")
            XCTAssertFalse(try open.page.enabled("account-step-cancel"), "The restore has its own Cancel")
        }
    }

    // MARK: Started

    func testARestoredLibrary() async throws {
        try await restore("done") { open in
            try await self.apply(open, then: Self.status("pending", Self.choices))
            try await self.start(open, then: Self.status("complete", Self.choices))
            try await open.page.shows("Your backup is restored")
            try await open.page.shows("Restored recordings are paused")
            XCTAssertTrue(open.library.store.sourcesLoaded)
            XCTAssertEqual(open.library.store.restoredSourceName("gone:maya"), "A source that is no longer connected")
        }
        try await restore("did-not-start", ["connect": .fails("The restored library did not start. Try again.")]) { open in
            try await self.apply(open, then: Self.status("pending", back: true))
            try await open.page.press("restore-start-and-verify")
            try await open.page.shows("The restored library did not start. Try again.")
        }
    }

    func testThePreviousLibrary() async throws {
        let back = Service.Answer.result(
            #"{"kind":"desktopRestoreResult","status":"rolled-back","runtimeStopped":true,"recoveryCopyRetained":true}"#
        )
        for runs in [false, true] {
            try await restore(runs ? "previous-running" : "previous", ["restoreRecover": back]) { open in
                try await self.apply(open, then: Self.status("pending", back: true))
                try await open.page.press("restore-go-back")
                open.service.answers["restoreStatus"] = Self.status("rolled-back")
                try await open.page.press(titled: "Go Back")
                try await open.page.shows("Your previous library is back in place")
                guard runs else { return }
                try await self.start(open, then: Self.status("rolled-back"))
                try await open.page.shows("Your previous library is running")
            }
        }
    }

    // MARK: A restore left over from before

    func testAnEarlierRestore() async throws {
        for starts in [false, true] {
            try await restore(starts ? "not-checked" : "earlier", ["restoreStatus": Self.status("pending", back: true)]) { open in
                try await open.page.shows("An earlier restore isn’t finished")
                guard starts else { return }
                let refusal = Service.Answer.fails("Your library didn’t finish its startup checks. The recovery copy is still there.")
                open.service.answers["connect"] = refusal
                try await open.page.press("restore-start")
                try await open.page.shows("didn’t finish its startup checks")
            }
        }
    }
}
