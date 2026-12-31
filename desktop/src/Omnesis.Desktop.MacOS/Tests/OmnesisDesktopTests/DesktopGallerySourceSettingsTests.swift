// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// Pictures of the whole window with the settings of a source, as the person changes and saves them.
@MainActor
final class DesktopGallerySourceSettingsTests: XCTestCase {
    private static let settings = "/admin/sources/notes:local/settings"
    private static let saved = Gallery.reply([
        "settings": Gallery.omnesisSettings(
            [Gallery.syncEvery, Gallery.keepItems], ["syncInterval": ("6h", "source"), "maxAge": ("1y", "all-sources")]
        ), "resyncSuggested": [String](), "resyncStarted": false,
    ])

    func testChangingASetting() async throws {
        try await photograph("settings") { page in
            try await self.change(page, to: "6h", saves: false)
            try await page.shows("Changed, not saved yet")
        }
        try await photograph("settings-invalid") { page in
            try await self.change(page, to: "12", saves: false)
            try await page.shows(id: "source-setting-problem-syncInterval")
        }
    }

    func testSaving() async throws {
        try await photograph("settings-saved", saving: Self.saved) { page in
            try await self.change(page, to: "6h")
            try await page.shows("Saved.")
        }
        try await photograph("settings-saving", saving: .held) { page in
            try await self.change(page, to: "6h")
            try await page.waits(for: "the save") { try !page.enabled("source-settings-omnesis-save") }
        }
        try await photograph("settings-changed", saving: .status(409, #"{"error":"Changed","code":"SETTINGS_CHANGED"}"#)) { page in
            try await self.change(page, to: "6h")
            try await page.shows("These settings changed since you opened them.")
        }
    }

    func testAFolderIsNotFound() async throws {
        try await photograph("settings-folder", [
            "POST /admin/sources/validate-param": .json(#"{"valid":false,"error":"That folder doesn’t exist."}"#),
        ]) { page in
            try await page.type("/nowhere", into: "source-param-folder")
            try await page.press("source-settings-save-local")
            try await page.shows("That folder doesn’t exist.")
            try await page.waits(for: "the form to be ready again") { try page.enabled("source-settings-save-local") }
            try await page.reveal("source-param-folder")
        }
    }

    func testAdvancedAndFixedSettings() async throws {
        let largest: Gallery.Object = [
            "name": "attachmentMaxSizeBytes", "kind": "number", "label": "Largest attachment to read (bytes)", "owner": "omnesis",
            "advanced": true, "unit": "bytes", "integer": true, "min": 1, "change": "resync", "default": 26_214_400,
        ]
        let account: Gallery.Object = [
            "name": "account", "kind": "string", "label": "Account", "owner": "omnesis", "readOnly": "fixed", "change": "fixed",
        ]
        let view = Gallery.omnesisSettings([Gallery.syncEvery, account, largest], [
            "syncInterval": ("12h", "default"), "account": ("Personal", "source"), "attachmentMaxSizeBytes": (26_214_400, "default"),
        ])
        try await photograph("settings-advanced", ["GET " + Self.settings: Gallery.reply(view)]) { page in
            try await page.press("source-settings-advanced")
            try await page.shows("Personal")
            try await page.reveal("source-setting-input-attachmentMaxSizeBytes")
        }
    }

    func testWhoseEachSettingIs() async throws {
        let subfolders: Gallery.Object = [
            "name": "subfolders", "kind": "boolean", "label": "Look in folders inside it", "owner": "source", "change": "resync",
            "default": true,
        ]
        let cache: Gallery.Object = [
            "name": "cache", "kind": "path", "label": "Where to keep copies", "owner": "source", "scope": "member", "change": "next-sync",
        ]
        let view = Gallery.omnesisSettings([subfolders, Gallery.syncEvery, cache], ["syncInterval": ("12h", "default")]).merging([
            "members": [
                ["deviceId": "local", "name": "Maya’s MacBook Pro", "online": true, "values": Gallery.Object()],
                ["deviceId": "studio", "name": "Studio", "online": false, "values": ["cache": ["value": "/there", "origin": "device"]]],
            ] as [Gallery.Object],
        ]) { $1 }
        try await photograph("settings-each-computer", ["GET " + Self.settings: Gallery.reply(view)]) { page in
            try await page.shows("More settings")
            try await page.shows("On this Mac")
            try await page.shows(id: "source-choose-cache-local")
            try await page.reveal("source-setting-input-cache-studio")
        }
    }

    func testASourceThatDoesNotOpen() async throws {
        try await Gallery.photograph("page-unavailable") {
            try await Gallery.library(
                sources: [Gallery.source("notes:local")], reports: [Gallery.report("notes:local")],
                ["GET /admin/sources/notes:local": .status(503, #"{"error":"unavailable"}"#)]
            )
        } prepare: { page, library in
            try await Gallery.open("notes:local", in: library, page)
            try await page.shows("Omnesis couldn’t open these settings")
        }
    }

    func testAnOlderOmnesis() async throws {
        let some = Gallery.usualSettings.merging(["providerSettings": "legacy"]) { $1 }
        try await photograph("settings-older-computer", ["GET " + Self.settings: Gallery.reply(some)]) { page in
            try await page.shows("The computer that collects it runs an older Omnesis")
            try await page.reveal("source-setting-input-maxAge")
        }
        try await photograph("settings-older-library", ["GET " + Self.settings: .status(404, #"{"error":"Not found"}"#)]) { page in
            try await page.reveal("source-settings-outdated")
        }
    }

    func testSettingsThatCannotBeRead() async throws {
        try await photograph("settings-unreadable", ["GET " + Self.settings: .status(500, #"{"error":"unavailable"}"#)]) { page in
            try await page.reveal("source-settings-omnesis-retry")
        }
    }

    private func change(_ page: DesktopGalleryPage, to text: String, saves: Bool = true) async throws {
        try await page.type(text, into: "source-setting-input-syncInterval")
        if saves { try await page.press("source-settings-omnesis-save") }
        try await page.reveal("source-setting-input-syncInterval")
    }

    private func photograph(
        _ state: String, saving: PortalFixture.Reply, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await photograph(state, ["PATCH " + Self.settings: saving], prepare: prepare)
    }

    private func photograph(
        _ state: String, _ extra: Gallery.Answers = [:], prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [Gallery.deepNotes()], sources: [Gallery.deepSource()], reports: [Gallery.report("notes:local")],
                ["GET " + Self.settings: Gallery.reply(Gallery.usualSettings)].merging(extra) { $1 }
            )
        } prepare: { page, library in
            try await Gallery.open("notes:local", in: library, page)
            try await page.shows("/Users/maya/Notes", in: "source-param-folder")
            try await prepare(page)
        }
    }
}
