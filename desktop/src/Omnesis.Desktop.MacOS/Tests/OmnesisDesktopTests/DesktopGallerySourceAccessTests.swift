// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// Pictures of the whole window while Omnesis finds out whether it may read a source, and asks for it.
@MainActor
final class DesktopGallerySourceAccessTests: XCTestCase {
    /// A folder of another app, which the person allows under Files and Folders.
    private static let anotherApp: Gallery.Object = [
        "id": "shared-folder", "kind": "protected-files", "summary": "Read the shared folder of the notes app",
        "scope": "The notes app’s shared folder", "blocking": true,
        "actions": [["kind": "open-system-settings", "category": "files-and-folders"], ["kind": "retry-access"]],
    ]
    private static let chosenFolder: Gallery.Object = [
        "id": "folder", "kind": "selected-folder", "summary": "Read the chosen folder", "scope": "The chosen folder", "blocking": true,
        "actions": [["kind": "choose-folder"]],
    ]

    func testChecking() async throws {
        try await photograph("access-checking", .held, says: "Checking access to Notes…")
    }

    func testAccessIsNeeded() async throws {
        try await photograph(
            "access-denied", Gallery.access("denied", to: "notes"), says: "Omnesis needs Full Disk Access to read Notes"
        )
    }

    func testAnotherAppsFolder() async throws {
        try await photograph(
            "access-other-app", Gallery.access("denied", to: "notes", needs: [Self.anotherApp]), needs: Self.anotherApp,
            says: "Waiting for access…"
        )
    }

    func testAChosenFolderCannotBeOpened() async throws {
        try await photograph(
            "access-folder", Gallery.access("denied", to: "notes", needs: [Self.chosenFolder]), needs: Self.chosenFolder,
            says: "Omnesis can’t open the folder chosen for Notes"
        )
    }

    func testAccessCannotBeChecked() async throws {
        try await photograph(
            "access-unavailable", Gallery.access("unavailable", to: "notes", needs: [Self.chosenFolder]), needs: Self.chosenFolder,
            says: "Omnesis will keep checking access on this Mac."
        )
        try await photograph(
            "access-unavailable-settings", Gallery.access("unavailable", to: "notes"), says: "Can’t check access to Notes"
        )
        try await photograph(
            "access-unsupported", Gallery.access("unsupported", to: "notes"), says: "Omnesis can’t check this access in advance"
        )
    }

    func testAnotherComputer() async throws {
        try await photograph(
            "access-denied-remote", Gallery.access("denied", to: "notes", on: "studio"), on: "studio",
            says: "Allow Omnesis to read Notes on Studio"
        )
        try await photograph(
            "access-unavailable-remote", Gallery.access("unavailable", to: "notes", on: "studio"), on: "studio",
            says: "Make sure Studio is on and awake."
        )
    }

    private func photograph(
        _ state: String, _ access: PortalFixture.Reply, on computer: String = "local", needs: Gallery.Object = Gallery.fullDiskAccess,
        says text: String
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [Gallery.kind("notes", "Notes", on: [computer], ["permissionRequirements": [needs]])],
                devices: [Gallery.device("local"), Gallery.device("studio")], ["POST /admin/sources/permissions": access]
            )
        } prepare: { page, library in
            try await Gallery.connect("notes", in: library, page)
            try await page.press("source-setup-continue")
            try await page.shows(text)
        }
    }

    // MARK: Sources there already

    func testRepairingAccess() async throws {
        try await photographCoach("access-repair", Gallery.access("denied", to: "notes", source: "notes:local")) { page in
            try await page.shows("Omnesis needs Full Disk Access to read Notes")
        }
        try await photographCoach("access-granted", Gallery.access("readable", to: "notes", source: "notes:local")) { page in
            try await page.shows("Omnesis can read Notes")
            try await page.shows(id: "collection-access-resumed")
        }
    }

    /// Every source of this Mac that needs access, on one page.
    func testAccessOfSeveralSources() async throws {
        try await photographAll("access-all-checking", notes: .held, messages: .held, says: "Checking access")
        try await photographAll(
            "access-all-denied", notes: Gallery.access("denied", to: "notes", source: "notes:local"),
            messages: Gallery.access("denied", to: "messages", source: "messages:local"),
            says: "Omnesis needs Full Disk Access to read Messages and Notes"
        )
        try await photographAll(
            "access-all-partial", notes: Gallery.access("readable", to: "notes", source: "notes:local"),
            messages: Gallery.access("denied", to: "messages", source: "messages:local"),
            says: "Omnesis can read Notes"
        )
    }

    private func photographAll(_ state: String, notes: PortalFixture.Reply, messages: PortalFixture.Reply, says text: String) async throws {
        let needs: Gallery.Object = ["permissionRequirements": [Gallery.fullDiskAccess]]
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [Gallery.kind("messages", "Messages", needs), Gallery.kind("notes", "Notes", needs)],
                sources: [Gallery.source("messages:local"), Gallery.source("notes:local")],
                ["POST /admin/sources/permissions notes": notes, "POST /admin/sources/permissions messages": messages]
            )
        } prepare: { page, library in
            library.store.presentAccess = true
            try await page.shows("What Omnesis may read on this Mac, source by source.")
            try await page.shows(text)
        }
    }

    /// Notes, which reported that it may not be read, once the person goes to give access.
    private func photographCoach(
        _ state: String, _ access: PortalFixture.Reply, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [Gallery.kind("notes", "Notes", ["permissionRequirements": [Gallery.fullDiskAccess]])],
                sources: [Gallery.source("notes:local")], reports: [Gallery.report("notes:local", "permission-degraded", ago: 86400)],
                ["POST /admin/sources/permissions": access]
            )
        } prepare: { page, _ in
            try await page.press("source-fix-notes:local")
            try await prepare(page)
        }
    }
}
