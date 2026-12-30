// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// Pictures of the whole window while older history is imported into a source, and while a source is removed.
@MainActor
final class DesktopGallerySourceHistoryTests: XCTestCase {
    private static let path = "/admin/sources/notes:local/import-history"
    private static let notes = Gallery.kind("notes", "Notes", ["historyImport": [
        "label": "Import a backup", "description": "Older notes from a backup file.",
        "fields": [
            ["key": "file", "label": "Backup", "type": "file", "required": true],
            ["key": "password", "label": "Password", "type": "secret"],
        ],
    ] as Gallery.Object])

    // MARK: Older history

    func testChoosingABackup() async throws {
        try await photographImport("import") { page in
            try await page.shows("/Users/maya/Backups/notes.zip", in: "source-param-file")
        }
    }

    func testTheImportFinishes() async throws {
        let done = "data: {\"type\":\"complete\",\"ok\":true,\"imported\":38,\"skipped\":2}\n\n"
        try await photographImport("import-finished", .events(done)) { page in
            try await page.press("history-import-start")
            try await page.shows("38 imported · 2 skipped")
        }
    }

    func testTheImportStops() async throws {
        let stopped = "data: {\"type\":\"complete\",\"ok\":false,\"error\":\"unreadable\"}\n\n"
        try await photographImport("import-stopped", .events(stopped)) { page in
            try await page.press("history-import-start")
            try await page.shows("The import stopped")
        }
    }

    private func photographImport(
        _ state: String, _ events: PortalFixture.Reply = .held, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [Self.notes],
                sources: [Gallery.source("notes:local")],
                reports: [Gallery.report("notes:local")],
                [
                    "POST " + Self.path: .json(#"{"flowId":"h1"}"#), "GET " + Self.path + "/events": events,
                ]
            )
        } prepare: { page, _ in
            try await page.choose("Import a backup…", from: "source-actions-notes:local")
            try await page.type("/Users/maya/Backups/notes.zip", into: "source-param-file")
            try await page.type("invented-password", into: "source-param-password")
            try await prepare(page)
        }
    }

    // MARK: Removing

    func testRemovingASource() async throws {
        let notes: Gallery.Object = ["id": "notes:local", "type": "notes", "accountId": "local", "state": "removing"]
        try await photographRemoval("removing", then: Gallery.listed([], removing: [notes])) { page in
            try await page.shows("Removing Notes…")
            try await page.shows("You can leave this page; removal continues.")
        }
        try await photographRemoval("removed", then: Gallery.listed([])) { page in
            try await page.shows("Notes is removed")
        }
    }

    private func photographRemoval(
        _ state: String, then listed: PortalFixture.Reply, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(sources: [Gallery.source("notes:local")], reports: [Gallery.report("notes:local")], [
                "DELETE /admin/sources/notes:local": .json(#"{"ok":true,"state":"removing"}"#),
            ])
        } prepare: { page, library in
            try await Gallery.open("notes:local", in: library, page)
            try await page.press("source-settings-remove")
            library.answer("GET /admin/sources", listed)
            try await page.press(titled: "Remove")
            try await prepare(page)
        }
    }
}
