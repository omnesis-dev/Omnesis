// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// Pictures of the whole window while a source is chosen, and connected or moved without a sign-in.
@MainActor
final class DesktopGallerySourceAddTests: XCTestCase {
    private static let accounts = [
        Gallery.source("mail:maya", account: "maya@example.com"), Gallery.source("mail:team", account: "team@example.org"),
    ]
    private static let reminders = Gallery.kind("reminders", "Reminders", on: ["studio"])
    private static let both = [Gallery.device("local"), Gallery.device("studio")]
    /// Notes whose folder names the vault they are in.
    private static let vault = Gallery.folderNotes(["hasResolveAccountId": true])

    // MARK: Choosing

    func testChoosingWhatToAdd() async throws {
        try await photographCatalog("add", sources: Self.accounts) { page in
            try await page.shows("2 accounts added")
            try await page.shows("Apps and devices")
        }
        try await photographCatalog("add-search") { page in
            try await page.type("example", into: "add-source-search")
            try await page.shows(id: "add-source-mail")
            try await page.hides("On your computer")
        }
        try await photographCatalog("add-search-none") { page in
            try await page.type("zebra", into: "add-source-search")
            try await page.shows("No source matches “zebra”")
        }
    }

    func testWhatOnlyAnotherDeviceCanCollect() async throws {
        try await photographCatalog("add-elsewhere") { page in
            try await page.reveal("add-source-devices")
            try await page.shows("Looking for something else?")
        }
    }

    func testSeveralAccountsOfOneKind() async throws {
        try await photographCatalog("add-accounts", sources: Self.accounts) { page in
            try await page.press("add-source-mail")
            try await page.shows(id: "added-sources-another")
            try await page.shows("team@example.org")
        }
    }

    private func photographCatalog(
        _ state: String, sources: [Gallery.Object] = [], prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [
                    Gallery.kind("notes", "Notes"), Gallery.mail(), DesktopGallerySourceGuideTests.steps(),
                    Gallery.kind("bookmarks", "Bookmarks", ["experimental": true]),
                ],
                sources: sources, reports: sources.compactMap { $0["id"] as? String }.map { Gallery.report($0) }
            )
        } prepare: { page, _ in
            try await page.press(sources.isEmpty ? "add-source-empty" : "add-source")
            try await page.shows(id: "add-source-search")
            try await prepare(page)
        }
    }

    // MARK: Filling in

    func testConnectingWhatAsksNothing() async throws {
        try await Gallery.photograph("connect") {
            try await Gallery.library(kinds: [Gallery.kind("mail", "Mail")])
        } prepare: { page, library in
            try await Gallery.connect("mail", in: library, page)
            try await page.waits(for: "the button") { try page.enabled("source-setup-continue") }
            try await page.hides("Connecting…")
            try await page.hides("can’t collect")
        }
    }

    func testChoosingAFolder() async throws {
        try await Gallery.photograph("connect-folder") {
            try await Gallery.library(kinds: [Gallery.folderNotes()])
        } prepare: { page, library in
            try await Gallery.connect("notes", in: library, page)
            try await page.shows(id: "source-choose-folder")
            try await page.hides("Connecting…")
        }
    }

    func testChoosingSeveralFolders() async throws {
        let files = Gallery.kind("files", "Files", [
            "params": [["name": "folders", "label": "Folders to index", "type": "string", "required": true]],
            "settings": [["name": "folders", "kind": "list", "separator": "newline", "of": ["kind": "path", "mustExist": "directory"]]],
        ])
        try await Gallery.photograph("connect-folders") {
            try await Gallery.library(kinds: [files])
        } prepare: { page, library in
            try await Gallery.connect("files", in: library, page) { $0.params["folders"] = "/Users/maya/Garden\n/Users/maya/Kitchen" }
            try await page.shows("/Users/maya/Kitchen", in: "source-list-folders")
            try await page.hides("Connecting…")
        }
    }

    func testChoosingSettingsBeforeTheFirstItem() async throws {
        let notes = Gallery.folderNotes([
            "settings": DesktopSourceAddTimeSettingsTests.settings, "frameworkSettings": [Gallery.syncEvery, Gallery.keepItems],
        ])
        for (state, wrong) in [("connect-settings", false), ("connect-settings-wrong", true)] {
            try await Gallery.photograph(state) {
                try await Gallery.library(kinds: [notes], devices: [
                    Gallery.device("local", online: true, ["capabilities": ["sourceSettings": true]]),
                ])
            } prepare: { page, library in
                try await Gallery.connect("notes", in: library, page) { $0.params["folder"] = "/Users/maya/Notes" }
                if wrong {
                    try await page.press("source-setup-settings")
                    try await page.type("12", into: "source-param-syncInterval")
                    try await page.press("source-setup-continue")
                    try await page.shows("Use a duration with a unit")
                    try await page.reveal("source-param-syncInterval")
                } else {
                    try await page.press("source-setup-settings")
                    try await page.shows("How deep to look")
                    try await page.reveal("source-param-maxAge")
                }
            }
        }
    }

    func testTypingAFolderOfAnotherComputer() async throws {
        try await Gallery.photograph("connect-other-computer") {
            try await Gallery.library(kinds: [Gallery.folderNotes(on: ["local", "studio"])], devices: Self.both)
        } prepare: { page, library in
            let flow = try await Gallery.connect("notes", in: library, page)
            try await page.waits(for: "this computer") { !flow.busy }
            flow.selectHost("studio")
            flow.params["folder"] = "/there"
            try await page.shows("/there", in: "source-param-folder")
            try await page.waits(for: "the other computer") { !flow.busy && flow.descriptorDeviceId == "studio" }
        }
    }

    func testAFolderThatCannotBeUsed() async throws {
        try await Gallery.photograph("connect-folder-refused") {
            try await Gallery.library(
                kinds: [Gallery.folderNotes()],
                ["POST /admin/sources/validate-param": .json(#"{"valid":false,"error":"That folder doesn’t exist."}"#)]
            )
        } prepare: { page, library in
            try await Gallery.connect("notes", in: library, page) { $0.params["folder"] = "/nowhere" }
            try await page.press("source-setup-continue")
            try await page.shows("That folder doesn’t exist.")
        }
    }

    func testOnlyAnotherComputerCanCollect() async throws {
        try await Gallery.photograph("connect-elsewhere") {
            try await Gallery.library(kinds: [Self.reminders], devices: Self.both)
        } prepare: { page, library in
            try await Gallery.connect("reminders", in: library, page)
            try await page.shows("This Mac can’t collect Reminders. Studio can, and what it collects is searchable here too.")
            try await page.hides("Connecting…")
        }
    }

    func testNoComputerCanCollect() async throws {
        try await Gallery.photograph("connect-no-computer") {
            try await Gallery.library(kinds: [Gallery.kind("reminders", "Reminders", on: [])])
        } prepare: { page, library in
            try await Gallery.connect("reminders", in: library, page)
            try await page.shows("No computer that is on can collect Reminders")
        }
    }

    // MARK: Connecting

    func testConnecting() async throws {
        try await photographVault("connecting", ["POST /admin/sources/add": .held]) { page, _ in
            try await page.shows("Connecting…")
        }
    }

    func testConnected() async throws {
        try await photographVault("connected") { page, library in
            try await page.shows("Notes added")
            library.answer("GET /admin/sources", Gallery.listed([Gallery.source("notes:vault", account: "vault")]))
            await library.store.refresh(reportFailure: false)
            try await page.shows("Connected as vault")
        }
    }

    func testTheLibraryRefuses() async throws {
        try await photographVault("connect-refused", ["POST /admin/sources/add": .status(500, #"{"error":"unavailable"}"#)]) { page, _ in
            try await page.shows("Couldn’t connect Notes")
        }
    }

    private func photographVault(
        _ state: String, _ extra: Gallery.Answers = [:],
        prepare: @MainActor (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        let account: Gallery.Answers = ["POST /admin/sources/resolve-account": .json(#"{"accountId":"vault"}"#)]
        try await Gallery.photograph(state) {
            try await Gallery.library(kinds: [Self.vault], account.merging(extra) { $1 })
        } prepare: { page, library in
            try await Gallery.connect("notes", in: library, page) { $0.params["folder"] = "/Users/maya/Notes" }
            try await page.press("source-setup-continue")
            try await prepare(page, library)
        }
    }

    // MARK: Moving

    func testMovingASource() async throws {
        try await photographMove("move", enabled: true) { page, _ in
            try await page.shows("Move Notes to This Mac?")
        }
        try await photographMove("moved", enabled: true) { page, library in
            try await self.move(page, library, enabled: true)
            try await page.shows("Collecting now")
        }
    }

    func testMovingAPausedSource() async throws {
        try await photographMove("move-paused", enabled: false) { page, _ in
            try await page.shows("It stays paused")
        }
        try await photographMove("moved-paused", enabled: false) { page, library in
            try await self.move(page, library, enabled: false)
            try await page.shows("Still paused")
            try await page.shows("Notes moved")
        }
    }

    private static func notes(on computer: String, enabled: Bool) -> Gallery.Object {
        Gallery.source("notes:local", on: [computer], ["enabled": enabled, "multiDeviceMode": "exclusive"])
    }

    private func move(_ page: DesktopGalleryPage, _ library: DesktopGalleryLibrary, enabled: Bool) async throws {
        try await page.shows(id: "source-move-confirm")
        library.answer("PATCH /admin/sources/notes:local", .json("{}"))
        library.answer("GET /admin/sources", Gallery.listed([Self.notes(on: "local", enabled: enabled)]))
        try await page.press("source-move-confirm")
    }

    /// Notes, which Studio collects, set up again on this Mac.
    private func photographMove(
        _ state: String, enabled: Bool, prepare: @MainActor (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [Gallery.kind("notes", "Notes", on: ["local", "studio"], ["multiDeviceMode": "exclusive"])],
                sources: [Self.notes(on: "studio", enabled: enabled)], reports: [Gallery.report("notes:local", on: "studio")],
                devices: Self.both
            )
        } prepare: { page, library in
            try await Gallery.connect("notes", in: library, page)
            try await page.press("source-setup-continue")
            try await prepare(page, library)
        }
    }
}
