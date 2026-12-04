// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// HTTP-backed Settings at the declared minimum; local recovery remains unavailable without a runtime.
@MainActor
final class DesktopSettingsRemainingMinimumLayoutTests: XCTestCase {
    private func wait(_ condition: @MainActor () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < deadline {
            let ready = try condition()
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            if ready { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        throw URLError(.timedOut)
    }

    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    private func control(_ title: String, role: NSAccessibility.Role, in root: NSView) throws -> DesktopAccessibilityDriver.Element {
        let matches = try DesktopAccessibilityDriver.elements(in: root).filter {
            $0.accessibilityRole() == role && $0.hasAccessibleName(title)
        }
        XCTAssertEqual(matches.count, 1, "The actual visible control must have an unambiguous accessible identity")
        return try XCTUnwrap(matches.first)
    }

    private func contains(
        _ frame: NSRect, in viewport: NSRect, pixel: CGFloat,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        XCTAssertTrue([frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite), file: file, line: line)
        XCTAssertGreaterThan(frame.width, 0, file: file, line: line)
        XCTAssertGreaterThan(frame.height, 0, file: file, line: line)
        XCTAssertTrue(
            viewport.insetBy(dx: -pixel, dy: -pixel).contains(frame),
            "The complete control must fit its real viewport; frame=\(frame), viewport=\(viewport)", file: file, line: line
        )
    }

    private func visibleScroll(in root: NSView, window: NSWindow) throws -> NSScrollView {
        let scrolls = descendants(root).compactMap { $0 as? NSScrollView }.filter {
            $0.window === window && !$0.isHiddenOrHasHiddenAncestor
        }
        XCTAssertEqual(scrolls.count, 1, "The selected Settings form must expose one actual scrolling surface")
        return try XCTUnwrap(scrolls.first)
    }

    private func settle(_ scroll: NSScrollView) async throws {
        var previous: NSRect?, stable = 0
        try await wait {
            guard let document = scroll.documentView, scroll.contentView.bounds.height > 0,
                  document.bounds.height > 0 else { return false }
            let current = document.bounds
            if current == previous { stable += 1 } else { stable = 0 }
            previous = current
            return stable >= 3
        }
    }

    private func scroll(_ scroll: NSScrollView, toEnd: Bool, pixel: CGFloat) async throws {
        let document = try XCTUnwrap(scroll.documentView)
        let overflow = max(0, document.bounds.height - scroll.contentView.bounds.height)
        guard overflow > pixel else {
            try await settle(scroll)
            return
        }
        let top = document.isFlipped ? document.bounds.minY : document.bounds.minY + overflow
        let bottom = document.isFlipped ? document.bounds.minY + overflow : document.bounds.minY
        scroll.contentView.scroll(to: NSPoint(x: scroll.contentView.bounds.origin.x, y: toEnd ? bottom : top))
        scroll.reflectScrolledClipView(scroll.contentView)
        try await settle(scroll)
        let expected = toEnd ? bottom : top
        XCTAssertEqual(scroll.contentView.bounds.origin.y, expected, accuracy: pixel)
    }

    private func fixtureControl(
        _ fixture: ScriptedAgentFixture, path: String, session: URLSession, body: [String: Any]? = nil
    ) async throws
        -> [String: Any] {
        var request = URLRequest(url: fixture.url.appendingPathComponent(path))
        request.timeoutInterval = 3
        request.setValue("Bearer gui-fixture-token", forHTTPHeaderField: "Authorization")
        if let body {
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func text(_ expected: String, in root: NSView) throws -> DesktopAccessibilityDriver.Element {
        let matches = try DesktopAccessibilityDriver.elements(in: root).filter {
            $0.accessibilityRole() == .staticText &&
                ($0.accessibilityTextValue() == expected || $0.accessibilityLabel() == expected)
        }
        XCTAssertEqual(matches.count, 1, "The complete expected message must have one native text element")
        return try XCTUnwrap(matches.first)
    }

    private func reveal(
        _ element: DesktopAccessibilityDriver.Element, in scroll: NSScrollView, window: NSWindow, pixel: CGFloat
    ) async throws {
        let frame = element.accessibilityFrame()
        XCTAssertTrue([frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite))
        XCTAssertGreaterThan(frame.width, 0)
        XCTAssertGreaterThan(frame.height, 0)
        let document = try XCTUnwrap(scroll.documentView)
        let target = document.convert(window.convertFromScreen(frame), from: nil)
        _ = document.scrollToVisible(target)
        scroll.reflectScrolledClipView(scroll.contentView)
        try await settle(scroll)
        contains(
            element.accessibilityFrame(),
            in: window.convertToScreen(scroll.contentView.convert(scroll.contentView.bounds, to: nil)),
            pixel: pixel
        )
    }

    func testBackupsMemoryAndStorageKeepReadOnlyContentReachableAtDeclaredMinimumInBothAppearances() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let exportError = "An invented export could not finish. The existing completed copies are still available."
        let cleanupError = "An invented cleanup could not finish. Your original source files remain unchanged."
        let recoveryError = try XCTUnwrap(BridgeLaunchError.notRunning.errorDescription)
        let artifacts: [[String: Any]] = [
            [
                "id": String(repeating: "a", count: 64),
                "kind": "backup",
                "createdAt": "2031-04-05T10:00:00Z",
                "bytes": 1_048_576,
                "encrypted": true,
                "protection": "encrypted-payloads",
            ],
            [
                "id": String(repeating: "b", count: 64),
                "kind": "export",
                "createdAt": "2031-04-06T10:00:00Z",
                "bytes": 2_097_152,
                "encrypted": true,
                "protection": "encrypted-payloads",
                "format": "json",
            ],
        ]
        let decoded = try JSONDecoder().decode([DesktopArtifact].self, from: JSONSerialization.data(withJSONObject: artifacts))
        XCTAssertEqual(decoded.count, 2)
        XCTAssertTrue(decoded.allSatisfy { $0.valid && !$0.requiresReadableContentConsent })
        let storage: [String: Any] = [
            "pressure": ["state": "blocked", "usageBytes": 5_368_709_120, "measuredAt": 1_900_000_000_000],
            "policy": ["maxBytes": 10_737_418_240], "retention": [],
            "cleanupJobs": [
                [
                    "id": "invented-completed",
                    "target": "backups",
                    "state": "completed",
                    "removed": 2,
                    "protected": 1,
                    "hasPendingRemoval": false,
                ],
                [
                    "id": "invented-failed",
                    "target": "conversations",
                    "state": "failed",
                    "removed": 0,
                    "protected": 1,
                    "hasPendingRemoval": false,
                    "error": cleanupError,
                ],
            ],
        ]
        let snapshot = try JSONDecoder().decode(DesktopStorageSnapshot.self, from: JSONSerialization.data(withJSONObject: storage))
        XCTAssertFalse(snapshot.cleanupJobs.contains(where: \.active), "The read-only fixture must not start a cleanup poll")
        let routes: [String: Any] = [
            "GET /admin/artifacts": ["body": ["items": artifacts]],
            "GET /admin/backup/status": ["body": ["running": false, "lastResult": ["ok": true]]],
            "GET /admin/export/status": ["body": ["running": false, "lastResult": ["ok": false, "error": exportError]]],
            "GET /admin/config": ["body": ["config": ["gateway": ["memoryLimitMb": 2048, "analyticsMemoryLimitMb": 512]]]],
            "GET /admin/process-vitals": ["body": ["memory": ["current": ["rssBytes": 314_572_800]]]],
            "GET /admin/storage": ["body": storage],
            "GET /admin/recordings/restore-review": ["body": [
                "reviewRequired": false,
                "hasPendingChunks": false,
                "keepAudioDays": 0,
                "transcriberAssignment": NSNull(),
                "speakers": "off",
                "version": String(
                    repeating: "c",
                    count: 64
                ),
            ]],
        ]
        _ = try await fixtureControl(fixture, path: "fixture-config", session: session, body: ["routes": routes])
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ]))
        let startup = DesktopAutomaticStartup(
            read: { .unavailable },
            register: { XCTFail("Rendering Settings cannot register a login item") }
        )
        let store = DesktopStore(startRuntime: false, automaticStartup: startup, monitorPrerequisites: false)
        store.state = DesktopState(phase: .ready, mode: "joined", connection: connection, encrypted: true)
        store.settingsTab = "backups"
        store.api = try DesktopAPI(connection: connection)
        let context = try XCTUnwrap(store.apiContext)
        let epoch = store.apiContextEpoch
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        var completed = 0
        do {
            try await DesktopSnapshotRenderer.renderVisibleWindow(
                DesktopSettingsView().environment(store), name: "settings-remaining-declared-minimum", size: CGSize(width: 640, height: 500)
            ) { hosting in
                let window = try XCTUnwrap(hosting.window)
                let appearance = try XCTUnwrap(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]))
                let pixel = 1 / window.backingScaleFactor
                XCTAssertEqual(hosting.bounds.size, NSSize(width: 640, height: 500))
                for (title, tab) in [("Backups", "backups"), ("Memory", "memory"), ("Storage", "storage")] {
                    let tabs = try DesktopAccessibilityDriver.elements(in: hosting).filter {
                        ($0.accessibilityRole() == .button || $0.accessibilityRole() == .radioButton) && $0.hasAccessibleName(title)
                    }
                    XCTAssertEqual(tabs.count, 1)
                    let button = try XCTUnwrap(tabs.first)
                    XCTAssertTrue(button.isAccessibilityEnabled())
                    self.contains(button.accessibilityFrame(), in: window.frame, pixel: pixel)
                    XCTAssertTrue(button.accessibilityPerformPress())
                    try await self.wait {
                        guard store.settingsTab == tab else { return false }
                        switch tab {
                        case "backups":
                            return (try? DesktopAccessibilityDriver.contains(exportError, in: hosting)) == true &&
                                (try? DesktopAccessibilityDriver.element("recovery-copy-error", in: hosting)) != nil &&
                                (try? DesktopAccessibilityDriver.element("backup-create", in: hosting).isAccessibilityEnabled()) == true
                        case "memory":
                            return (try? DesktopAccessibilityDriver.element("memory-save", in: hosting).isAccessibilityEnabled()) == true
                        default:
                            return (try? DesktopAccessibilityDriver.contains(cleanupError, in: hosting)) == true &&
                                (try? DesktopAccessibilityDriver.element("storage-save-limit", in: hosting).isAccessibilityEnabled()) ==
                                true
                        }
                    }
                    let scroll = try self.visibleScroll(in: hosting, window: window)
                    try await self.settle(scroll)
                    try await self.scroll(scroll, toEnd: false, pixel: pixel)
                    let viewport = window.convertToScreen(scroll.contentView.convert(scroll.contentView.bounds, to: nil))
                    if tab == "backups" {
                        let create = try DesktopAccessibilityDriver.element("backup-create", in: hosting)
                        XCTAssertTrue(create.isAccessibilityEnabled())
                        self.contains(create.accessibilityFrame(), in: viewport, pixel: pixel)
                        try self.contains(self.text(exportError, in: hosting).accessibilityFrame(), in: viewport, pixel: pixel)
                    } else if tab == "memory" {
                        let reading = ByteCountFormatter.string(fromByteCount: 314_572_800, countStyle: .memory)
                        XCTAssertTrue(try DesktopAccessibilityDriver.contains(reading, in: hosting))
                        let automatic = try self.control("Choose the library memory budget automatically", role: .checkBox, in: hosting)
                        self.contains(automatic.accessibilityFrame(), in: viewport, pixel: pixel)
                    } else {
                        try self.contains(
                            self.text(snapshot.pressure.message, in: hosting).accessibilityFrame(),
                            in: viewport,
                            pixel: pixel
                        )
                        XCTAssertFalse(try DesktopAccessibilityDriver.contains("Recording review could not be checked", in: hosting))
                    }
                    try await DesktopSnapshotRenderer.captureOwnedWindow(
                        window, output: output, name: "settings-minimum-remaining-" + tab + "-top", appearance: appearance,
                        requireActive: true
                    )
                    if tab == "backups" {
                        let copies = try DesktopAccessibilityDriver.elements(in: hosting).filter {
                            $0.accessibilityRole() == .button && $0.hasAccessibleName("Save a copy…")
                        }
                        XCTAssertEqual(copies.count, 2, "Both real catalog rows must be rendered")
                        for copy in copies {
                            XCTAssertTrue(copy.isAccessibilityEnabled())
                            try await self.reveal(copy, in: scroll, window: window, pixel: pixel)
                        }
                        let readable = try self.control("Save readable export…", role: .button, in: hosting)
                        XCTAssertTrue(readable.isAccessibilityEnabled())
                        try await self.reveal(readable, in: scroll, window: window, pixel: pixel)
                    } else if tab == "memory" {
                        for (label, value) in [
                            ("Library budget (MiB, at least 256)", "2048"),
                            ("Analytics budget (MiB, at least 256)", "512"),
                        ] {
                            let field = try self.control(label, role: .textField, in: hosting)
                            XCTAssertEqual(field.accessibilityTextValue(), value)
                            try await self.reveal(field, in: scroll, window: window, pixel: pixel)
                        }
                    } else {
                        let quota = try self.control("Library limit (GiB)", role: .textField, in: hosting)
                        XCTAssertEqual(try Double(XCTUnwrap(quota.accessibilityTextValue())), 10)
                        try await self.reveal(quota, in: scroll, window: window, pixel: pixel)
                        let history = try self.control("History", role: .popUpButton, in: hosting)
                        try await self.reveal(history, in: scroll, window: window, pixel: pixel)
                        let review = try DesktopAccessibilityDriver.element("storage-review-cleanup", in: hosting)
                        XCTAssertTrue(review.isAccessibilityEnabled())
                        try await self.reveal(review, in: scroll, window: window, pixel: pixel)
                    }
                    try await self.scroll(scroll, toEnd: true, pixel: pixel)
                    let endViewport = window.convertToScreen(scroll.contentView.convert(scroll.contentView.bounds, to: nil))
                    if tab == "backups" {
                        let unavailable = try DesktopAccessibilityDriver.element("recovery-copy-error", in: hosting)
                        XCTAssertEqual(unavailable.accessibilityTextValue() ?? unavailable.accessibilityLabel(), recoveryError)
                        self.contains(unavailable.accessibilityFrame(), in: endViewport, pixel: pixel)
                        let refresh = try DesktopAccessibilityDriver.element("refresh-recovery-copies", in: hosting)
                        XCTAssertTrue(refresh.isAccessibilityEnabled())
                        self.contains(refresh.accessibilityFrame(), in: endViewport, pixel: pixel)
                    } else if tab == "memory" {
                        let save = try DesktopAccessibilityDriver.element("memory-save", in: hosting)
                        XCTAssertTrue(save.isAccessibilityEnabled())
                        self.contains(save.accessibilityFrame(), in: endViewport, pixel: pixel)
                        let refresh = try self.control("Refresh memory reading", role: .button, in: hosting)
                        self.contains(refresh.accessibilityFrame(), in: endViewport, pixel: pixel)
                    } else {
                        try self.contains(self.text(cleanupError, in: hosting).accessibilityFrame(), in: endViewport, pixel: pixel)
                        XCTAssertTrue(try DesktopAccessibilityDriver.contains(
                            "Cleanup complete. 2 removed, 1 kept for safety.",
                            in: hosting
                        ))
                        XCTAssertTrue(try DesktopAccessibilityDriver.contains("Cleanup failed. 0 removed before it stopped.", in: hosting))
                        XCTAssertFalse(try DesktopAccessibilityDriver.contains("Removing history…", in: hosting))
                    }
                    self.contains(button.accessibilityFrame(), in: window.frame, pixel: pixel)
                    XCTAssertTrue(store.apiContext === context && context.isCurrent)
                    XCTAssertEqual(store.apiContextEpoch, epoch)
                    XCTAssertNil(store.failure)
                    XCTAssertFalse(store.busy)
                    try await DesktopSnapshotRenderer.captureOwnedWindow(
                        window, output: output, name: "settings-minimum-remaining-" + tab + "-end", appearance: appearance,
                        requireActive: true
                    )
                    completed += 1
                }
                let backups = try DesktopAccessibilityDriver.elements(in: hosting).filter {
                    ($0.accessibilityRole() == .button || $0.accessibilityRole() == .radioButton) && $0.hasAccessibleName("Backups")
                }
                XCTAssertEqual(backups.count, 1)
                XCTAssertTrue(try XCTUnwrap(backups.first).accessibilityPerformPress())
                try await self.wait { store.settingsTab == "backups" }
            }
            XCTAssertEqual(completed, 6)
            let status = try await fixtureControl(fixture, path: "fixture-context-status", session: session)
            let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
            let expected = Set(routes.keys.map { String($0.dropFirst(4)) })
            XCTAssertEqual(Set(requests.compactMap { $0["path"] as? String }), expected)
            XCTAssertTrue(
                requests.allSatisfy { $0["method"] as? String == "GET" },
                "Layout navigation must never create, save, export, measure or remove information"
            )
        } catch {
            store.api = nil
            await context.drain()
            throw error
        }
        store.api = nil
        await context.drain()
    }
}
