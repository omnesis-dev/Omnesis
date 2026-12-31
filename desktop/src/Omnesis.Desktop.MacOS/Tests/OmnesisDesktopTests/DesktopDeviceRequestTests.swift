// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopDeviceRequestTests: XCTestCase {
    private func request(_ more: String = "") throws -> GatewayPairingApprovalRequest {
        let json = #"{"requestId":"d1","kind":"ios","name":"Maya’s phone","status":"pending","verificationCode":"4821-1937","expiresAt":1\#(more)}"#
        return try JSONDecoder().decode(GatewayPairingApprovalRequest.self, from: Data(json.utf8))
    }

    func testTheCardSaysEverythingThatDeservesASecondLook() throws {
        XCTAssertEqual(
            try DesktopDeviceRequestCopy.card(request()), "Approve only if you are setting it up now and it shows 4821-1937."
        )
        let card = try DesktopDeviceRequestCopy.card(
            request(#","revokedDevice":true,"otherGoogleAccount":true,"companion":{"kind":"collector","name":"Studio"}"#)
        )
        for words in [
            "4821-1937",
            PairingApprovalPresentation.alsoCollects,
            "You removed this device before.",
            "This isn’t the Google account you connected with.",
        ] {
            XCTAssertTrue(card.contains(words), words)
        }
    }

    func testTheSubtitleSaysOnlyWhatIsKnown() throws {
        XCTAssertEqual(try DesktopDeviceRequestCopy.subtitle(request()), "iPhone app", "An older library sends no more")
        let google = try request(#","signIn":"google","signInEmail":"maya@example.com""#)
        XCTAssertEqual(DesktopDeviceRequestCopy.subtitle(google), "iPhone app · signed in with Google · maya@example.com")
    }

    func testASignInIsOfferedToRememberOnlyWhereItCanBe() throws {
        XCTAssertNil(try DesktopDeviceRequestCopy.remember(request(#","signIn":"passkey""#)))
        XCTAssertNotNil(try DesktopDeviceRequestCopy.remember(request(#","signIn":"passkey","canTrustSignIn":true"#)))
        XCTAssertNil(
            try DesktopDeviceRequestCopy.remember(request(#","signIn":"google","canTrustSignIn":true,"otherGoogleAccount":true"#)),
            "Another Google account is never remembered"
        )
    }

    /// Answers one device of an invented library, and returns what was sent.
    private func sent(approve: Bool, trust: Bool) async throws -> [String: Any] {
        let fixture = try PortalFixture { request in
            request.httpMethod == "POST" ? .json("{}") : .json(#"{"items":[]}"#)
        }
        defer { fixture.cleanup() }
        let center = DesktopApprovalCenter()
        center.notifier = RecordingApprovalNotifier()
        let decision = try await center.decideDevice(
            request(), approve: approve, trustSignIn: trust, context: DesktopAPIContext(api: fixture.api, id: 1)
        )
        XCTAssertEqual(decision, .done)
        let post = try XCTUnwrap(fixture.requests.first { $0.httpMethod == "POST" })
        XCTAssertEqual(post.url?.path, "/admin/cloud-pairing/decision")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(post.httpBody)) as? [String: Any])
    }

    func testRememberingTheSignInIsSentOnlyWhenChosen() async throws {
        let trusting = try await sent(approve: true, trust: true)
        XCTAssertEqual(trusting["trustSignIn"] as? Bool, true)
        let plain = try await sent(approve: true, trust: false)
        XCTAssertNotEqual(plain["trustSignIn"] as? Bool, true)
    }
}
