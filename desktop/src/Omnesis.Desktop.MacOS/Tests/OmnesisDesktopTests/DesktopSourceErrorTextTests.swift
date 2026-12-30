// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// A source that stopped says why in words its owner can use, whatever the device's system wrote.
@MainActor
final class DesktopSourceErrorTextTests: XCTestCase {
    private func health(_ error: String, notices: Bool = true, erroredAt: String? = nil) throws -> DesktopSourceHealth {
        var report: [String: Any] = ["sourceId": "notes:local", "deviceId": "local", "state": "error", "errorMessage": error]
        report["erroredAt"] = erroredAt
        if notices {
            report["notices"] = [[
                "kind": "error", "severity": "error", "title": "The last sync failed", "detail": error,
                "steps": ["It is retried on the next sync."],
            ]]
        }
        return try JSONDecoder().decode(DesktopSourceHealth.self, from: JSONSerialization.data(withJSONObject: report))
    }

    private func source() throws -> DesktopSource {
        try JSONDecoder().decode(DesktopSource.self, from: Data(
            #"{"id":"notes:local","type":"notes","accountId":"local","enabled":true,"deviceId":"local"}"#.utf8
        ))
    }

    private static let gone = "ENOENT: no such file or directory, lstat '/Users/maya/Notes'"

    func testFileErrorsAndRefusalsAreTheHeadlineInPlainWords() throws {
        let cases = [
            "Cannot read the folder at /Users/maya/Notes: \(Self.gone)":
                "Cannot read the folder at /Users/maya/Notes: it isn’t there any more. It may have been moved, or its disk disconnected.",
            "EACCES: permission denied, scandir '/Users/maya/Notes'":
                "Omnesis can’t read /Users/maya/Notes: its permissions don’t allow it.",
            "EIO: i/o error, read": "Omnesis can’t read a file or folder: its disk doesn’t answer.",
            #"Gateway error 507: {"error":"Storage limit reached. Open Settings → Storage.","code":"INSUFFICIENT_STORAGE"}"#:
                "There isn’t enough free space for new items. Collection continues by itself once there is room.",
            #"Gateway error 409: {"error":"Another computer is collecting this source."}"#:
                "Another computer is collecting this source.",
            #"Gateway error 500: {"error":"TypeError: x is undefi"#: "Your library couldn’t take in the new items.",
            "This folder has no notes in it.": "This folder has no notes in it.",
        ]
        for (error, words) in cases {
            for notices in [true, false] {
                let problem = try XCTUnwrap(DesktopSourceProblem.of(health(error, notices: notices), source: source()))
                XCTAssertEqual(problem.title, words)
                XCTAssertNil(problem.detail)
                XCTAssertEqual(problem.steps, [], "A step is something to do")
            }
        }
    }

    func testAnUnknownErrorStaysOutOfTheHeadline() throws {
        for error in ["store locked", "EWEIRD: something, lstat '/Users/maya/Notes'"] {
            let problem = try XCTUnwrap(DesktopSourceProblem.of(health(error), source: source()))
            XCTAssertEqual(problem.title, "The last sync failed")
            XCTAssertEqual(problem.detail, error)
        }
    }

    func testAComputerThatIsOnlyOfflineWaitsForItsConnection() throws {
        for error in [
            "fetch failed", "TypeError: fetch failed", "getaddrinfo EAI_AGAIN mail.example.com",
            "Mail: getaddrinfo ENOTFOUND mail.example.com", "connect ENETUNREACH 203.0.113.7:443 - Local (0.0.0.0:0)",
        ] {
            let recent = try health(error, erroredAt: Date(timeIntervalSinceNow: -60).ISO8601Format())
            XCTAssertTrue(recent.waitingForConnection, error)
            let old = try health(error, erroredAt: Date(timeIntervalSinceNow: -7200).ISO8601Format())
            XCTAssertFalse(old.waitingForConnection, error)
            XCTAssertEqual(
                try DesktopSourceProblem.of(old, source: source())?.title,
                "The device couldn’t connect. Check its network. Omnesis tries again by itself."
            )
        }
        XCTAssertFalse(DesktopSourceErrorText.isOffline("fetch failed for a reason of its own"))
    }

    func testTheSourcePageShowsTheReasonWithoutOpeningAnything() async throws {
        let problem = try DesktopSourceProblem.of(health("Cannot read the folder at /Users/maya/Notes: \(Self.gone)"), source: source())
        try await DesktopSnapshotRenderer.render(
            DesktopSourceProblemCard(
                problem: problem, device: "This Mac", name: "Notes",
                icon: AnyView(Image(systemName: "folder")), attention: false, overview: false
            ) { EmptyView() }.padding(24),
            name: "source-problem-folder-gone", size: CGSize(width: 640, height: 160)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("it isn’t there any more", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("ENOENT", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Technical details", in: view))
        }
    }

    /// One file that will not open does not stop the source: the rest is collected, and the page names it.
    func testAFileThatWouldNotOpenIsNamedWhileTheSourceGoesOn() async throws {
        let title = "1 file could not be opened, so its current content is not indexed: ~/Notes/Trip plan.md."
        let report = try JSONDecoder().decode(DesktopSourceHealth.self, from: JSONSerialization.data(withJSONObject: [
            "sourceId": "notes:local", "deviceId": "local", "state": "synced",
            "notices": [[
                "kind": "sync-issue", "severity": "warning", "title": title,
                "detail": "Omnesis tries this file again at every sync.",
                "steps": ["Allow your account to read the file, or close the program that keeps it open."],
            ]],
        ] as [String: Any]))
        let source = try self.source()
        XCTAssertFalse(report.needsAccessRecovery, "Collection goes on, so there is no access to give")
        XCTAssertFalse(report.needsAttention)
        XCTAssertNil(DesktopSourceProblem.of(report, source: source))

        try await DesktopSnapshotRenderer.render(
            VStack(spacing: 24) {
                DesktopSourceHealthView(
                    source: source, status: report, current: true, devices: [], canSignIn: false,
                    account: nil, localId: "local", reviewAccess: { _ in }, signIn: { _ in }
                )
                DesktopSourceNotesPage(source: source, reports: [report], name: { _ in "This Mac" })
            }.padding(24),
            name: "source-notes-unopened-file", size: CGSize(width: 720, height: 420)
        ) { view in
            for words in ["Collection notes", "Trip plan.md", "tries this file again", "Allow your account to read the file"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(words, in: view), words)
            }
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Give Access", in: view))
        }
    }
}
