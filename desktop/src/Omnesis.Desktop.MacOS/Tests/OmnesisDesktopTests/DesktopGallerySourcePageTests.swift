// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// Pictures of the whole window with a source's own page, in each state the source can be in.
@MainActor
final class DesktopGallerySourcePageTests: XCTestCase {
    private static let both = [Gallery.device("local"), Gallery.device("studio")]
    /// The library no longer accepts what Studio sends.
    private static let studioAway = [Gallery.device("local"), Gallery.device("studio", online: false, ["needsPairing": true])]
    private static let settings: Gallery.Answers = ["GET /admin/sources/notes:local/settings": Gallery.reply(Gallery.usualSettings)]

    func testASourcesPage() async throws {
        let depth: Gallery.Object = [
            "params": [["name": "depth", "label": "Depth", "type": "string"]], "settings": [["name": "depth", "kind": "number"]],
            "unitName": "notes",
        ]
        try await Gallery.photograph("page") {
            try await Gallery.library(
                kinds: [Gallery.kind("notes", "Notes", depth)],
                sources: [Gallery.source("notes:local", ["config": ["params": ["depth": "2"]]])],
                reports: [Gallery.report("notes:local", "syncing", ago: 3600, [
                    "unitName": "notes", "progress": ["processed": 42, "total": 100, "message": "Reading notes"],
                ])],
                items: ["notes:local": 412],
                Self.settings.merging(["GET /sources/notes:local/recent": Gallery.recent("notes:local", [
                    ("Q4 budget review", 2340), ("Marathon entry form", 7200), ("Garden plan", 14400),
                ])]) { $1 }
            )
        } prepare: { page, library in
            try await Gallery.open("notes:local", in: library, page)
            try await page.shows("Garden plan")
            try await page.shows("412")
            try await page.shows(id: "source-setting-input-syncInterval")
        }
    }

    func testTheFieldsOfASourcesPage() async throws {
        try await photograph(
            "page-fields", Gallery.deepSource(), [Gallery.report("notes:local", ago: 3600)],
            kind: Gallery.deepNotes(), Self.settings, items: 412
        ) { page in
            try await page.shows(id: "source-setting-input-syncInterval")
            try await page.shows("/Users/maya/Notes", in: "source-param-folder")
            try await page.reveal("source-param-depth")
        }
    }

    func testAPausedSourceWithItsLastResults() async throws {
        try await photograph(
            "page-paused-results", Gallery.deepSource(["enabled": false]), [Gallery.report("notes:local", ago: 7200)],
            kind: Gallery.deepNotes(), Self.settings, items: 412
        ) { page in
            try await page.shows("Notes is paused")
            try await page.shows(id: "source-setting-input-syncInterval")
            try await page.shows("4", in: "source-param-depth")
        }
    }

    func testAPausedSource() async throws {
        try await photograph("page-paused", Gallery.source("notes:local", ["enabled": false]), []) { page in
            try await page.shows("Notes is paused")
        }
    }

    // MARK: Several computers

    func testWhatEachComputerIsCollecting() async throws {
        let report = Gallery.reports("notes:local", "syncing", [
            Gallery.report("notes:local", "syncing", ["progress": ["processed": 3, "total": 10, "message": "Checking files"]]),
            Gallery.report("notes:local", "syncing", on: "studio", ["progress": ["processed": 25, "message": "Reading folders"]]),
        ])
        try await photograph("page-computers", Gallery.source("notes:local", on: ["local", "studio"]), [report]) { page in
            try await page.shows("Checking files")
            try await page.shows("Reading folders")
        }
    }

    func testStoppingOneOfSeveralComputers() async throws {
        let report = Gallery.reports("notes:local", "error", [
            Gallery.report("notes:local"),
            Gallery.report("notes:local", "error", on: "studio", ago: 86400, ["errorMessage": "Disk error"]),
        ])
        let source = Gallery.source("notes:local", on: ["studio", "local"], ["multiDeviceMode": "partitioned"])
        try await photograph("page-stop-computer", source, [report]) { page in
            try await page.press(titled: "Stop Collecting on Studio…")
            try await page.shows("Stop collecting on Studio?")
        }
    }

    func testOneOfSeveralComputersMustSignInAgain() async throws {
        let report = Gallery.reports("notes:local", "needs-auth", [
            Gallery.report("notes:local", "needs-auth", ago: 86400), Gallery.report("notes:local", on: "studio"),
        ])
        let kind = Gallery.kind("notes", "Notes", on: ["local", "studio"], ["hasAuthFlow": true, "provider": Gallery.example])
        try await photograph(
            "page-sign-in-one-computer", Gallery.source("notes:local", on: ["local", "studio"]), [report], kind: kind
        ) { page in
            try await page.shows("Omnesis can’t collect Notes on this Mac until you do.")
        }
    }

    func testWhatEachDeviceReports() async throws {
        let skipped: Gallery.Object = [
            "kind": "skipped", "severity": "warning", "title": "One notebook was skipped", "detail": "It is locked.",
            "steps": ["Unlock it."],
        ]
        let report = Gallery.reports("notes:local", "needs-auth", [
            Gallery.report("notes:local", "needs-auth", ago: 86400), Gallery.report("notes:local", on: "studio", ["notices": [skipped]]),
            Gallery.report("notes:local", "error", on: "pocket", ago: 86400, [
                "errorMessage": "java.net.UnknownHostException: Unable to resolve host", "erroredAt": SourceRenderFixtures.stamp(300),
            ]),
        ])
        try await photograph("page-devices", Gallery.source("notes:local", on: ["local", "studio", "pocket"]), [report]) { page in
            try await page.shows("One notebook was skipped · ")
            try await page.shows("Pocket")
        }
    }

    func testReadingAgainOnOneComputer() async throws {
        let report = Gallery.reports("notes:local", "synced", [
            Gallery.report("notes:local"), Gallery.report("notes:local", on: "studio"),
        ])
        for (mode, says) in [
            ("replicated", "Omnesis reads Notes on this Mac again and updates what it already has. Nothing is deleted."),
            ("partitioned", "Starting over deletes what Omnesis collected from Notes on this Mac, then imports it again."),
        ] {
            let source = Gallery.source("notes:local", on: ["local", "studio"], ["multiDeviceMode": mode])
            try await photograph("page-read-again-here-" + mode, source, [report]) { page in
                try await page.press("source-settings-read-again-here")
                try await page.shows(says)
            }
        }
    }

    func testMoreOfWhatIsNew() async throws {
        let titles = ["Q4 budget review", "Marathon entry form", "Garden plan", "Packing list", "Trail notes", "Harbour walk"]
        try await photograph("page-recent-more", Gallery.source("notes:local"), [Gallery.report("notes:local")], [
            "GET /sources/notes:local/recent": Gallery.recent("notes:local", titles.enumerated().map { ($1, Double(3600 * ($0 + 1))) }),
        ]) { page in
            try await page.shows("Trail notes")
            try await page.hides("Harbour walk")
            try await page.press("source-recent-more")
            try await page.shows("Harbour walk")
        }
    }

    func testFilesOfWhatIsNew() async throws {
        try await photograph(
            "page-recent-files", Gallery.source("notes:local"), [Gallery.report("notes:local")], Gallery.recentChats("notes:local")
        ) { page in
            try await page.reveal("source-recent-more-files-supper")
            try await page.shows("Saturday plan.pdf")
        }
    }

    func testImportingOlderHistory() async throws {
        try await photograph(
            "page-history-import", Gallery.source("notes:local"), [Gallery.report("notes:local")],
            kind: DesktopGallerySourceHistoryTests.notes
        ) { page in
            try await page.reveal("source-settings-history")
        }
    }

    // MARK: Problems

    func testTheSignInRunsOutSoon() async throws {
        try await photograph(
            "page-sign-in-soon", Gallery.source("notes:local"), [Gallery.report("notes:local", "auth-expiring")],
            kind: Gallery.kind("notes", "Notes", ["hasAuthFlow": true, "provider": Gallery.example])
        ) { page in
            try await page.shows("Sign in to Notes again soon")
        }
    }

    func testTheComputerIsOutOfReach() async throws {
        try await photograph(
            "page-offline", Gallery.source("notes:local", on: ["studio"]), [Gallery.report(
                "notes:local",
                "unavailable",
                on: "studio",
                ago: 86400
            )],
            devices: [Gallery.device("local"), Gallery.device("studio", online: false)]
        ) { page in
            try await page.shows("Omnesis can’t reach Studio")
            try await page.shows("Collection resumes by itself")
        }
    }

    func testASourceWithARemedy() async throws {
        let report = Gallery.report("notes:local", "error", ago: 86400, [
            "errorMessage": "notes.db: database is locked",
            "remediation": ["summary": "Another app holds the notes.", "steps": ["Close that app."]],
        ])
        try await photograph("page-remedy", Gallery.source("notes:local"), [report]) { page in
            try await page.shows("Close that app.")
        }
    }

    func testASourceNobodyHasHeardFrom() async throws {
        try await photograph("page-no-news", Gallery.source("notes:local"), []) { page in
            try await page.shows("Collected on")
        }
    }

    func testASourceThatNeedsPermission() async throws {
        try await photograph(
            "page-permission", Gallery.source("notes:local"), [Gallery.report("notes:local", "permission-degraded", ago: 86400)]
        ) { page in
            try await page.shows("Omnesis needs permission to read Notes")
        }
    }

    func testAComputerMustReconnect() async throws {
        let away = Self.studioAway
        let report = Gallery.report("notes:local", "unavailable", on: "studio", ago: 86400)
        try await photograph("page-reconnect", Gallery.source("notes:local", on: ["studio"]), [report], devices: away) { page in
            try await page.shows("Reconnect Studio")
            try await page.shows("Omnesis can’t collect Notes there until you do.")
            try await page.hides("Omnesis couldn’t open these settings")
        }
        let paused = Gallery.source("notes:local", on: ["studio"], ["enabled": false])
        try await photograph("page-paused-reconnect", paused, [], devices: away) { page in
            try await page.shows("What it collected stays searchable. Reconnect Studio to resume it.")
            try await page.shows(id: "source-settings-fix")
            try await page.hides("Omnesis couldn’t open these settings")
        }
        let unnamed = Gallery.kind("notes", "Notes")
        try await photograph("page-paused-away", paused, [], kind: unnamed, devices: [Gallery.device("local")]) { page in
            try await page.shows("What it collected stays searchable. Reconnect the computer that collects it to resume it.")
            try await page.shows("No computer that collects it is connected. Its own settings can change once one connects.")
        }
    }

    func testOnlyTheHistoryIsLeft() async throws {
        let source = Gallery.source("notes:local", on: [], ["archived": true])
        try await Gallery.photograph("page-history") {
            try await Gallery.library(sources: [source])
        } prepare: { page, _ in
            try await page.choose("Settings…", from: "source-actions-notes:local")
            try await page.shows("No computer collects Notes any more.")
            try await page.shows("Manage")
        }
    }

    /// Notes' own page, which this Mac and Studio could both collect.
    private func photograph(
        _ state: String, _ source: Gallery.Object, _ reports: [Gallery.Object], kind: Gallery.Object? = nil,
        _ extra: Gallery.Answers = [:], items: Int? = nil, devices: [Gallery.Object] = both,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        let members = source["members"] as? [String] ?? []
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [kind ?? Gallery.kind("notes", "Notes", on: ["local", "studio"].filter(members.contains))],
                sources: [source], reports: reports, items: items.map { ["notes:local": $0] } ?? [:],
                devices: devices + (members.contains("pocket") ? [Gallery.device("pocket", "Pocket", kind: "ios")] : []), extra
            )
        } prepare: { page, library in
            try await Gallery.open("notes:local", in: library, page)
            try await prepare(page)
        }
    }
}
