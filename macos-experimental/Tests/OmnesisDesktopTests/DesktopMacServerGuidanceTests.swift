// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopMacServerGuidanceTests: XCTestCase {
    func testSetupOffersPowerStepsOnlyWhileTheLibrarysMacNeedsThem() async throws {
        for (powerName, powerStatus) in [("configured", DesktopMacServerPowerObservation.Status.ready), ("needs-setup", .sleepEnabled)] {
            for role in ["home", "joined"] {
                let store = DesktopStore(
                    startRuntime: false,
                    automaticStartup: DesktopAutomaticStartup(
                        read: { .enabled },
                        register: {},
                        attempted: { _ in true },
                        remember: { _ in }
                    ),
                    serverPower: DesktopMacServerPowerFlow(probe: { DesktopMacServerPowerObservation(status: powerStatus) })
                )
                store.state = try JSONDecoder().decode(
                    DesktopState.self, from: Data(#"{"phase":"ready","mode":"\#(role)","encrypted":true}"#.utf8)
                )
                await store.serverPower.refresh()
                try await DesktopSnapshotRenderer.render(
                    DesktopSetupChecklist(loadStatus: false).environment(store),
                    name: "mac-server-setup-\(role)-\(powerName)", size: CGSize(width: 900, height: 720)
                ) { view in
                    let offersGuide = try DesktopAccessibilityDriver.elements(in: view)
                        .contains { $0.accessibilityIdentifier() == "mac-server-steps" }
                    XCTAssertEqual(offersGuide, role == "home" && powerStatus != .ready, "Steps appear only while the library's Mac needs them")
                }
            }
        }
    }

    func testHostHelpRendersSeparateDesktopAndPoweredLaptopStepsWithoutAConfigurationClaim() async throws {
        try await DesktopSnapshotRenderer.render(
            DesktopMacServerGuidanceView(), name: "mac-server-guide", size: CGSize(width: 600, height: 560)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("On a desktop Mac", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("On a MacBook", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("mac-server-apple-guide", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("mac-server-open-settings", in: view))
        }
    }

    func testAKnownMacSeesOnlyItsOwnStepsWithTheDoneOnesTicked() async throws {
        let cases: [(String, DesktopMacServerPowerObservation, String, String)] = [
            ("laptop", DesktopMacServerPowerObservation(status: .sleepEnabled, laptop: true), "Keep the lid open", "On a desktop Mac"),
            ("desktop", DesktopMacServerPowerObservation(status: .ready, autoRestart: false), "power failure", "On a MacBook"),
        ]
        for (name, observation, shown, hidden) in cases {
            try await DesktopSnapshotRenderer.render(
                DesktopMacServerGuidanceView(observation: observation), name: "mac-server-guide-\(name)", size: CGSize(width: 600, height: 560)
            ) { view in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(shown, in: view))
                XCTAssertFalse(try DesktopAccessibilityDriver.contains(hidden, in: view))
            }
        }
    }

    func testAPluggedInMacBookIsReadyAndToldToKeepItsLidOpen() async throws {
        let store = DesktopStore(
            startRuntime: false,
            automaticStartup: DesktopAutomaticStartup(read: { .enabled }, register: {}, attempted: { _ in true }, remember: { _ in }),
            serverPower: DesktopMacServerPowerFlow(probe: { DesktopMacServerPowerObservation(status: .ready, laptop: true) })
        )
        store.state = try JSONDecoder().decode(DesktopState.self, from: Data(#"{"phase":"ready","mode":"home","encrypted":true}"#.utf8))
        await store.serverPower.refresh()
        XCTAssertTrue(store.serverPower.ready)
        try await DesktopSnapshotRenderer.render(
            DesktopSetupChecklist(loadStatus: false).environment(store),
            name: "mac-server-setup-laptop-ready", size: CGSize(width: 900, height: 720)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Keep the lid open", in: view))
        }
    }
}
