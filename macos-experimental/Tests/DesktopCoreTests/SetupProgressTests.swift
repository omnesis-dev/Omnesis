// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import XCTest

final class SetupProgressTests: XCTestCase {
    private func interaction(_ fields: [String: Any]) throws -> RuntimeInteraction {
        var object: [String: Any] = ["id": "setup-1", "kind": "setupProgress"]
        object.merge(fields) { $1 }
        return try JSONDecoder().decode(RuntimeInteraction.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func states(_ progress: DesktopSetupProgress) -> [String] {
        progress.steps.map { step in
            switch step.state {
            case .done: "✓ " + step.id
            case .current: "→ " + step.id
            case .upcoming: "· " + step.id
            }
        }
    }

    func testAHomeLibraryShowsEveryStageWithOnlyTheRunningOneExplained() throws {
        let all = ["install", "background", "start", "search"]
        let first = try XCTUnwrap(DesktopSetupProgress(interaction(["mode": "home", "steps": all, "step": "install"])))
        XCTAssertEqual(states(first), ["→ install", "· background", "· start", "· search"])
        XCTAssertEqual(first.title, "Setting up your library on this Mac")

        let background = try XCTUnwrap(DesktopSetupProgress(interaction(["mode": "home", "steps": all, "step": "background"])))
        XCTAssertEqual(states(background), ["✓ install", "→ background", "· start", "· search"])
        XCTAssertNil(background.steps[0].detail)
        XCTAssertTrue(try XCTUnwrap(background.steps[1].detail).contains("checks Omnesis’s files"))
        XCTAssertNil(background.steps[2].detail)

        let search = try XCTUnwrap(DesktopSetupProgress(interaction(["mode": "home", "steps": all, "step": "search"])))
        XCTAssertEqual(states(search), ["✓ install", "✓ background", "✓ start", "→ search"])
    }

    func testAJoinedMacNamesItsOwnStages() throws {
        let progress = try XCTUnwrap(DesktopSetupProgress(interaction([
            "mode": "joined", "steps": ["install", "background", "start"], "step": "start",
        ])))
        XCTAssertEqual(states(progress), ["✓ install", "✓ background", "→ start"])
        XCTAssertEqual(progress.steps.last?.title, "Start Omnesis on this Mac")
        XCTAssertEqual(progress.title, "Setting up Omnesis on this Mac")
    }

    func testMalformedProgressIsRefused() throws {
        XCTAssertNil(try DesktopSetupProgress(interaction(["mode": "home", "steps": ["install"], "step": "start"])))
        XCTAssertNil(try DesktopSetupProgress(interaction(["mode": "home", "steps": ["install", "erase"], "step": "install"])))
        XCTAssertNil(try DesktopSetupProgress(interaction(["mode": "home", "steps": ["install", "install"], "step": "install"])))
        XCTAssertNil(try DesktopSetupProgress(interaction(["mode": "elsewhere", "steps": ["install"], "step": "install"])))
        let other = try JSONDecoder().decode(
            RuntimeInteraction.self,
            from: JSONSerialization.data(withJSONObject: ["id": "x", "kind": "accountConnect", "mode": "home", "steps": ["install"], "step": "install"])
        )
        XCTAssertNil(DesktopSetupProgress(other))
    }
}
