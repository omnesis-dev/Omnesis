// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// Pictures of the whole window with the list of sources.
@MainActor
final class DesktopGallerySourceListTests: XCTestCase {
    private static let mailAndNotes = [Gallery.mail(), Gallery.kind("notes", "Notes")]
    private static let both = [Gallery.source("mail:maya", account: "maya@example.com"), Gallery.source("notes:local")]
    private static let phone = Gallery.kind("steps", "Steps", on: [], ["pushBased": true])

    // MARK: Before anything is connected

    func testNothingIsConnected() async throws {
        try await Gallery.photograph("empty") {
            try await Gallery.library(kinds: [Gallery.mail(["catalogRank": 1])])
        } prepare: { page, _ in
            try await page.shows(id: "sources-start-mail")
            try await page.shows("Connect your phone")
        }
    }

    func testWhatOneScannedCodeConnectsComesFirst() async throws {
        let scanned: Gallery.Object = ["hasAuthFlow": true, "authType": "qr"]
        try await Gallery.photograph("empty-scanned-code") {
            try await Gallery.library(kinds: [
                Gallery.kind("bank", "Bank", ["hasAuthFlow": true]), Gallery.kind("chats", "Chats", scanned),
                Gallery.kind("albums", "Albums", scanned),
            ])
        } prepare: { page, _ in
            try await page.shows(id: "sources-start-chats")
            try await page.shows(id: "sources-start-bank")
        }
    }

    func testSourcesAreStillLookedFor() async throws {
        try await Gallery.photograph("empty-finding") { try await Gallery.library(kinds: []) } prepare: { page, _ in
            try await page.shows("Finding available sources")
        }
    }

    // MARK: The list

    func testYourSources() async throws {
        let sources = [
            Gallery.source("mail:maya", account: "maya@example.com"),
            Gallery.source("mail:team", account: "team@example.com", on: ["studio"], ["enabled": false]),
            Gallery.source("notes:local"),
        ]
        let reports = [
            Gallery.report("mail:maya", "syncing", ago: 3600, [
                "progress": ["processed": 100, "total": 400, "message": "Reading messages"],
            ]),
            Gallery.report("notes:local"),
        ]
        try await Gallery.photograph("list") {
            try await Gallery.library(
                kinds: Self.mailAndNotes, sources: sources, reports: reports, items: ["mail:maya": 1, "notes:local": 1200], documents: 1305,
                latest: ["mail:maya": 1800, "notes:local": 7200], devices: [Gallery.device("local"), Gallery.device("studio")]
            )
        } prepare: { page, _ in
            try await page.shows("1,305 documents")
            try await page.shows("Reading messages")
        }
    }

    func testAListLongerThanTheWindow() async throws {
        let kinds = [
            ("mail", "Mail"), ("messages", "Messages"), ("notes", "Notes"), ("calendar", "Calendar"), ("files", "Files"),
            ("health", "Health"), ("bookmarks", "Bookmarks"), ("tasks", "Tasks"),
        ]
        let sources = kinds.flatMap { kind, _ in
            ["maya@example.com", "team@example.org"].map { Gallery.source("\(kind):\($0)", account: $0) }
        }
        let ids = sources.compactMap { $0["id"] as? String }
        try await Gallery.photograph("list-long") {
            try await Gallery.library(
                kinds: kinds.map { Gallery.kind($0, $1) }, sources: sources,
                reports: ids.enumerated().map { Gallery.report($1, ago: Double(300 * ($0 + 1))) },
                items: Dictionary(uniqueKeysWithValues: ids.enumerated().map { ($1, 180 + 1207 * $0) }),
                latest: Dictionary(uniqueKeysWithValues: ids.enumerated().map { ($1, Double(1800 * ($0 + 1))) })
            )
        } prepare: { page, _ in
            try await page.shows("16 sources")
            try await page.shows("All up to date")
            try await page.shows(id: "source-row-tasks:team@example.org")
        }
    }

    func testEverySourceIsUpToDate() async throws {
        try await photographList("list-up-to-date", [Gallery.report("mail:maya"), Gallery.report("notes:local")], says: "All up to date")
    }

    func testTheComputerThatCollectsIsOffline() async throws {
        try await photographList("list-computer-offline", [
            Gallery.report("mail:maya", "unavailable", ago: 86400), Gallery.report("notes:local", "unavailable", ago: 86400),
        ], says: "Computer offline")
    }

    func testMoreCanBeConnected() async throws {
        try await Gallery.photograph("list-more-connections") {
            try await Gallery.library(
                kinds: [Gallery.kind("notes", "Notes"), DesktopGallerySourceGuideTests.pages()],
                sources: [Gallery.source("notes:local")], reports: [Gallery.report("notes:local")],
                safari: DesktopSafariCaptureProgress(extensionState: .off),
                ["GET /admin/access": .json(
                    #"{"principals":[],"sources":[],"policyFamilies":[],"oauth":{"resource":"https://library.example.com/mcp"}}"#
                )]
            )
        } prepare: { page, library in
            if let context = library.store.apiContext { await library.store.approvals.refresh(context: context, topics: [.access]) }
            try await page.shows("Browser extension")
            try await page.shows("Connect an assistant")
        }
    }

    // MARK: What needs the person

    func testAProblemStaysWhileTheSourceTriesAgain() async throws {
        let failed = Gallery.report("mail:maya", "error", ago: 86400, ["errorMessage": "It broke."])
        try await Gallery.photograph("list-problem") {
            try await Gallery.library(
                kinds: Self.mailAndNotes, sources: Self.both, reports: [failed, Gallery.report("notes:local")]
            )
        } prepare: { page, _ in
            try await page.shows("1 source needs you")
            try await page.shows(id: "source-problem-mail:maya")
            try await page.shows(id: "source-problem-try")
        }
    }

    func testAnAccountMustBeSignedInToAgain() async throws {
        try await photographList(
            "list-sign-in", [Gallery.report("mail:maya", "needs-auth", ago: 86400), Gallery.report("notes:local")],
            says: "Sign in to Mail again"
        )
    }

    func testSeveralSourcesMustBeSignedInToAgain() async throws {
        let kinds = [Gallery.mail(), Gallery.kind("calendar", "Calendar", ["hasAuthFlow": true, "provider": Gallery.example])]
        let sources = ["mail", "calendar"].map { Gallery.source("\($0):maya", account: "maya@example.com") }
        try await Gallery.photograph("list-sign-in-several") {
            try await Gallery.library(
                kinds: kinds, sources: sources,
                reports: [Gallery.report("mail:maya", "needs-auth", ago: 86400), Gallery.report("calendar:maya", "needs-auth", ago: 86400)]
            )
        } prepare: { page, _ in
            try await page.shows("2 sources need you")
            try await page.shows("Sign in to Calendar again")
        }
    }

    func testASignInRunsOutSoon() async throws {
        try await photographList(
            "list-sign-in-soon", [Gallery.report("mail:maya", "auth-expiring"), Gallery.report("notes:local")],
            says: "Omnesis still collects maya@example.com, and stops when the sign-in runs out."
        )
    }

    func testOneAccountOfSeveralSourcesIsSignedInToOnce() async throws {
        let kinds = [Gallery.mail(), Gallery.kind("calendar", "Calendar", ["hasAuthFlow": true, "provider": Gallery.example])]
        let sources = ["mail", "calendar"].map { Gallery.source("\($0):maya", account: "maya@example.com") }
        try await Gallery.photograph("list-sign-in-shared") {
            try await Gallery.library(kinds: kinds, sources: sources, reports: sources.compactMap { $0["id"] as? String }.map {
                Gallery.report($0, "needs-auth", ago: 86400, ["providerId": "example:maya@example.com"])
            })
        } prepare: { page, _ in
            try await page.shows("2 sources need you")
            try await page.shows("Omnesis can’t collect Calendar and Mail until you do.")
        }
    }

    func testASourceNeedsPermission() async throws {
        try await photographList(
            "list-permission", [Gallery.report("mail:maya"), Gallery.report("notes:local", "permission-degraded", ago: 86400)],
            says: "Omnesis needs permission to read Notes"
        )
    }

    func testAPhoneCannotCollect() async throws {
        try await photographPhone("list-phone-problem", failingFor: 7200, says: "1 source needs you")
    }

    func testAPhoneTriesAgainSoon() async throws {
        try await photographPhone("list-retrying", failingFor: 300, says: "Retrying soon")
    }

    func testAComputerMustReconnect() async throws {
        try await photographDisconnected("list-reconnect") { page in
            try await page.shows("3 sources")
            try await page.shows("Reconnect Studio")
            try await page.shows("Omnesis can’t collect Mail and Notes there until you do.")
        }
        try await photographDisconnected("list-reconnect-code") { page in
            try await page.press("source-fix-mail:local")
            try await page.shows("If you use Omnesis without the app, enter the code below when prompted.")
            try await page.shows("KITE-4827")
        }
    }

    /// Studio, which collects Mail and Notes, is no longer connected to the library.
    private func photographDisconnected(
        _ state: String, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        let kinds = ["mail", "notes", "photos"].map { Gallery.kind($0, $0.capitalized, on: ["local", "studio"]) }
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: kinds,
                sources: [
                    Gallery.source("mail:local", on: ["studio"]), Gallery.source("notes:local", on: ["studio"]),
                    Gallery.source("photos:local"),
                ],
                reports: [
                    Gallery.report("mail:local", "unavailable", on: "studio", ago: 86400),
                    Gallery.report("notes:local", "unavailable", on: "studio", ago: 86400), Gallery.report("photos:local"),
                ],
                devices: [Gallery.device("local"), Gallery.device("studio", online: false, ["needsPairing": true])],
                [
                    "POST /admin/devices/pair": Gallery.reply([
                        "pairingCode": "KITE-4827", "expiresAt": Int64((Date().timeIntervalSince1970 + 570) * 1000),
                    ] as Gallery.Object),
                    "DELETE /admin/devices/pair": .json(#"{"revoked":true}"#),
                    "GET /admin/access": .json(#"{"principals":[],"sources":[],"policyFamilies":[]}"#),
                ]
            )
        } prepare: { page, _ in
            try await prepare(page)
        }
    }

    // MARK: The library

    func testTheLibraryIsOutOfReach() async throws {
        try await Gallery.photograph("list-unreachable") {
            try await Gallery.library(
                sources: [Gallery.source("notes:local")], ["GET /admin/sync/status": .status(503, #"{"error":"unavailable"}"#)]
            )
        } prepare: { page, _ in
            try await page.shows("Can’t reach your library right now")
            try await page.shows("Last known status")
        }
    }

    func testTheLibraryIsOutOfReachBeforeItsSourcesAreKnown() async throws {
        let away = PortalFixture.Reply.status(503, #"{"error":"unavailable"}"#)
        try await Gallery.photograph("unreachable") {
            try await Gallery.library([
                "GET /admin/sources": away, "GET /admin/devices": away, "GET /admin/source-descriptors": away,
                "GET /admin/sources/descriptors?deviceId=local": away, "GET /admin/sync/status": away, "GET /status": away,
            ])
        } prepare: { page, _ in
            try await page.shows("Can’t reach your library right now")
        }
    }

    func testThisMacOnlyUsesTheLibrary() async throws {
        let libraries: [(String, [Gallery.Object])] = [
            ("uses-library", [Gallery.source("notes:local", on: ["studio"])]), ("uses-empty-library", []),
        ]
        for (state, sources) in libraries {
            try await Gallery.photograph(state) {
                try await Gallery.library(
                    kinds: [Gallery.kind("notes", "Notes", on: ["studio"])], sources: sources,
                    reports: sources.isEmpty ? [] : [Gallery.report("notes:local", "needs-auth", on: "studio", ago: 86400)],
                    devices: [Gallery.device("studio")], mode: "joined", collecting: false
                )
            } prepare: { page, _ in
                try await page.shows("This Mac only uses your library")
                if !sources.isEmpty { try await page.shows("Studio") }
            }
        }
    }

    func testNoComputerCollectsWhatIsLeft() async throws {
        try await Gallery.photograph("uses-history") {
            try await Gallery.library(
                kinds: [Gallery.kind("notes", "Notes", on: [])], sources: [Gallery.source("notes:local", on: [], ["archived": true])],
                devices: [], mode: "joined", collecting: false
            )
        } prepare: { page, _ in
            try await page.shows("No computer collects these sources any more. What they collected stays searchable.")
        }
    }

    func testRecentItems() async throws {
        try await Gallery.photograph("recent") {
            try await Gallery.library(
                kinds: [Gallery.kind("notes", "Notes", on: ["studio"])], sources: [Gallery.source("notes:local", on: ["studio"])],
                reports: [Gallery.report("notes:local", on: "studio")], devices: [Gallery.device("studio")], mode: "joined",
                collecting: false,
                ["GET /sources/notes:local/recent": Gallery.recent("notes:local", [("Trail notes", 86400), ("Q4 budget review", 172_800)])]
            )
        } prepare: { page, _ in
            try await page.choose("Recent Items", from: "source-actions-notes:local")
            try await page.shows("Trail notes")
        }
        try await photographNotes("recent-files", Gallery.recentChats("notes:local")) { page in
            try await page.choose("Recent Items", from: "source-actions-notes:local")
            try await page.shows("Saturday plan.pdf")
            try await page.shows("25 more attached files")
            try await page.hides("walk.jpg")
        }
        try await photographNotes("recent-unavailable", [
            "GET /sources/notes:local/recent": .status(503, #"{"error":"unavailable"}"#),
        ]) { page in
            try await page.choose("Recent Items", from: "source-actions-notes:local")
            try await page.shows(id: "source-recent-unavailable")
        }
    }

    // MARK: Commands

    func testACommandIsRefused() async throws {
        try await photographNotes("command-refused", ["POST /admin/sources/notes:local/sync": .status(
            500,
            #"{"error":"unavailable"}"#
        )]) { page in
            try await page.choose("Collect Now", from: "source-actions-notes:local")
            try await page.shows("Couldn’t collect Notes now")
        }
        try await photographNotes("command-closed", ["POST /admin/sources/notes:local/sync": .status(
            500,
            #"{"error":"unavailable"}"#
        )]) { page in
            try await page.choose("Collect Now", from: "source-actions-notes:local")
            try await page.press("source-failure-close")
            try await page.hides("Couldn’t collect Notes now")
        }
    }

    func testReadingEverythingAgain() async throws {
        try await photographNotes("read-again") { page in
            try await page.choose("Read Everything Again…", from: "source-actions-notes:local")
            try await page.shows("Read Notes again?")
        }
    }

    /// Another computer that must be told something before it can collect asks for it first.
    func testAnotherComputerThatAsksBeforeItCollects() async throws {
        let joinable: Gallery.Object = ["multiDeviceMode": "partitioned", "joinCandidates": ["studio"]]
        try await Gallery.photograph("join-another") {
            try await Gallery.library(
                kinds: [Gallery.folderNotes(on: ["local", "studio"])], sources: [Gallery.source("notes:local", joinable)],
                reports: [Gallery.report("notes:local")], devices: [Gallery.device("local"), Gallery.device("studio")]
            )
        } prepare: { page, library in
            try await page.choose("Studio…", from: "source-actions-notes:local")
            try await page.shows("Folder")
            XCTAssertFalse(library.wasAsked("POST /admin/sources/notes:local/members"))
        }
    }

    func testRemoving() async throws {
        try await photographNotes("remove") { page in
            try await page.choose("Remove…", from: "source-actions-notes:local")
            try await page.shows("Remove Notes?")
        }
    }

    // MARK: Helpers

    private func photographList(_ state: String, _ reports: [Gallery.Object], says text: String) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(kinds: Self.mailAndNotes, sources: Self.both, reports: reports)
        } prepare: { page, _ in try await page.shows(text) }
    }

    /// Steps, which a phone sends and could not for `failingFor` seconds.
    private func photographPhone(_ state: String, failingFor: TimeInterval, says text: String) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [Self.phone], sources: [Gallery.source("steps:local", on: ["pocket"], ["pushBased": true])],
                reports: [Gallery.report("steps:local", "error", on: "pocket", ago: 86400, [
                    "errorMessage": "java.net.UnknownHostException: Unable to resolve host",
                    "erroredAt": SourceRenderFixtures.stamp(failingFor),
                ])],
                devices: [Gallery.device("local"), Gallery.device("pocket", "Pocket", kind: "ios", online: false)]
            )
        } prepare: { page, _ in try await page.shows(text) }
    }

    private func photographNotes(
        _ state: String, _ extra: Gallery.Answers = [:], prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(sources: [Gallery.source("notes:local")], reports: [Gallery.report("notes:local")], extra)
        } prepare: { page, _ in try await prepare(page) }
    }
}
