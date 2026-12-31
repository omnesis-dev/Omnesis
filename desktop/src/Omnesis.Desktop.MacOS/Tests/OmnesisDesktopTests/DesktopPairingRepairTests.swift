// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopPairingRepairTests: XCTestCase {
    private let repair: [String: Any] = [
        "phase": "error", "mode": "joined", "pairingRepairRequired": true,
        "message": "Sign in again to reconnect this Mac to your library.",
    ]

    func testRevokedConnectionOffersOneSignInActionAndDispatchesExplicitExistingIntent() async throws {
        try await withRuntime { fixture in
            try fixture.publish(["event": "state", "state": self.repair])
            XCTAssertEqual(fixture.store.failure, fixture.store.state.message, "Exercise the real error-state projection, including its generic failure")
            XCTAssertFalse(fixture.store.state.canOpenLibrary)
            XCTAssertNil(fixture.store.api)
            try await self.render(fixture.store, "pairing-repair") { host in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Reconnect this Mac", in: host))
                let button = try DesktopAccessibilityDriver.element("pairing-repair-sign-in", in: host)
                XCTAssertTrue(button.hasAccessibleName("Sign In Again"))
                XCTAssertTrue(button.isAccessibilityEnabled())
                let elements = try DesktopAccessibilityDriver.elements(in: host)
                for unwanted in ["runtime-error", "onboarding-error-explanation", "onboarding-error-retry"] {
                    XCTAssertFalse(elements.contains { $0.accessibilityIdentifier() == unwanted }, "The repair must not duplicate generic error presentation")
                }
            }
            XCTAssertTrue(try fixture.requests().isEmpty, "Rendering the repair never starts sign-in")
            var pressed = false
            try await self.render(fixture.store, "pairing-repair-dispatch") { host in
                let button = try DesktopAccessibilityDriver.element("pairing-repair-sign-in", in: host)
                if !pressed {
                    XCTAssertTrue(button.accessibilityPerformPress(), "Dispatch through the actual mounted native control")
                    pressed = true
                } else {
                    XCTAssertFalse(button.isAccessibilityEnabled(), "A pending sign-in cannot be submitted twice")
                }
            }
            let request = try await fixture.request("connect")
            let params = try XCTUnwrap(request["params"] as? [String: Any])
            XCTAssertEqual(params["intent"] as? String, "existing")
            XCTAssertEqual(params.count, 1)
            XCTAssertEqual(try fixture.requests().filter { $0["command"] as? String == "connect" }.count, 1)
            try fixture.reply(to: request, result: self.repair)
            XCTAssertNil(fixture.store.accountProgress, "The refusal alone cannot fabricate an enrollment session")
        }
    }

    func testAutomaticReconnectAndStatusKeepTheirNoninteractiveIntent() async throws {
        try await withRuntime { fixture in
            try fixture.publish(["event": "state", "state": self.repair])
            for index in 0 ..< 3 {
                for name in ["connect", "status"] {
                    XCTAssertTrue(fixture.store.commandAutomatically(name))
                    let request = try await fixture.request(name, index: index)
                    let params = request["params"] as? [String: Any] ?? [:]
                    XCTAssertNil(params["intent"], "Only a person's Sign In Again action supplies existing intent")
                    XCTAssertTrue(params.isEmpty)
                    try fixture.reply(to: request, result: self.repair)
                    XCTAssertTrue(fixture.store.state.needsPairingRepair)
                    XCTAssertFalse(fixture.store.state.canOpenLibrary)
                    XCTAssertNil(fixture.store.api)
                    XCTAssertNil(fixture.store.accountProgress)
                    XCTAssertNil(fixture.store.interaction)
                }
            }
            XCTAssertEqual(try fixture.requests().count, 6, "Replies do not recursively submit another sign-in")
        }
    }

    func testARefusedSignInSaysWhyBesideTheButtonThatTriesAgain() async throws {
        let reason = "This account has no library called Studio."
        try await withRuntime { fixture in
            try fixture.publish(["event": "state", "state": self.repair])
            fixture.store.command("connect", params: ["intent": .string("existing")])
            let request = try await fixture.request("connect")
            try fixture.publish([
                "id": XCTUnwrap(request["id"] as? String), "ok": false, "error": ["code": "ACCOUNT_REFUSED", "message": reason],
            ])
            try await self.waits { fixture.store.failure == reason }
            try await self.render(fixture.store, "pairing-repair-refused") { host in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(reason, in: host))
                XCTAssertTrue(try DesktopAccessibilityDriver.element("pairing-repair-sign-in", in: host).isAccessibilityEnabled())
            }
        }
    }

    private func waits(_ ready: () -> Bool) async throws {
        let limit = ContinuousClock.now + .seconds(5)
        while !ready() {
            guard ContinuousClock.now < limit else { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    func testAnIndependentRuntimeFailureKeepsItsExistingRecovery() async throws {
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.state = try JSONDecoder().decode(DesktopState.self, from: JSONSerialization.data(withJSONObject: repair))
        let failure = "Omnesis lost its background connection. Your library stays on disk."
        store.failure = failure
        try await render(store, "pairing-repair-runtime-failure") { host in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains(failure, in: host))
            let retry = try DesktopAccessibilityDriver.element("runtime-error-retry", in: host)
            XCTAssertTrue(retry.hasAccessibleName("Try Again"))
            XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: host).contains { $0.accessibilityIdentifier() == "pairing-repair-sign-in" })
        }
    }

    func testAnOrdinaryJoinedErrorDoesNotOfferAccountEnrollment() async throws {
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.state = DesktopState(phase: .error, mode: "joined", message: "Your library could not be reached. Try again.")
        store.failure = store.state.message
        try await render(store, "pairing-repair-unrelated-error") { host in
            XCTAssertTrue(try DesktopAccessibilityDriver.element("onboarding-error-retry", in: host).hasAccessibleName("Try Again"))
            XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: host).contains { $0.accessibilityIdentifier() == "pairing-repair-sign-in" })
        }
    }

    private func render(_ store: DesktopStore, _ name: String, validate: @escaping (NSView) throws -> Void) async throws {
        try await DesktopSnapshotRenderer.render(
            DesktopOnboardingView().environment(store), name: name, size: CGSize(width: 860, height: 600), validate: validate
        )
    }

    private func withRuntime(_ body: @MainActor (UpdateStepRuntimeFixture) async throws -> Void) async throws {
        let fixture = try UpdateStepRuntimeFixture()
        var failure: Error?
        do {
            try await fixture.bridge.start()
            try await body(fixture)
        } catch { failure = error }
        try await fixture.bridge.disconnectAndJoin()
        try FileManager.default.removeItem(at: fixture.root)
        if let failure { throw failure }
    }
}
