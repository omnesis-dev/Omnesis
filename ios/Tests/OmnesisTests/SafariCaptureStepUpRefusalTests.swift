// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// When the Safari extension's credential cannot be issued: a gateway too old
/// to keep the token web-only is never asked for it, and a gateway that asks
/// for a passkey step-up has its refusal kept so Settings can say why. The
/// next success clears either.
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

    private func sync(_ answers: [(Int, String)], supported: Bool = true) -> (SafariCaptureCredentialSync, SafariScriptedHTTP) {
        let http = SafariScriptedHTTP(answers)
        return (SafariCaptureCredentialSync(store: InMemoryStore(), request: http.perform) { _ in supported }, http)
    }

    func testAStepUpRefusalIsKeptAndTheNextSuccessClearsIt() async throws {
        let store = InMemoryStore()
        let http = SafariScriptedHTTP([(428, stepUpRequired), (200, minted)])
        let sync = SafariCaptureCredentialSync(store: store, request: http.perform) { _ in true }

        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.block, .stepUp(.required))
        XCTAssertNil(try SafariCaptureCredentials.stored(keychain: store))

        await sync.configure(pairing: pairing(generation: "tok_2"))?.value
        XCTAssertNil(sync.block)
        XCTAssertEqual(try SafariCaptureCredentials.stored(keychain: store)?.token, "omn_web")
    }

    func testASecurityLockIsKeptAsItsOwnRefusal() async {
        let (sync, _) = sync([(403, stepUpUnavailable)])
        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.block, .stepUp(.unavailable))
    }

    func testAnyOtherFailureIsNotABlock() async {
        let (sync, _) = sync([(500, #"{"code":"INTERNAL","error":"boom"}"#)])
        await sync.configure(pairing: pairing())?.value
        XCTAssertNil(sync.block)
    }

    func testUnpairingForgetsTheBlock() async {
        let (sync, _) = sync([(428, stepUpRequired)])
        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.block, .stepUp(.required))
        sync.clear()
        XCTAssertNil(sync.block)
    }

    func testAGatewayWithoutPhoneWebCaptureIsNeverAskedForTheToken() async {
        let (sync, http) = sync([(200, minted)], supported: false)
        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.block, .gatewayUpdateNeeded)
        XCTAssertTrue(http.requests.isEmpty, "no token is minted on a gateway that would widen it")
    }

    func testTheGatewaysHealthSaysWhetherItSupportsPhoneWebCapture() async throws {
        let current = #"{"status":"ok","capabilities":{"phoneWebCapture":{"min":1,"max":1}}}"#
        let older = #"{"status":"ok","capabilities":{"taskConversations":{"min":1,"max":1}}}"#
        let newer = #"{"status":"ok","capabilities":{"phoneWebCapture":{"min":2,"max":3}}}"#
        for (body, expected) in [(current, true), (older, false), (newer, false), (#"{"status":"ok"}"#, false)] {
            let http = SafariScriptedHTTP([(200, body)])
            let supported = try await SafariCaptureCredentialSync.gatewaySupportsPhoneWebCapture(
                pairing(),
                request: http.perform
            )
            XCTAssertEqual(supported, expected, body)
            XCTAssertEqual(http.requests.first?.url?.path, "/health")
        }
    }

    func testAnUnreachableGatewayIsNotTakenForAnOldOne() async {
        let http = SafariScriptedHTTP([(502, "")])
        do {
            _ = try await SafariCaptureCredentialSync.gatewaySupportsPhoneWebCapture(pairing(), request: http.perform)
            XCTFail("an error answer must not read as an old gateway")
        } catch {}
    }
}
