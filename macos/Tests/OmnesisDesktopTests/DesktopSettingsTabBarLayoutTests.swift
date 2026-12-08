// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Settings tabs sit like a Mac settings toolbar: each as wide as its content, one constant gap apart.
@MainActor
final class DesktopSettingsTabBarLayoutTests: XCTestCase {
    func testTabsAreSizedToTheirContentWithOneConstantGap() async throws {
        let tabs = DesktopSettingsTab.shown(labAvailable: true)
        try await DesktopSnapshotRenderer.render(
            DesktopSettingsTabBar(tabs: tabs, selection: .ai) { _ in }.padding(24).omnesisTheme(),
            name: "settings-tab-bar",
            size: CGSize(width: 900, height: 140)
        ) { view in
            let frames = try tabs.map { try DesktopAccessibilityDriver.element("settings-tab-" + $0.rawValue, in: view).accessibilityFrame() }
            for (left, right) in zip(frames, frames.dropFirst()) {
                XCTAssertEqual(right.minX - left.maxX, DesktopSettingsTabBar.gap, accuracy: 1.5, "Every pair of tabs is the same gap apart")
                XCTAssertEqual(left.midY, right.midY, accuracy: 1)
            }
            let ai = frames[try XCTUnwrap(tabs.firstIndex(of: .ai))]
            let performance = frames[try XCTUnwrap(tabs.firstIndex(of: .memory))]
            XCTAssertLessThan(ai.width + 20, performance.width, "A short label gets a narrow tab, not an equal slot")
        }
    }
}
