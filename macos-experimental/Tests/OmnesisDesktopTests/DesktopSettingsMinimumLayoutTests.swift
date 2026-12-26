// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Actual Settings tabs in an owned minimum viewport; not the production Settings scene or provider activation.
@MainActor
final class DesktopSettingsMinimumLayoutTests: XCTestCase {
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
        let elements = try DesktopAccessibilityDriver.elements(in: root)
        let matches = elements.filter { $0.accessibilityRole() == role && $0.hasAccessibleName(title) }
        let near = elements.filter { ($0.accessibilityLabel() ?? "").contains(title) }
            .map { "\($0.accessibilityRole()?.rawValue ?? "-"):\($0.accessibilityLabel() ?? "-")" }
        XCTAssertEqual(matches.count, 1, "The actual visible control must have an unambiguous accessible identity; labelled alike: \(near)")
        return try XCTUnwrap(matches.first)
    }

    private func contains(_ frame: NSRect, in viewport: NSRect, pixel: CGFloat) {
        XCTAssertTrue([frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite))
        XCTAssertGreaterThan(frame.width, 0)
        XCTAssertGreaterThan(frame.height, 0)
        XCTAssertTrue(viewport.insetBy(dx: -pixel, dy: -pixel).contains(frame), "The complete control must fit its real viewport")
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

    func testGeneralPrivacyAndAIKeepRealControlsReachableAtDeclaredMinimumInBothAppearances() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let overview: [String: Any] = [
            "assignmentDisplays": [:],
            "capabilities": ["agent", "embedder", "ocr", "transcriber"].map { role in
                [
                    "role": role,
                    "title": "Fictional \(role) role",
                    "description": "An invented library capability.",
                    "icon": "chat",
                ]
            },
            "inference": ["backends": [:], "assignments": [:]],
            "catalog": [], "installed": [],
        ]
        let credentials: [String: Any] = ["items": [], "pageInfo": ["hasMore": false, "limit": 100]]
        _ = try JSONDecoder().decode(ModelsOverview.self, from: JSONSerialization.data(withJSONObject: overview))
        _ = try JSONDecoder().decode(Page<ModelCredentialEntry>.self, from: JSONSerialization.data(withJSONObject: credentials))
        _ = try await fixtureControl(fixture, path: "fixture-config", session: session, body: ["routes": [
            "GET /admin/models": ["body": overview],
            "GET /admin/model-credentials": ["body": credentials],
        ]])
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ]))
        let startup = DesktopAutomaticStartup(
            read: { .enabled }, register: { XCTFail("Rendering Settings must not register a login item") }
        )
        let store = DesktopStore(startRuntime: false, automaticStartup: startup, monitorPrerequisites: false)
        store.state = DesktopState(
            phase: .ready, mode: "joined", connection: connection, encrypted: true, installationId: "desktop-0000000000000001"
        )
        store.api = try DesktopAPI(connection: connection)
        store.reviewModelsAfterRestore = true
        let context = try XCTUnwrap(store.apiContext)
        let epoch = store.apiContextEpoch
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        var completed = 0
        do {
            try await DesktopSnapshotRenderer.renderVisibleWindow(
                DesktopSettingsView().environment(store), name: "settings-declared-minimum", size: CGSize(width: 640, height: 500)
            ) { hosting in
                let window = try XCTUnwrap(hosting.window)
                let appearance = try XCTUnwrap(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]))
                let pixel = 1 / window.backingScaleFactor
                let windowViewport = window.convertToScreen(window.contentLayoutRect)
                XCTAssertEqual(hosting.bounds.size, NSSize(width: 640, height: 500))
                for (title, tab) in [("General", "general"), ("Privacy", "privacy"), ("AI", "ai")] {
                    let tabs = try DesktopAccessibilityDriver.elements(in: hosting).filter {
                        ($0.accessibilityRole() == .button || $0.accessibilityRole() == .radioButton) && $0.hasAccessibleName(title)
                    }
                    XCTAssertEqual(tabs.count, 1)
                    let button = try XCTUnwrap(tabs.first)
                    XCTAssertTrue(button.isAccessibilityEnabled())
                    self.contains(button.accessibilityFrame(), in: windowViewport, pixel: pixel)
                    XCTAssertTrue(button.accessibilityPerformPress())
                    try await self.wait {
                        guard store.settingsTab == tab else { return false }
                        switch tab {
                        case "general": return (try? DesktopAccessibilityDriver.element("settings-startup", in: hosting)) != nil
                        case "privacy": return (try? DesktopAccessibilityDriver.element("privacy-summary", in: hosting)) != nil
                        default: return (try? DesktopAccessibilityDriver.element("model-capability-agent", in: hosting)) != nil
                        }
                    }
                    let scroll = try self.visibleScroll(in: hosting, window: window)
                    try await self.settle(scroll)
                    try await self.scroll(scroll, toEnd: false, pixel: pixel)
                    if tab == "general" {
                        let startup = try DesktopAccessibilityDriver.element("settings-startup", in: hosting)
                        self.contains(startup.accessibilityFrame(), in: windowViewport, pixel: pixel)
                    }
                    try await DesktopSnapshotRenderer.captureOwnedWindow(
                        window, output: output, name: "settings-minimum-" + tab + "-top", appearance: appearance, requireActive: true,
                        whenUnavailable: .continueWithNote
                    )
                    let origin = scroll.contentView.bounds.origin.y
                    let document = try XCTUnwrap(scroll.documentView)
                    let overflow = document.bounds.height - scroll.contentView.bounds.height
                    if tab !=
                        "privacy" { XCTAssertGreaterThan(overflow, pixel, "The real minimum form must have reachable lower controls") }
                    try await self.scroll(scroll, toEnd: true, pixel: pixel)
                    if overflow > pixel { XCTAssertNotEqual(scroll.contentView.bounds.origin.y, origin) }
                    let viewport = window.convertToScreen(scroll.contentView.convert(scroll.contentView.bounds, to: nil))
                    if tab == "general" {
                        let remove = try DesktopAccessibilityDriver.element("settings-remove", in: hosting)
                        XCTAssertTrue(remove.isAccessibilityEnabled())
                        self.contains(remove.accessibilityFrame(), in: viewport, pixel: pixel)
                    } else if tab == "privacy" {
                        let disclosure = try DesktopAccessibilityDriver.element("privacy-connection", in: hosting)
                        self.contains(disclosure.accessibilityFrame(), in: viewport, pixel: pixel)
                        let elements = try DesktopAccessibilityDriver.elements(in: hosting)
                        XCTAssertFalse(elements.contains { $0.accessibilityRole() == .button && $0.hasAccessibleName("Audit") })
                    } else {
                        // The restored library explains that its services were kept and offers every way to connect one.
                        XCTAssertTrue(try DesktopAccessibilityDriver.contains("kept after restoring", in: hosting))
                        let instructions = try DesktopAccessibilityDriver.element("ai-instructions", in: hosting)
                        XCTAssertTrue(instructions.isAccessibilityEnabled())
                        self.contains(instructions.accessibilityFrame(), in: viewport, pixel: pixel)
                        XCTAssertTrue(store.reviewModelsAfterRestore)
                    }
                    XCTAssertTrue(store.apiContext === context && context.isCurrent)
                    XCTAssertEqual(store.apiContextEpoch, epoch)
                    XCTAssertNil(store.failure)
                    try await DesktopSnapshotRenderer.captureOwnedWindow(
                        window, output: output, name: "settings-minimum-" + tab + "-end", appearance: appearance, requireActive: true,
                        whenUnavailable: .continueWithNote
                    )
                    completed += 1
                }
                // Leave the actual shared store on General before the next independent appearance mounts.
                let generalTabs = try DesktopAccessibilityDriver.elements(in: hosting).filter {
                    ($0.accessibilityRole() == .button || $0.accessibilityRole() == .radioButton) && $0.hasAccessibleName("General")
                }
                XCTAssertEqual(generalTabs.count, 1)
                let general = try XCTUnwrap(generalTabs.first)
                XCTAssertTrue(general.accessibilityPerformPress())
                try await self.wait { store.settingsTab == "general" }
            }
            XCTAssertEqual(completed, 6)
            let status = try await fixtureControl(fixture, path: "fixture-context-status", session: session)
            let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
            XCTAssertTrue(requests.contains { $0["path"] as? String == "/admin/models" })
            XCTAssertTrue(requests.contains { $0["path"] as? String == "/admin/model-credentials" })
            XCTAssertTrue(requests.allSatisfy { $0["method"] as? String == "GET" }, "Tab navigation must never mutate the library")
        } catch {
            store.api = nil
            await context.drain()
            throw error
        }
        store.api = nil
        await context.drain()
    }
}
