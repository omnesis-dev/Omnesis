// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

extension GatewayCapabilities {
    /// A gateway that keeps the Safari token web-only, and offers no step-up page.
    static let webCapture = GatewayCapabilities(phoneWebCapture: GatewayCapabilityRange(min: 1, max: 1))
    /// The same gateway, which also offers its step-up page to apps.
    static let webCaptureAndStepUp = GatewayCapabilities(
        phoneWebCapture: GatewayCapabilityRange(min: 1, max: 1),
        appStepUp: GatewayCapabilityRange(min: 1, max: 1)
    )
}

/// When the Safari extension's credential cannot be issued: a gateway too old
/// to keep the token web-only is never asked for it, and a gateway that asks
/// for a passkey step-up has its refusal kept so Settings can say why, and
/// offer the confirmation where the gateway can run it for the app. The next
/// success clears either.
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

    private func sync(
        _ answers: [(Int, String)],
        capabilities: GatewayCapabilities = .webCapture,
        confirm: GatewayStepUp.Confirm? = nil
    )
        -> (SafariCaptureCredentialSync, SafariScriptedHTTP) {
        let http = SafariScriptedHTTP(answers)
        let sync = SafariCaptureCredentialSync(
            store: InMemoryStore(),
            request: http.perform,
            gatewaySupports: { _ in capabilities },
            confirm: confirm
        )
        return (sync, http)
    }

    func testAStepUpRefusalIsKeptAndTheNextSuccessClearsIt() async throws {
        let store = InMemoryStore()
        let http = SafariScriptedHTTP([(428, stepUpRequired), (200, minted)])
        let sync = SafariCaptureCredentialSync(store: store, request: http.perform) { _ in .webCapture }

        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.block, .stepUp(.required))
        XCTAssertNil(try SafariCaptureCredentials.stored(keychain: store))

        await sync.configure(pairing: pairing(generation: "tok_2"))?.value
        XCTAssertNil(sync.block)
        XCTAssertEqual(try SafariCaptureCredentials.stored(keychain: store)?.token, "omn_web")
    }

    func testASecurityLockIsKeptAsItsOwnRefusal() async {
        let (sync, _) = sync([(403, stepUpUnavailable)], capabilities: .webCaptureAndStepUp, confirm: neverShown)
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
        let (sync, http) = sync([(200, minted)], capabilities: GatewayCapabilities())
        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.block, .gatewayUpdateNeeded)
        XCTAssertTrue(http.requests.isEmpty, "no token is minted on a gateway that would widen it")
    }

    // MARK: - Confirming with a passkey

    /// A browser that must never be shown: a background mint never opens the gateway's page.
    private let neverShown: GatewayStepUp.Confirm = { _, _ in
        XCTFail("the gateway's page was shown without the person asking")
        throw GatewayStepUpError.cancelled
    }

    private let ceremony = String(repeating: "c", count: 43)
    private var opened: String {
        #"{"ceremony":"\#(ceremony)","page":"https://g-1.relay.example.test/portal/step-up#\#(ceremony)","expiresAt":1}"#
    }

    private var stepUpDetail: String {
        let detail = #"{"method":"POST","path":"/admin/tokens","bodySha256":"\#(String(repeating: "0", count: 64))"}"#
        return #"{"code":"STEP_UP_REQUIRED","error":"x","detail":\#(detail)}"#
    }

    private var returned: URL {
        URL(string: "omnesis-step-up://done?ceremony=\(ceremony)")!
    }

    func testAGatewayOfferingItsPageLeavesTheConfirmationForThePersonToStart() async {
        let (sync, http) = sync([(428, stepUpDetail)], capabilities: .webCaptureAndStepUp, confirm: neverShown)
        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.block, .confirmWithPasskey)
        XCTAssertEqual(http.requests.count, 1, "nothing is asked of the gateway beyond the refused mint")
    }

    func testAnOlderGatewayWithoutThePageKeepsTodaysRefusal() async {
        let (sync, _) = sync([(428, stepUpDetail)], capabilities: .webCapture, confirm: neverShown)
        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.block, .stepUp(.required))
        let outcome = await sync.confirmWithPasskey()
        XCTAssertEqual(outcome, .failed, "nothing to confirm on that gateway")
    }

    func testConfirmingRunsTheStepUpAndStoresTheCredential() async throws {
        let store = InMemoryStore()
        let http = SafariScriptedHTTP([
            (428, stepUpDetail),
            (428, stepUpDetail),
            (200, opened),
            (200, #"{"stepUpId":"stepup_1","expiresAt":1}"#),
            (200, minted),
        ])
        let shown = Shown()
        let returnTo = returned
        let sync = SafariCaptureCredentialSync(
            store: store,
            request: http.perform,
            gatewaySupports: { _ in .webCaptureAndStepUp },
            confirm: { page, scheme in
                shown.record(page, scheme)
                return returnTo
            }
        )
        await sync.configure(pairing: pairing())?.value
        XCTAssertEqual(sync.block, .confirmWithPasskey)

        let outcome = await sync.confirmWithPasskey()
        XCTAssertEqual(outcome, .confirmed)
        XCTAssertNil(sync.block)
        XCTAssertEqual(try SafariCaptureCredentials.stored(keychain: store)?.token, "omn_web")
        XCTAssertEqual(shown.pages, ["https://g-1.relay.example.test/portal/step-up#\(ceremony)"])
        XCTAssertEqual(shown.schemes, ["omnesis-step-up"])
        let paths = http.requests.map { $0.url?.path ?? "" }
        XCTAssertEqual(
            paths,
            ["/admin/tokens", "/admin/tokens", "/admin/step-up/page", "/admin/step-up/page/result", "/admin/tokens"]
        )
        XCTAssertEqual(http.requests.last?.value(forHTTPHeaderField: "X-Omnesis-Step-Up"), "stepup_1")
    }

    func testClosingThePageChangesNothingAndCanBeTriedAgain() async throws {
        let store = InMemoryStore()
        let http = SafariScriptedHTTP([(428, stepUpDetail), (428, stepUpDetail), (200, opened)])
        let sync = SafariCaptureCredentialSync(
            store: store,
            request: http.perform,
            gatewaySupports: { _ in .webCaptureAndStepUp },
            confirm: { _, _ in throw GatewayStepUpError.cancelled }
        )
        await sync.configure(pairing: pairing())?.value
        let outcome = await sync.confirmWithPasskey()
        XCTAssertEqual(outcome, .cancelled)
        XCTAssertEqual(sync.block, .confirmWithPasskey)
        XCTAssertNil(try SafariCaptureCredentials.stored(keychain: store))
    }

    func testASecurityLockThatCameOnMeanwhileIsShownAsTheLock() async {
        let (sync, _) = sync(
            [(428, stepUpDetail), (428, stepUpDetail), (403, stepUpUnavailable)],
            capabilities: .webCaptureAndStepUp,
            confirm: neverShown
        )
        await sync.configure(pairing: pairing())?.value
        let outcome = await sync.confirmWithPasskey()
        XCTAssertEqual(outcome, .unavailable)
        XCTAssertEqual(sync.block, .stepUp(.unavailable))
    }

    func testTheGatewaysHealthSaysWhatItSupports() async throws {
        let current = #"{"status":"ok","capabilities":{"phoneWebCapture":{"min":1,"max":1},"appStepUp":{"min":1,"max":1}}}"#
        let older = #"{"status":"ok","capabilities":{"taskConversations":{"min":1,"max":1}}}"#
        let noPage = #"{"status":"ok","capabilities":{"phoneWebCapture":{"min":1,"max":1}}}"#
        let newer = #"{"status":"ok","capabilities":{"phoneWebCapture":{"min":2,"max":3},"appStepUp":{"min":2,"max":2}}}"#
        let cases: [(body: String, supports: [Bool])] = [
            (current, [true, true]),
            (older, [false, false]),
            (noPage, [true, false]),
            (newer, [false, false]),
            (#"{"status":"ok"}"#, [false, false]),
        ]
        for (body, supports) in cases {
            let (webCapture, stepUp) = (supports[0], supports[1])
            let http = SafariScriptedHTTP([(200, body)])
            let capabilities = try await SafariCaptureCredentialSync.gatewayCapabilities(pairing(), request: http.perform)
            XCTAssertEqual(capabilities.supportsPhoneWebCapture, webCapture, body)
            XCTAssertEqual(capabilities.supportsAppStepUp, stepUp, body)
            XCTAssertEqual(http.requests.first?.url?.path, "/health")
        }
    }

    func testAnUnreachableGatewayIsNotTakenForAnOldOne() async {
        let http = SafariScriptedHTTP([(502, "")])
        do {
            _ = try await SafariCaptureCredentialSync.gatewayCapabilities(pairing(), request: http.perform)
            XCTFail("an error answer must not read as an old gateway")
        } catch {}
    }
}

/// The pages a test's sign-in browser was asked to show.
final class Shown: @unchecked Sendable {
    private let lock = NSLock()
    private var shown: [(String, String)] = []

    func record(_ page: URL, _ scheme: String) {
        lock.lock()
        defer { lock.unlock() }
        shown.append((page.absoluteString, scheme))
    }

    var pages: [String] {
        lock.lock()
        defer { lock.unlock() }
        return shown.map(\.0)
    }

    var schemes: [String] {
        lock.lock()
        defer { lock.unlock() }
        return shown.map(\.1)
    }
}
