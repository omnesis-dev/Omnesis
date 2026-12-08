// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class SetupProgressPresentationTests: XCTestCase {
    private func send(_ bridge: RuntimeBridge, _ interaction: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: ["version": 1, "event": "interaction", "interaction": interaction])
        try bridge.onEnvelope?(JSONDecoder().decode(BridgeEnvelope.self, from: data))
    }

    func testPreparingTheLibraryShowsEachStageOnThePageAndLeavesWhenItEnds() async throws {
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
        store.state = try JSONDecoder().decode(DesktopState.self, from: Data(#"{"phase":"chooseHome"}"#.utf8))
        let base: [String: Any] = ["id": "setup-1", "kind": "setupProgress", "mode": "home", "steps": ["install", "background", "start", "search"]]
        try send(bridge, base.merging(["step": "install"]) { $1 })
        try send(bridge, base.merging(["step": "background"]) { $1 })
        XCTAssertNil(store.interaction, "Progress is shown on the page, never as a question to answer")
        XCTAssertEqual(store.setupProgress?.steps.map(\.state), [.done, .current, .upcoming, .upcoming])

        try await DesktopSnapshotRenderer.render(
            DesktopOnboardingView().environment(store),
            name: "setup-progress-background",
            size: CGSize(width: 900, height: 820)
        ) { host in
            let title = try DesktopAccessibilityDriver.element("onboarding-page-title", in: host)
            XCTAssertEqual(title.accessibilityTextValue() ?? title.accessibilityLabel(), "Setting up your library on this Mac")
            for id in ["setup-step-install", "setup-step-background", "setup-step-start", "setup-step-search"] {
                _ = try DesktopAccessibilityDriver.element(id, in: host)
            }
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("checks Omnesis’s files", in: host))
            XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: host).contains { $0.accessibilityIdentifier() == "use-this-mac" })
        }

        try send(bridge, ["id": "setup-1", "kind": "ended"])
        XCTAssertNil(store.setupProgress)
    }

    func testAMalformedReportKeepsTheLastStageInsteadOfAskingAQuestion() throws {
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
        try send(bridge, ["id": "setup-2", "kind": "setupProgress", "mode": "joined", "steps": ["install", "background", "start"], "step": "start"])
        try send(bridge, ["id": "setup-2", "kind": "setupProgress", "mode": "joined", "steps": ["install"], "step": "start"])
        XCTAssertNil(store.interaction)
        XCTAssertEqual(store.setupProgress?.current, "start")
    }
}
