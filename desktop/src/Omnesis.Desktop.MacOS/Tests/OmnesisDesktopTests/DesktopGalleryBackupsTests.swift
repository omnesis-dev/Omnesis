// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window with Settings › Backups in front, and the pages it opens.
@MainActor
final class DesktopGalleryBackupsTests: XCTestCase {
    private static let id = String(repeating: "a", count: 64)
    private static let idle = #"{"running":false}"#

    private nonisolated static func file(
        kind: String = "backup", hoursAgo: Double = 3, protection: String = "encrypted-payloads", id: String = id
    )
        -> String {
        let created = Date().addingTimeInterval(-hoursAgo * 3600).ISO8601Format()
        return #"""
        {"id":"\#(id)","kind":"\#(kind)","createdAt":"\#(created)","bytes":5000,"encrypted":\#(protection != "none"),
         "protection":"\#(protection)"\#(kind == "export" ? #","format":"json""# : "")}
        """#
    }

    private nonisolated static func answers(
        _ files: String = file(), backup: String = idle, export: String = idle
    )
        -> DesktopGalleryLibrary.Answers {
        [
            "GET /admin/artifacts": .json(#"{"items":[\#(files)]}"#), "GET /admin/backup/status": .json(backup),
            "GET /admin/export/status": .json(export),
        ]
    }

    private func photograph(
        _ name: String, _ answers: DesktopGalleryLibrary.Answers = answers(), says text: String? = nil,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void = { _ in }
    ) async throws {
        try await DesktopGallery.photograph("gallery-settings-backups" + (name.isEmpty ? "" : "-" + name)) {
            try await DesktopGalleryLibrary(answers).settings(.backups)
        } prepare: { page in
            if let text { try await page.shows(text) }
            try await prepare(page)
        }
    }

    // MARK: The last backup

    func testTheLastBackup() async throws {
        try await photograph("", says: "Backed up 3 hours ago")
        try await photograph("none", Self.answers(""), says: "No backup yet")
        try await photograph("running", Self.answers("", backup: #"{"running":true}"#), says: "Backing up your library…")
        try await photograph(
            "unfinished", Self.answers(backup: #"{"running":false,"lastResult":{"ok":false}}"#), says: "The last backup didn’t finish"
        )
        try await photograph("ahead", Self.answers(Self.file(hoursAgo: -24)), says: "Backup dated")
        try await photograph("readable", Self.answers(Self.file(protection: "none")), says: "Not fully encrypted")
        try await photograph(
            "damaged", Self.answers(Self.file(id: "damaged")), says: "Omnesis couldn’t check the latest backup"
        )
    }

    func testABackupThatDidNotStart() async throws {
        try await photograph("not-started", Self.answers().merging(["POST /admin/backup": .status(507)]) { $1 }) { page in
            try await page.press("backup-create")
            try await page.shows("The backup didn’t start. Try again.")
        }
    }

    func testBackupsOnAnotherComputer() async throws {
        try await DesktopGallery.photograph("gallery-settings-backups-joined") {
            let library = try await DesktopGalleryLibrary(Self.answers(), mode: "joined")
            library.kept(on: "Studio")
            return library.settings(.backups)
        } prepare: { try await $0.shows("These are kept on Studio.") }
    }

    // MARK: Saving a copy

    private func saving(
        _ name: String, _ answers: DesktopGalleryLibrary.Answers = answers(), prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGalleryPanel.saving(as: "Omnesis-backup.tar") {
            try await photograph(name, answers, prepare: prepare)
        }
    }

    func testSavingACopy() async throws {
        let download = "GET /admin/artifacts/\(Self.id)/download"
        try await saving("saving", Self.answers().merging([download: .held]) { $1 }) { page in
            try await page.choose("Save a Copy…", from: "backup-actions-" + Self.id)
            try await page.shows("Saving a copy…")
        }
        // An archive that holds nothing: the two empty blocks that end every tar.
        try await saving("saved", Self.answers().merging([download: .archive(Data(count: 1024))]) { $1 }) { page in
            try await page.choose("Save a Copy…", from: "backup-actions-" + Self.id)
            try await page.shows("Copy saved on this Mac.")
        }
    }

    func testReadableCopies() async throws {
        try await photograph("readable-question", Self.answers(Self.file(protection: "none"))) { page in
            try await page.choose("Save a Copy…", from: "backup-actions-" + Self.id)
            try await page.shows("Parts of this file aren’t encrypted")
        }
        let export = Self.answers(Self.file(kind: "export"))
        try await photograph("export-file", export) { try await $0.shows(id: "backup-actions-" + Self.id) }
        try await photograph("export-readable-question", export) { page in
            try await page.choose("Save a Readable Copy…", from: "backup-actions-" + Self.id)
            try await page.shows("Anyone with the saved file can read your information")
        }
    }

    // MARK: Other pages

    func testExporting() async throws {
        try await photograph("export") { page in
            try await page.press(titled: "Export your information")
            try await page.shows("Everything, as JSON")
        }
        try await DesktopGallery.photograph("gallery-settings-backups-export-ready") {
            let done = #"{"running":false,"lastResult":{"ok":true,"exportId":"export-1"}}"#
            return try await DesktopGalleryLibrary(
                Self.answers(export: done).merging(["POST /admin/export": .json(#"{"exportId":"export-1"}"#)]) { $1 }
            ).settings(.backups)
        } prepare: { page in
            try await page.press(titled: "Export your information")
            try await page.press("export-create")
            try await page.shows("Your export is ready")
            // The button says for a moment that the export started, which here is also when it is done.
            try await page.hides("Started")
        }
    }

    func testMovingALibrary() async throws {
        try await photograph("move") { page in
            try await page.press(titled: "Move a library to another Mac")
            try await page.shows("On the new Mac")
        }
    }

    // MARK: Recovery copies

    private static let first = "5b0d8c1e-6f0a-4f43-9a51-0f7c1c1f2a10"
    private static let second = "6c1e9d2f-7a1b-4a54-8b62-1a8d2d2a3b21"
    private static let operation = "7d2fae30-8b2c-4b65-9c73-2b9e3e3b4c32"

    private static func summary(_ id: String) -> String {
        let latest = id == second
        return #""id":"\#(id)","purpose":"update","oldVersion":"\#(latest ? "1.2.0" : "1.1.0")","# +
            #""registeredAt":"\#(latest ? "2026-05-01" : "2026-04-02")T10:00:00.000Z","bytes":1000000,"order":\#(latest ? 2 : 1)"#
    }

    private static func copies(_ ids: [String] = [second, first], pending: String = "null") -> String {
        let items = ids.map { id in
            "{" + summary(id) + (id == second ? #","pinned":false,"disposition":"latest","canReview":false}"#
                : #","pinned":false,"disposition":"redundant-snapshot","canReview":true}"#)
        }
        return #"{"kind":"desktopRecoveryCopies","limit":8,"items":[\#(items.joined(separator: ","))],"partialCopies":[],"# +
            #""pending":\#(pending),"unregisteredCopies":0}"#
    }

    private static func removal(_ phase: String) -> String {
        #"{"id":"\#(operation)","phase":"\#(phase)","canCancel":\#(phase == "planned"),"snapshotId":"\#(first)","staging":false,"# +
            #""mode":"redundant-snapshot","keeperId":"\#(second)"}"#
    }

    private static let preview = #"""
    {"kind":"desktopRecoveryCleanup","phase":"preview","id":"\#(first)","confirmationId":"\#(DesktopGallerySettingsTests.confirmation)",
     "bytes":1000000,"mode":"redundant-snapshot","message":"Your backups and exports are kept.",
     "selected":{\#(summary(first))},"keeper":{\#(summary(second))}}
    """#

    private func copies(
        _ name: String, _ answers: [String: DesktopGalleryService.Answer],
        prepare: @MainActor (DesktopGalleryPage, DesktopGalleryService) async throws -> Void
    ) async throws {
        var service: DesktopGalleryService?
        try await DesktopGallery.photograph("gallery-settings-recovery-copies" + name) {
            let open = try await DesktopGalleryService(["recoveryCopies": .result(Self.copies())].merging(answers) { $1 })
            service = open
            return try await DesktopGalleryLibrary.scene(open, Self.answers(), tab: .backups)
        } prepare: { page in
            try await page.press(titled: "Recovery copies")
            try await prepare(page, XCTUnwrap(service))
        }
    }

    func testRecoveryCopies() async throws {
        try await copies("", [:]) { page, _ in try await page.shows("Omnesis 1.1.0") }
        try await copies("-checking", [:]) { page, _ in
            try await page.press("review-recovery-" + Self.first)
            try await page.shows("Verifying the selected recovery copy…")
        }
        try await copies("-unavailable", ["recoveryCopies": .fails("The copies on this Mac could not be read. Try again.")]) { page, _ in
            try await page.shows(id: "recovery-copy-error")
            try await page.shows(id: "recovery-copies-retry")
        }
    }

    /// The copies are on this Mac, so they are there while its library is closed.
    func testRecoveryCopiesWithoutALibrary() async throws {
        var service: DesktopGalleryService?
        try await DesktopGallery.photograph("gallery-settings-recovery-copies-closed") {
            let open = try await DesktopGalleryService(["recoveryCopies": .result(Self.copies())])
            service = open
            let library = try await DesktopGalleryLibrary(Self.answers(), bridge: open.bridge)
            library.store.api = nil
            return library.settings(.backups, service: open)
        } prepare: { page in
            try await page.press(titled: "Recovery copies")
            try await page.shows("Omnesis 1.1.0")
            XCTAssertTrue(try XCTUnwrap(service).received("recoveryCopies"))
        }
    }

    func testReadingTheCopiesAgain() async {
        var answer: String?
        let flow = DesktopRecoveryCopiesFlow { _, _ in
            guard let answer else { throw URLError(.cannotOpenFile) }
            return try JSONDecoder().decode(BridgeValue.self, from: Data(answer.utf8))
        }
        await flow.refresh()
        XCTAssertFalse(flow.catalogCurrent)
        XCTAssertNotNil(flow.error)
        answer = Self.copies()
        await flow.refresh()
        XCTAssertTrue(flow.catalogCurrent)
        XCTAssertNil(flow.error)
        XCTAssertNotNil(flow.catalog)
    }

    func testRemovingARecoveryCopy() async throws {
        for removes in [false, true] {
            try await copies(removes ? "-removed" : "-question", ["recoveryCopyPreview": .result(Self.preview)]) { page, service in
                try await page.press("review-recovery-" + Self.first)
                try await page.shows("Remove this recovery copy?")
                try await page.press("confirm-recovery-copy-understood")
                guard removes else { return }
                service.answers["recoveryCopies"] = .result(Self.copies([Self.second]))
                service.answers["recoveryCopyRemove"] = .result(
                    #"{"kind":"desktopRecoveryCleanup","phase":"removed","id":"\#(Self.first)","operationId":"\#(Self.operation)","bytes":1000000}"#
                )
                try await page.press("confirm-remove-recovery-copy")
                try await page.shows("Automatic recovery copy removed.")
            }
        }
    }

    func testARemovalThatDidNotFinish() async throws {
        try await copies("-waiting", ["recoveryCopies": .result(Self.copies(pending: Self.removal("planned")))]) { page, _ in
            try await page.shows(id: "cancel-pending-recovery-cleanup")
        }
        try await copies("-failed", [
            "recoveryCopies": .result(Self.copies(pending: Self.removal("deleting"))),
            "recoveryCopyRetry": .fails("The copy is still in use."),
        ]) { page, service in
            try await page.press("retry-recovery-cleanup")
            try await page.press(titled: "Finish Removal")
            try await page.waits(for: "the removal to be tried again") { try service.received("recoveryCopyRetry") }
            try await page.shows(id: "recovery-copy-error")
            try await page.shows("A removal needs to finish")
        }
    }
}
