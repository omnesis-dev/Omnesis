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
        let base: [String: Any] = [
            "id": "setup-1",
            "kind": "setupProgress",
            "mode": "home",
            "steps": ["install", "background", "start", "search"],
        ]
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
            for (id, state) in [("install", "Done"), ("background", "In progress"), ("start", "Not started"), ("search", "Not started")] {
                let row = try DesktopAccessibilityDriver.element("setup-step-" + id, in: host)
                XCTAssertTrue(
                    row.accessibilityLabel()?.contains(state) == true,
                    "Every row must announce its state independently of a decorative symbol"
                )
                if id == "background" {
                    XCTAssertTrue(row.accessibilityLabel()?.contains("Hand it to Omnesis’s background service") == true)
                    XCTAssertTrue(
                        row.accessibilityLabel()?.contains("checks Omnesis’s files") == true,
                        "The explanatory text must not be lost to a numeric busy-indicator value"
                    )
                }
            }
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("checks Omnesis’s files", in: host))
            XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: host).contains { $0.accessibilityIdentifier() == "use-this-mac" })
        }

        try send(bridge, base.merging(["step": "start"]) { $1 })
        let progress = try XCTUnwrap(store.setupProgress)
        try await DesktopSnapshotRenderer.render(
            DesktopSetupProgressView(progress: progress).environment(\.desktopHelpDelay, .zero),
            name: "setup-progress-start-delayed",
            size: CGSize(width: 700, height: 480)
        ) { host in
            let row = try DesktopAccessibilityDriver.element("setup-step-start", in: host)
            XCTAssertTrue(row.accessibilityLabel()?.contains("In progress") == true)
            XCTAssertTrue(row.accessibilityLabel()?.contains("can take a few minutes") == true)
            let elements = try DesktopAccessibilityDriver.elements(in: host)
            XCTAssertFalse(elements.contains { $0.accessibilityIdentifier() == "waiting-local-login-items" })
        }

        try send(bridge, ["id": "setup-1", "kind": "ended"])
        XCTAssertNil(store.setupProgress)
    }

    func testAMalformedReportKeepsTheLastStageInsteadOfAskingAQuestion() throws {
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
        try send(
            bridge,
            ["id": "setup-2", "kind": "setupProgress", "mode": "joined", "steps": ["install", "background", "start"], "step": "start"]
        )
        try send(bridge, ["id": "setup-2", "kind": "setupProgress", "mode": "joined", "steps": ["install"], "step": "start"])
        XCTAssertNil(store.interaction)
        XCTAssertEqual(store.setupProgress?.current, "start")
    }
}
