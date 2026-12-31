// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of the page that compares a device's code, and of what follows a refusal.
@MainActor
final class DesktopGalleryDeviceRequestTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    private static let list = "GET /admin/cloud-pairing/requests"

    private static func request(_ more: String = "", kind: String = "ios", name: String = "Maya’s phone", code: String = "4821-1937") -> String {
        #"""
        {"requestId":"device-1","kind":"\#(kind)","name":"\#(name)","status":"pending","verificationCode":"\#(code)",
         "createdAt":\#(Access.millis(-70)),"expiresAt":\#(Access.millis(530))\#(more)}
        """#
    }

    /// Opens a waiting device's page from its card on the Devices page.
    private func photograph(
        _ name: String, _ asked: String? = nil, answers: Access.Answers = [:],
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void = { _, _ in }
    ) async throws {
        let request = asked ?? Self.request()
        let known = [
            Self.list: PortalFixture.Reply.json(#"{"items":[\#(request)]}"#),
            "GET /admin/devices": DesktopGalleryDevicesTests.roster(DesktopGalleryDevicesTests.desk),
        ]
        try await Access.photograph("devices-" + name, known.merging(answers) { $1 }, at: .devices) { store in
            try store.approvals.apply(deviceRequests: [Access.decode(GatewayPairingApprovalRequest.self, request)])
        } prepare: { page, library in
            try await page.press("approval-device-device-1")
            try await page.shows(id: "device-code")
            try await prepare(page, library)
        }
    }

    func testComparingTheCode() async throws {
        try await photograph("compare", Self.request(#","signIn":"passkey","canTrustSignIn":true,"rememberByDefault":true"#)) { page, _ in
            try await page.shows("4821-1937", in: "device-code")
            try await page.shows("signed in with a passkey")
            try await page.shows(id: "device-remember")
        }
    }

    func testADeviceThatNeedsASecondLook() async throws {
        let more = #","signIn":"google","signInEmail":"maya.reeves@example.com","canTrustSignIn":true,"otherGoogleAccount":true,"#
            + #""revokedDevice":true,"companion":{"kind":"collector","name":"Studio"}"#
        try await photograph("compare-warnings", Self.request(more, kind: "cli", name: "Studio")) { page, _ in
            try await page.shows(id: "device-removed-before")
            try await page.shows(id: "device-also-collects")
            try await page.shows("This isn’t the Google account you connected with.")
            try await page.hides("Remember this Google account")
        }
    }

    func testAnAnswerThatDoesNotArrive() async throws {
        try await photograph("compare-failed") { page, library in
            library.answer("POST /admin/cloud-pairing/decision", .status(500))
            try await page.press("device-request-approve")
            try await page.shows("Maya’s phone could not be answered. Try again.")
        }
        try await photograph("compare-offline") { page, library in
            library.answer("POST /admin/cloud-pairing/decision", .unreachable)
            try await page.press("device-request-approve")
            try await page.shows("Your library can’t be reached right now.")
        }
    }

    func testACodeThatChangedIsNeverApproved() async throws {
        try await photograph("compare-changed") { page, library in
            try library.store.approvals.apply(
                deviceRequests: [Access.decode(GatewayPairingApprovalRequest.self, Self.request(code: "7360-5542"))]
            )
            try await page.press("device-request-approve")
            try await page.shows("This request changed while you were reading it.")
            try await page.shows("7360-5542", in: "device-code")
            XCTAssertFalse(library.wasAsked("POST /admin/cloud-pairing/decision"))
        }
    }

    func testARequestThatIsGone() async throws {
        try await photograph("request-gone") { page, library in
            library.store.approvals.apply(deviceRequests: [])
            try await page.shows(id: "request-gone")
        }
    }

    // MARK: Over Tailscale

    private static let computer = #"""
    {"id":"join-1","name":"Studio","machine":"studio-mac","os":"macOS","login":"maya.reeves@example.com",
     "requestedAt":"\#(Date(timeIntervalSinceNow: -60).ISO8601Format())","expiresAt":"\#(Date(timeIntervalSinceNow: 540).ISO8601Format())"}
    """#

    private func joining(
        _ name: String, prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void = { _, _ in }
    ) async throws {
        let known = [
            "GET /admin/tailscale/join-requests": PortalFixture.Reply.json(#"{"requests":[\#(Self.computer)]}"#),
            "GET /admin/devices": DesktopGalleryDevicesTests.roster(DesktopGalleryDevicesTests.desk),
        ]
        try await Access.photograph("devices-join-" + name, known, at: .devices) { store in
            store.approvals.features.tailscale = true
            try store.approvals.apply(joinRequests: [Access.decode(DesktopTailscaleJoinRequest.self, Self.computer)])
        } prepare: { page, library in
            try await page.press("tailscale-join-join-1")
            try await page.shows("studio-mac (macOS)")
            try await prepare(page, library)
        }
    }

    func testAComputerThatAsksOverTailscale() async throws {
        try await joining("details") { page, _ in
            try await page.shows(id: "tailscale-join-approve")
        }
        try await joining("failed") { page, library in
            library.answer("POST /admin/tailscale/join-requests/join-1/decision", .status(500))
            try await page.press("tailscale-join-deny")
            try await page.shows(id: "decision-failure")
        }
        try await joining("gone") { page, library in
            library.store.approvals.apply(joinRequests: [])
            try await page.shows(id: "request-gone")
        }
    }

    // MARK: After a refusal

    private func refused(
        _ name: String, prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void = { _, _ in }
    ) async throws {
        let answers: Access.Answers = ["POST /admin/cloud-pairing/decision": .json("{}")]
        try await photograph(name, answers: answers) { page, library in
            library.answer(Self.list, .json(#"{"items":[]}"#))
            try await page.press("device-request-deny")
            try await page.shows("Maya’s phone was not let in")
            try await prepare(page, library)
        }
    }

    func testARefusedDevice() async throws {
        try await refused("refused")
        try await refused("refused-always-ask") { page, library in
            library.answer("PUT /admin/cloud-relay/enrollment", Access.ready)
            try await page.press("ask-always")
            try await page.shows(id: "ask-always-saved")
        }
        try await refused("refused-always-ask-failed") { page, library in
            library.answer("PUT /admin/cloud-relay/enrollment", .status(500))
            try await page.press("ask-always")
            try await page.shows("This could not be changed. Try again in Settings.")
        }
    }
}
