// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A gateway that asks for a passkey step-up before issuing the Safari
/// extension's credential: the refusal is kept so Settings can say why
/// Safari capture has not started, and the next success clears it.
@MainActor
final class SafariCaptureStepUpRefusalTests: XCTestCase {
    private let minted = #"{"deviceId":"device_1","scopes":["write:web"],"token":"omn_web"}"#
    private let stepUpRequired = #"{"code":"STEP_UP_REQUIRED","error":"Confirm it's you"}"#
    private let stepUpUnavailable = #"{"code":"STEP_UP_UNAVAILABLE","error":"Security lock"}"#

    private func pairing(generation: String = "tok_1") -> Pairing {
        Pairing(
            url: URL(string: "https://gateway.example.test:17600")!,
            token: "omn_broad",
            pairingGeneration: generation,
            accountId: "local",
            deviceId: "device_1",
            gatewayName: "Example gateway",
            scopes: ["admin", "read"],
            fingerprint: String(repeating: "a", count: 64),
            tlsMode: .pinnedLeaf
        )
    }

    func testAStepUpRefusalIsKeptAndTheNextSuccessClearsIt() async throws {
        let store = InMemoryStore()
        let http = SafariScriptedHTTP([(428, stepUpRequired), (200, minted)])
        let sync = SafariCaptureCredentialSync(store: store, request: http.perform)

        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.refusal, .required)
        XCTAssertNil(try SafariCaptureCredentials.stored(keychain: store))

        await sync.configure(pairing: pairing(generation: "tok_2"))?.value
        XCTAssertNil(sync.refusal)
        XCTAssertEqual(try SafariCaptureCredentials.stored(keychain: store)?.token, "omn_web")
    }

    func testASecurityLockIsKeptAsItsOwnRefusal() async {
        let sync = SafariCaptureCredentialSync(
            store: InMemoryStore(),
            request: SafariScriptedHTTP([(403, stepUpUnavailable)]).perform
        )
        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.refusal, .unavailable)
    }

    func testAnyOtherFailureIsNotAStepUpRefusal() async {
        let sync = SafariCaptureCredentialSync(
            store: InMemoryStore(),
            request: SafariScriptedHTTP([(500, #"{"code":"INTERNAL","error":"boom"}"#)]).perform
        )
        await sync.configure(pairing: pairing())?.value
        XCTAssertNil(sync.refusal)
    }

    func testUnpairingForgetsTheRefusal() async {
        let sync = SafariCaptureCredentialSync(
            store: InMemoryStore(),
            request: SafariScriptedHTTP([(428, stepUpRequired)]).perform
        )
        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.refusal, .required)
        sync.clear()
        XCTAssertNil(sync.refusal)
    }
}
