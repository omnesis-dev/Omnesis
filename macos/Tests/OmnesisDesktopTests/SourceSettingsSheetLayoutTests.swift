// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// A source's page names its source once beside its icon and offers no Done or Refresh button:
/// it is a page in the window, and it keeps itself loaded.
@MainActor
final class SourceSettingsSheetLayoutTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ value: [String: Any]) throws -> T {
        try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: value))
    }

    func testSourcePageNamesItsSourceOnceAndOffersNoDoneOrRefresh() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let api = try DesktopAPI(connection: decode(
            DesktopConnection.self,
            ["url": fixture.url.absoluteString, "token": "gui-fixture-token"]
        ))
        defer { api.session.invalidateAndCancel() }
        let descriptor = try decode(DesktopDescriptor.self, [
            "id": "invented", "name": "Fictional notes", "description": "Fictional source",
            "hasAuthFlow": false, "hasDiscover": false, "devices": [["id": "local", "name": "Example Mac"]],
        ])
        let source = try decode(DesktopSource.self, [
            "id": "fictional-source", "type": "invented", "accountId": "example-account",
            "enabled": false, "deviceId": "local", "config": [:] as [String: Any],
        ])
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = api
        store.sourceArtwork.update(descriptors: [descriptor], sources: [source])
        let context = try XCTUnwrap(store.apiContext)
        let flow = DesktopSourceSettingsFlow(source: source, descriptor: descriptor, api: api)
        try await DesktopSnapshotRenderer.render(
            DesktopSourceSettingsView(flow: flow).environment(store),
            name: "source-settings-page",
            size: CGSize(width: 860, height: 560)
        ) { hosting in
            let elements = try DesktopAccessibilityDriver.elements(in: hosting)
            let titles = elements.filter {
                $0.accessibilityRole() == .staticText && ($0.accessibilityTextValue() ?? $0.accessibilityLabel()) == "Fictional notes"
            }
            XCTAssertEqual(titles.count, 1, "The page names its source exactly once")
            let labels = elements.filter { $0.accessibilityRole() == .button }
                .compactMap { $0.accessibilityTextValue() ?? $0.accessibilityLabel() }
            for gone in ["Done", "Refresh settings", "Check status"] {
                XCTAssertFalse(labels.contains(gone), "\(gone) is not offered")
            }
            XCTAssertNil(elements.first { $0.accessibilityIdentifier() == "source-settings-done" })
        }
        flow.cancelPresentation()
        store.api = nil
        await context.drain()
    }
}
