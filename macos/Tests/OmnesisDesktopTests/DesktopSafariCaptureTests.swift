// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The credential each kind of library connection calls for, and the optional Safari guide in each
/// state it can be in, in Light and Dark.
@MainActor
final class DesktopSafariCaptureTests: XCTestCase {
    private let size = CGSize(width: 1080, height: 740)
    private let deviceId = "00000000-0000-4000-8000-0000000000b2"
    private let pin = String(repeating: "c", count: 64)

    private func connection(_ json: String) throws -> DesktopConnection {
        try JSONDecoder().decode(DesktopConnection.self, from: Data(json.utf8))
    }

    // MARK: - Credential plan

    func testAHomeLibraryIsReachedAtItsOwnAddressPinnedToItsCertificate() throws {
        let home = try connection(#"""
        {"url":"https://localhost:18601","token":"fictional-app-token","deviceId":"\#(deviceId)",
         "certificatePEM":"-----BEGIN CERTIFICATE-----\nZmljdGlvbmFsLWNlcnRpZmljYXRl\n-----END CERTIFICATE-----"}
        """#)
        let plan = DesktopSafariCredentialPlan(connection: home, deviceId: deviceId)
        XCTAssertEqual(plan.url, "https://localhost:18601")
        XCTAssertEqual(plan.tlsMode, .pinnedLeaf)
        XCTAssertEqual(plan.fingerprint, DesktopSafariCredentialPlan.fingerprint(pem: home.certificatePEM!))
        XCTAssertEqual(plan.fingerprint?.count, 64)
        let credential = try XCTUnwrap(plan.credential(token: "fictional-web-token"))
        XCTAssertNotNil(credential.baseURL)
        XCTAssertEqual(credential.deviceId, deviceId)
    }

    func testAJoinedLibraryIsReachedAtItsOwnAddressNotThroughTheAppsRelay() throws {
        let joined = try connection(#"""
        {"url":"https://127.0.0.1:51234","token":"fictional-app-token","deviceId":"\#(deviceId)",
         "capture":{"url":"https://library.example.com:7600","fingerprint":"\#(pin)",
                    "spkiFingerprint":"\#(String(repeating: "d", count: 64))",
                    "directCandidates":[{"address":"192.0.2.10","port":7600}]}}
        """#)
        let plan = DesktopSafariCredentialPlan(connection: joined, deviceId: deviceId)
        XCTAssertEqual(plan.url, "https://library.example.com:7600")
        XCTAssertEqual(plan.tlsMode, .pinnedKeyStrict)
        XCTAssertNil(plan.fingerprint)
        XCTAssertEqual(plan.directCandidates?.first?.address, "192.0.2.10")
        XCTAssertNotNil(plan.credential(token: "fictional-web-token")?.baseURL)

        // A library that only pins its certificate, as a library that is not a desktop app may.
        let leafOnly = try connection(#"""
        {"url":"https://127.0.0.1:51234","token":"fictional-app-token","deviceId":"\#(deviceId)",
         "capture":{"url":"https://library.example.org","fingerprint":"\#(pin)"}}
        """#)
        let leafPlan = DesktopSafariCredentialPlan(connection: leafOnly, deviceId: deviceId)
        XCTAssertEqual(leafPlan.tlsMode, .pinnedLeaf)
        XCTAssertEqual(leafPlan.fingerprint, pin)
        XCTAssertNotNil(leafPlan.credential(token: "fictional-web-token")?.baseURL)
    }

    func testAHeldCredentialIsKeptOnlyWhileItMatchesThisConnectionAndWasNotRefused() throws {
        let joined = try connection(#"""
        {"url":"https://127.0.0.1:51234","token":"fictional-app-token","deviceId":"\#(deviceId)",
         "capture":{"url":"https://library.example.org","fingerprint":"\#(pin)"}}
        """#)
        let plan = DesktopSafariCredentialPlan(connection: joined, deviceId: deviceId)
        let held: [String: Any] = [
            "deviceId": deviceId, "generation": plan.generation, "url": plan.url,
            "tlsMode": plan.tlsMode.rawValue, "fingerprint": pin, "rejected": false,
        ]
        XCTAssertTrue(plan.isCurrent(held))
        var refused = held
        refused["rejected"] = true
        XCTAssertFalse(plan.isCurrent(refused))
        var other = held
        other["deviceId"] = "another-device"
        XCTAssertFalse(plan.isCurrent(other))

        // Connecting again issues a new app token, so the next credential is a new one.
        let again = try connection(#"""
        {"url":"https://127.0.0.1:51234","token":"fictional-new-token","deviceId":"\#(deviceId)",
         "capture":{"url":"https://library.example.org","fingerprint":"\#(pin)"}}
        """#)
        XCTAssertFalse(DesktopSafariCredentialPlan(connection: again, deviceId: deviceId).isCurrent(held))
    }

    func testARenewedCertificateOnThisMacIsRepinnedWithoutANewToken() throws {
        func home(_ certificate: String) throws -> DesktopConnection {
            try connection(#"""
            {"url":"https://localhost:18601","token":"fictional-app-token","deviceId":"\#(deviceId)",
             "certificatePEM":"-----BEGIN CERTIFICATE-----\n\#(certificate)\n-----END CERTIFICATE-----"}
            """#)
        }
        let before = DesktopSafariCredentialPlan(connection: try home("ZmljdGlvbmFsLWZpcnN0"), deviceId: deviceId)
        let after = DesktopSafariCredentialPlan(connection: try home("ZmljdGlvbmFsLXJlbmV3ZWQ="), deviceId: deviceId)
        XCTAssertEqual(before.generation, after.generation, "renewal keeps the app's connection")
        XCTAssertNotEqual(before.fingerprint, after.fingerprint)
        let first = try XCTUnwrap(before.fingerprint)
        let held: [String: Any] = [
            "deviceId": deviceId, "generation": before.generation, "url": before.url,
            "tlsMode": before.tlsMode.rawValue, "fingerprint": first, "rejected": false,
        ]
        XCTAssertEqual(before.step(from: held), .current)
        XCTAssertEqual(after.step(from: held), .repin)
        XCTAssertEqual(after.repinFields["fingerprint"] as? String, after.fingerprint)
        XCTAssertEqual(after.repinFields["generation"] as? String, before.generation)
        XCTAssertEqual(after.repinFields["url"] as? String, "https://localhost:18601")
        XCTAssertEqual(after.repinFields["deviceId"] as? String, deviceId)
        var repinned = held
        repinned["fingerprint"] = after.fingerprint
        XCTAssertEqual(after.step(from: repinned), .current)

        // Anything but the pin differing calls for a new credential, as does none at all.
        XCTAssertEqual(after.step(from: nil), .mint)
        let others: [(String, Any)] = [
            ("rejected", true), ("deviceId", "another-device"), ("generation", "another"), ("url", "https://localhost:1"),
        ]
        for (key, value) in others {
            var other = held
            other[key] = value
            XCTAssertEqual(after.step(from: other), .mint, key)
        }
        var keyPinned = held
        keyPinned["tlsMode"] = PairingTlsMode.pinnedKeyStrict.rawValue
        keyPinned["spkiFingerprint"] = String(repeating: "d", count: 64)
        XCTAssertEqual(after.step(from: keyPinned), .mint)
    }

    func testALibraryPinnedByItsKeyIsNeverRepinned() throws {
        let joined = try connection(#"""
        {"url":"https://127.0.0.1:51234","token":"fictional-app-token","deviceId":"\#(deviceId)",
         "capture":{"url":"https://library.example.com:7600","fingerprint":"\#(pin)",
                    "spkiFingerprint":"\#(String(repeating: "d", count: 64))"}}
        """#)
        let plan = DesktopSafariCredentialPlan(connection: joined, deviceId: deviceId)
        let held: [String: Any] = [
            "deviceId": deviceId, "generation": plan.generation, "url": plan.url,
            "tlsMode": plan.tlsMode.rawValue, "spkiFingerprint": String(repeating: "e", count: 64), "rejected": false,
        ]
        XCTAssertEqual(plan.step(from: held), .mint)
    }

    // MARK: - Capture agent

    func testTheCaptureAgentIsRegisteredOnceAndAskedForApprovalWhenTurnedOff() {
        final class Launchd: @unchecked Sendable {
            var status = DesktopSafariCaptureAgent.Status.notRegistered
            var registrations = 0
            var removals = 0
        }
        let launchd = Launchd()
        let agent = DesktopSafariCaptureAgent(
            read: { launchd.status },
            register: {
                launchd.registrations += 1
                launchd.status = .enabled
            },
            unregister: {
                launchd.removals += 1
                launchd.status = .notRegistered
            }
        )
        XCTAssertNil(agent.blocked)
        XCTAssertNil(agent.blocked)
        XCTAssertEqual(launchd.registrations, 1, "an enabled agent is not registered again")

        launchd.status = .approvalRequired
        XCTAssertEqual(agent.blocked, .needsApproval)
        XCTAssertEqual(launchd.registrations, 1, "the person's choice in Login Items is never overridden")
        launchd.status = .unavailable
        XCTAssertEqual(agent.blocked, .unavailable)

        // A registration launchd refuses leaves capture unavailable rather than pretending.
        let refusing = DesktopSafariCaptureAgent(read: { .notRegistered }, register: { throw CocoaError(.featureUnsupported) }, unregister: {})
        XCTAssertEqual(refusing.blocked, .unavailable)
    }

    // MARK: - Progress

    func testStepsTickOffInOrderAndSkippingIsNeverAProblem() {
        var progress = DesktopSafariCaptureProgress(extensionState: .off)
        XCTAssertEqual(progress.current, .openSettings)
        progress.openedSettings = true
        XCTAssertEqual(progress.current, .enable)
        XCTAssertTrue(progress.isDone(.openSettings))
        progress.extensionState = .on
        XCTAssertEqual(progress.current, .allowWebsites)
        XCTAssertEqual(progress.detail, "Allow Omnesis on websites in Safari to finish.")
        progress.pageSeen = true
        XCTAssertNil(progress.current)
        XCTAssertTrue(progress.isOn)

        let skipped = DesktopSafariCaptureProgress(extensionState: .off, skipped: true)
        XCTAssertFalse(skipped.isOn)
        XCTAssertEqual(skipped.detail, "Optional. Turn it on any time.")
    }

    // MARK: - Renders

    private func guide(_ progress: DesktopSafariCaptureProgress, name: String, expect: [String], absent: [String] = []) async throws {
        let capture = DesktopSafariCapture(preview: progress)
        let page = DesktopSafariCaptureGuide(capture: capture, observe: false)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { page }.environment(DesktopStore.preview()), name: "safari-capture-" + name, size: size
        ) { hosting in
            for text in expect {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(text, in: hosting), "\(name) shows \(text)")
            }
            for text in absent + ["Check again", "Refresh", "gateway", "token", "extension identifier"] {
                XCTAssertFalse(try DesktopAccessibilityDriver.contains(text, in: hosting), "\(name) must not show \(text)")
            }
        }
    }

    func testGuideNotStarted() async throws {
        try await guide(
            DesktopSafariCaptureProgress(extensionState: .off),
            name: "not-started",
            expect: ["Capture pages you read in Safari", "Open Safari Settings", "Not now"],
            absent: ["Tick Omnesis", "Allow Omnesis on websites"]
        )
    }

    func testGuideAfterOpeningSettings() async throws {
        try await guide(
            DesktopSafariCaptureProgress(extensionState: .off, openedSettings: true),
            name: "tick",
            expect: ["Tick Omnesis", "Not now"],
            absent: ["Allow Omnesis on websites"]
        )
    }

    func testGuideWithTheExtensionTicked() async throws {
        try await guide(
            DesktopSafariCaptureProgress(extensionState: .on, credential: .ready),
            name: "enabled",
            expect: ["Allow Omnesis on websites", "Always Allow on Every Website"]
        )
    }

    func testGuideDone() async throws {
        try await guide(
            DesktopSafariCaptureProgress(extensionState: .on, pageSeen: true, credential: .ready),
            name: "on",
            expect: ["Safari capture is on"],
            absent: ["Not now", "Open Safari Settings"]
        )
    }

    func testGuideAfterSkipping() async throws {
        try await guide(
            DesktopSafariCaptureProgress(extensionState: .off, skipped: true),
            name: "skipped",
            expect: ["Open Safari Settings"],
            absent: ["Not now"]
        )
    }

    func testGuideUnavailable() async throws {
        try await guide(
            DesktopSafariCaptureProgress(extensionState: .unavailable),
            name: "unavailable",
            expect: ["Safari capture isn’t available here"],
            absent: ["Open Safari Settings"]
        )
    }

    func testGuideAskingForThePasskey() async throws {
        try await guide(
            DesktopSafariCaptureProgress(extensionState: .on, credential: .needsPasskey),
            name: "passkey",
            expect: ["Confirm it’s you", "Confirm"]
        )
    }

    func testGuideAskingToAllowTheCaptureAgentInTheBackground() async throws {
        try await guide(
            DesktopSafariCaptureProgress(extensionState: .on, credential: .needsApproval),
            name: "background-approval",
            expect: ["Allow Omnesis in the background", "Open Login Items"]
        )
    }

    func testTilesInEachState() async throws {
        let states: [(String, DesktopSafariCaptureProgress, String)] = [
            ("off", DesktopSafariCaptureProgress(extensionState: .off), "Keep the pages you read in Safari."),
            ("skipped", DesktopSafariCaptureProgress(extensionState: .off, skipped: true), "Optional. Turn it on any time."),
            ("almost", DesktopSafariCaptureProgress(extensionState: .on), "Allow Omnesis on websites in Safari to finish."),
            ("on", DesktopSafariCaptureProgress(extensionState: .on, pageSeen: true), "On"),
            ("unavailable", DesktopSafariCaptureProgress(extensionState: .unavailable), "This copy of Omnesis can’t add an extension to Safari."),
        ]
        let grid = VStack(alignment: .leading, spacing: 16) {
            ForEach(states, id: \.0) { _, progress, _ in
                DesktopSafariCaptureTile(capture: DesktopSafariCapture(preview: progress)) {}
                    .frame(width: 320)
            }
        }.padding(24).environment(DesktopStore.preview())
        try await DesktopSnapshotRenderer.render(grid, name: "safari-capture-tiles", size: CGSize(width: 520, height: 640)) { hosting in
            for (_, _, detail) in states {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(detail, in: hosting), detail)
            }
        }
    }
}
