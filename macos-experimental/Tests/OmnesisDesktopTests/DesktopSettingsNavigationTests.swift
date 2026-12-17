// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopSettingsNavigationTests: XCTestCase {
    func testRemovalOpensFromGeneralInTheLibrarySplitView() async throws {
        let store = DesktopStore.preview()
        let state = #"{"phase":"ready","mode":"home","encrypted":true,"connection":{"url":"https://localhost:17601","token":"fixture-token"}}"#
        store.state = try JSONDecoder().decode(DesktopState.self, from: Data(state.utf8))
        store.destination = .settings
        store.settingsTab = "general"
        let hosting = NSHostingView(rootView: DesktopRootView().environment(store))
        hosting.frame = NSRect(x: 0, y: 0, width: 1080, height: 720)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        defer { window.close() }
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        func waitForControl(_ identifier: String) async throws {
            let deadline = ContinuousClock.now + .seconds(5)
            while ContinuousClock.now < deadline {
                if try DesktopAccessibilityDriver.elements(in: hosting).contains(where: { $0.accessibilityIdentifier() == identifier }) { return }
                try await Task.sleep(for: .milliseconds(25))
            }
            throw URLError(.timedOut)
        }
        try await waitForControl("settings-remove")
        try DesktopAccessibilityDriver.press("settings-remove", in: hosting)
        try await waitForControl("removal-confirm")
        XCTAssertNil(store.removalPlan)
        XCTAssertNil(store.removalOutcome)
    }

    func testSetupModelButtonChoosesNativeAISettingsBeforePresentingSettings() async throws {
        let store = DesktopStore(startRuntime: false)
        store.settingsTab = "general"
        var presented = false
        let hosting = NSHostingView(rootView: DesktopSetupChecklist(presentSettings: {
            XCTAssertEqual(store.settingsTab, "ai", "Select the native model page before opening Settings")
            presented = true
        }).environment(store))
        hosting.frame = NSRect(x: 0, y: 0, width: 720, height: 620)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        try await Task.sleep(for: .milliseconds(200))
        hosting.layoutSubtreeIfNeeded()
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try DesktopAccessibilityDriver.press("setup-models", in: hosting)
        XCTAssertTrue(presented, "The actual Setup action must present native Settings")
        XCTAssertEqual(store.settingsTab, "ai")
        XCTAssertNil(store.failure, "Choosing a model must not attempt a runtime portal command")
    }
}
