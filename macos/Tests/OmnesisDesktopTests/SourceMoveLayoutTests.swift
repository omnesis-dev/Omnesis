// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The move confirmation says what moving does, keeps a paused source paused, disables both
/// choices while busy, and Keep never sends anything.
@MainActor
final class SourceMoveLayoutTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ value: [String: Any]) throws -> T {
        try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: value))
    }

    private func wait(_ condition: @MainActor () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < deadline {
            if try condition() { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        throw URLError(.timedOut)
    }

    func testMoveConfirmationExplainsTheMoveAndKeepSendsNothing() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let api = try DesktopAPI(connection: decode(
            DesktopConnection.self,
            ["url": fixture.url.absoluteString, "token": "gui-fixture-token"]
        ))
        let targetName = "Example archive computer"
        for enabled in [false, true] {
            let descriptor = try decode(DesktopDescriptor.self, [
                "id": "invented", "name": "Fictional source", "description": "Fictional source description",
                "hasAuthFlow": false, "hasDiscover": false, "permissionRequirements": [] as [Any],
                "devices": [["id": "target", "name": targetName]],
            ])
            let pending = try decode(DesktopSourceSettingsSnapshot.self, [
                "source": [
                    "id": "fictional-source", "type": "invented", "accountId": "Example archive account",
                    "enabled": enabled, "deviceId": "previous", "config": [:],
                ] as [String: Any],
                "revision": String(repeating: "a", count: 64),
            ])
            let flow = DesktopSourceFlow(descriptor: descriptor, api: api, hostId: "target")
            flow.pendingMove = pending
            let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
            try await DesktopSnapshotRenderer.render(
                DesktopSourceMoveConfirmation(flow: flow, pending: pending).environment(store),
                name: "source-move-" + (enabled ? "enabled" : "paused"),
                size: CGSize(width: 760, height: 420)
            ) { hosting in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Move Fictional source to \(targetName)?", in: hosting))
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Example archive account", in: hosting))
                let move = try DesktopAccessibilityDriver.element("source-move-confirm", in: hosting)
                XCTAssertEqual(move.accessibilityLabel(), "Move account to \(targetName)")
                let consequence = try DesktopAccessibilityDriver.element("source-move-consequence", in: hosting)
                XCTAssertTrue((consequence.accessibilityTextValue() ?? consequence.accessibilityLabel() ?? "").contains(
                    enabled ? "\(targetName) collects it from now on." : "When you resume it, \(targetName) collects it."
                ))
                XCTAssertEqual(try DesktopAccessibilityDriver.elements(in: hosting).contains {
                    $0.accessibilityIdentifier() == "source-move-paused"
                }, !enabled)
            }

            let hosting = NSHostingView(rootView: DesktopSourceMoveConfirmation(flow: flow, pending: pending)
                .environment(store).omnesisTheme())
            hosting.frame = NSRect(x: 0, y: 0, width: 760, height: 420)
            let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = hosting
            window.makeKeyAndOrderFront(nil)
            defer { window.close() }
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait { (try? DesktopAccessibilityDriver.element("source-move-keep", in: hosting)) != nil }
            flow.busy = true
            try await wait {
                try !DesktopAccessibilityDriver.element("source-move-keep", in: hosting).isAccessibilityEnabled() &&
                    !DesktopAccessibilityDriver.element("source-move-confirm", in: hosting).isAccessibilityEnabled()
            }
            XCTAssertNotNil(flow.pendingMove)
            flow.busy = false
            try await wait { try DesktopAccessibilityDriver.element("source-move-keep", in: hosting).isAccessibilityEnabled() }
            try DesktopAccessibilityDriver.press("source-move-keep", in: hosting)
            XCTAssertNil(flow.pendingMove)
            XCTAssertEqual(flow.deviceId, "target")
            XCTAssertEqual(pending.source.enabled, enabled)
        }
        var request = URLRequest(url: fixture.url.appendingPathComponent("fixture-context-status"))
        request.setValue("Bearer gui-fixture-token", forHTTPHeaderField: "Authorization")
        let (bytes, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        struct Request: Decodable { let method: String
            let path: String
        }
        struct Requests: Decodable { let requests: [Request] }
        XCTAssertTrue(
            try JSONDecoder().decode(Requests.self, from: bytes).requests.isEmpty,
            "Review and Keep must not dispatch source moves or permission requests"
        )
    }
}
