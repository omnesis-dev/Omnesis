// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor @Observable
private final class RemovalPresence {
    var shown = true
}

/// The real removal page, pushed the way the app pushes it.
@MainActor
private struct RemovalPageFixture: View {
    let store: DesktopStore
    @Bindable var presence: RemovalPresence
    var body: some View {
        NavigationStack {
            Text("Example settings").frame(maxWidth: .infinity, maxHeight: .infinity)
                .desktopPage(isPresented: $presence.shown) { DesktopRemovalView().environment(store) }
        }
    }
}

@MainActor
final class RemovalLayoutTests: XCTestCase {
    private func wait(_ condition: @MainActor () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < deadline {
            if try condition() { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        throw URLError(.timedOut)
    }

    private func button(_ label: String, in view: NSView) throws -> DesktopAccessibilityDriver.Element {
        try XCTUnwrap(DesktopAccessibilityDriver.elements(in: view).first {
            $0.accessibilityRole() == .button && $0.accessibilityLabel() == label
        }, "No \(label) button")
    }

    private func hasButton(_ label: String, in view: NSView) throws -> Bool {
        try DesktopAccessibilityDriver.elements(in: view).contains { $0.accessibilityRole() == .button && $0.accessibilityLabel() == label }
    }

    func testRemovalPageShowsOneChoiceOnePrimaryAndPlainOutcomes() async throws {
        var completed = 0
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            for scenario in ["choice", "joined", "error", "finished", "pending"] {
                try await exercise(scenario, appearance: appearance)
                completed += 1
            }
        }
        XCTAssertEqual(completed, 10)
    }

    private func exercise(_ scenario: String, appearance: NSAppearance.Name) async throws {
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
        store.state = try JSONDecoder().decode(DesktopState.self, from: Data(#"{"phase":"ready","mode":"home"}"#.utf8))
        if scenario == "joined" {
            store.state = try JSONDecoder().decode(DesktopState.self, from: Data(#"{"phase":"ready","mode":"joined"}"#.utf8))
        }
        if scenario == "finished" || scenario == "pending" {
            let wire = scenario == "finished" ? #"{"status":"retired","data":"retained","keyring":"retained"}"# :
                #"{"status":"key-cleanup-pending","data":"erased","keyring":"pending"}"#
            store.removalOutcome = try JSONDecoder().decode(DesktopRemovalOutcome.self, from: Data(wire.utf8))
        }
        let rawFailure = "removePreview failed: EACCES /Users/example/Library (errno 13)"
        if scenario == "error" { store.failure = rawFailure }
        let presence = RemovalPresence()
        let hosting = NSHostingView(rootView: RemovalPageFixture(store: store, presence: presence)
            .frame(width: 860, height: 600).omnesisTheme()
            .environment(\.desktopAppearanceOverride, appearance == .aqua ? .light : .dark))
        hosting.sizingOptions = []
        hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 600)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.center()
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait { try DesktopAccessibilityDriver.elements(in: hosting).contains { $0.accessibilityIdentifier() == "removal-content" } }
        XCTAssertNil(window.attachedSheet, "Removal is a page in the window, never a sheet")
        let viewport = window.convertToScreen(window.contentLayoutRect).insetBy(dx: -1, dy: -1)
        switch scenario {
        case "finished", "pending":
            let outcome = try XCTUnwrap(store.removalOutcome)
            XCTAssertTrue(try DesktopAccessibilityDriver.contains(outcome.finished ? "Omnesis has stopped on this Mac" : "Almost done", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: hosting).contains { $0.accessibilityIdentifier() == "remove-erase-data" })
            XCTAssertTrue(try DesktopAccessibilityDriver.contains(outcome.message, in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Omnesis is removed", in: hosting))
            let labels = outcome.finished ? ["Keep the App", "Move to Trash and Quit…"] : ["Keep the App", "Try Again"]
            for label in labels {
                let action = try button(label, in: hosting)
                XCTAssertTrue(action.isAccessibilityEnabled())
                XCTAssertTrue(viewport.contains(action.accessibilityFrame()))
            }
        default:
            XCTAssertEqual(try DesktopAccessibilityDriver.contains("Keep my library", in: hosting), scenario != "joined")
            if scenario == "joined" {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Keep local data and connections", in: hosting))
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Erase local data and connections", in: hosting))
            }
            let primary = try DesktopAccessibilityDriver.element("removal-confirm", in: hosting)
            XCTAssertEqual(primary.accessibilityLabel(), "Remove Omnesis…")
            XCTAssertTrue(viewport.contains(primary.accessibilityFrame()))
            if scenario == "error" {
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("EACCES", in: hosting), "Raw errors are logged, never shown")
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis couldn’t confirm removal. Keep the app and review your choice again.", in: hosting))
            }
        }
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try await DesktopSnapshotRenderer.captureOwnedWindow(
            window,
            output: output,
            name: "removal-page-" + scenario,
            appearance: appearance,
            requireActive: true,
            whenUnavailable: .continueWithNote
        )
        if scenario == "choice" {
            // Choosing Erase renames the one primary action and drops any plan reviewed for the other choice.
            store.removalPlan = try JSONDecoder().decode(DesktopRemovalPlan.self, from: JSONSerialization.data(withJSONObject: [
                "available": true, "mode": "keep-data", "confirmationId": String(repeating: "a", count: 64),
                "summary": "Stop Omnesis and keep its library.", "dataKept": true, "keyKept": true,
            ]))
            try DesktopAccessibilityDriver.press("remove-erase-data", in: hosting)
            try await wait { store.removalPlan == nil }
            try await wait { try DesktopAccessibilityDriver.element("removal-confirm", in: hosting).accessibilityLabel() == "Erase and Remove…" }
            XCTAssertFalse(try hasButton("Remove Omnesis…", in: hosting))
        }
        XCTAssertNil(bridge.selectedRuntime)
        presence.shown = false
        try await wait { try !DesktopAccessibilityDriver.elements(in: hosting).contains { $0.accessibilityIdentifier() == "removal-content" } }
    }
}
