// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
private struct SourceSettingsSheetFixture: View {
    let flow: DesktopSourceSettingsFlow
    var body: some View { NavigationStack { page } }

    private var page: some View {
        Text("Fictional sources page")
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .desktopPage(isPresented: .constant(true)) { DesktopSourceSettingsView(flow: flow) }
    }
}

/// The real Source Settings sheet keeps its title and its Done action inside the sheet, in both appearances.
@MainActor
final class SourceSettingsSheetLayoutTests: XCTestCase {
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

    private func decode<T: Decodable>(_ type: T.Type, _ value: [String: Any]) throws -> T {
        try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: value))
    }

    func testTitleAndDoneStayInsideTheSheetInBothAppearances() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let api = try DesktopAPI(connection: decode(
            DesktopConnection.self,
            ["url": fixture.url.absoluteString, "token": "gui-fixture-token"]
        ))
        defer { api.session.invalidateAndCancel() }
        let descriptor = try decode(DesktopDescriptor.self, [
            "id": "invented", "name": "Fictional notes", "description": "Fictional source",
            "hasAuthFlow": false, "hasDiscover": false, "devices": [["id": "local", "name": "My Mac"]],
        ])
        let source = try decode(DesktopSource.self, [
            "id": "fictional-source", "type": "invented", "accountId": "example-account",
            "enabled": false, "deviceId": "local", "config": [:] as [String: Any],
        ])
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        var measured = 0
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            let flow = DesktopSourceSettingsFlow(source: source, descriptor: descriptor, api: api)
            // The prepared-error seam keeps the sheet from loading, as in the keyboard test.
            flow.error = "Fictional settings are unavailable."
            let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
            store.api = api
            let context = try XCTUnwrap(store.apiContext)
            let hosting = NSHostingView(rootView: SourceSettingsSheetFixture(flow: flow).environment(store)
                .frame(width: 860, height: 760).omnesisTheme()
                .environment(\.desktopAppearanceOverride, appearance == .aqua ? .light : .dark))
            hosting.sizingOptions = []
            hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 760)
            let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.appearance = NSAppearance(named: appearance)
            window.contentView = hosting
            window.center()
            window.makeKeyAndOrderFront(nil)
            do {
                try await DesktopAccessibilityDriver.materializeOwnedApplication()
                try await wait {
                    guard let content = window.attachedSheet?.contentView else { return false }
                    return (try? DesktopAccessibilityDriver.element("source-settings-done", in: content)) != nil
                }
                let sheet = try XCTUnwrap(window.attachedSheet)
                let content = try XCTUnwrap(sheet.contentView)
                var previous: NSRect?, stable = 0
                try await wait {
                    if previous == sheet.frame { stable += 1 } else { stable = 0 }
                    previous = sheet.frame
                    return stable >= 3
                }
                let pixel = 1 / sheet.backingScaleFactor
                let viewport = sheet.convertToScreen(content.convert(content.bounds, to: nil)).insetBy(dx: -pixel, dy: -pixel)
                let done = try DesktopAccessibilityDriver.element("source-settings-done", in: content)
                XCTAssertEqual(done.accessibilityLabel(), "Done")
                XCTAssertTrue(done.isAccessibilityEnabled())
                XCTAssertTrue(viewport.contains(done.accessibilityFrame()), "Done \(done.accessibilityFrame()) must fit \(viewport)")
                let titles = try DesktopAccessibilityDriver.elements(in: content).filter {
                    ($0.accessibilityTextValue() ?? $0.accessibilityLabel()) == "Fictional notes"
                }
                XCTAssertEqual(titles.count, 1, "The sheet names its source exactly once")
                for title in titles {
                    XCTAssertTrue(viewport.contains(title.accessibilityFrame()), "Title \(title.accessibilityFrame()) must fit \(viewport)")
                }
                try await DesktopSnapshotRenderer.captureOwnedWindow(
                    sheet, output: output, name: "source-settings-sheet", appearance: appearance
                )
                measured += 1
            } catch {
                window.contentView = nil
                window.close()
                store.api = nil
                await context.drain()
                throw error
            }
            window.contentView = nil
            window.close()
            store.api = nil
            await context.drain()
        }
        XCTAssertEqual(measured, 2)
    }
}
