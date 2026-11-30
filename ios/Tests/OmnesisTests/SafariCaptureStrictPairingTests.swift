// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The Safari extension's credential for a strict pairing: it carries the pin
/// and direct addresses the pairing's own transport uses, so the extension
/// reaches the gateway exactly as the app does.
final class SafariCaptureStrictPairingTests: XCTestCase {
    private let baseURL = URL(string: "https://gateway.example.test:17600")!
    private let minted = #"{"deviceId":"device_1","scopes":["write:web"],"token":"omn_web"}"#
    private let leafPin = String(repeating: "a", count: 64)
    private let keyPin = String(repeating: "B", count: 64)
    private let candidates = [GatewayDirectCandidate(address: "10.0.0.2", port: 9443)]

    private func pairing(tlsMode: PairingTlsMode, fingerprint: String?, spkiFingerprint: String?) -> Pairing {
        Pairing(
            url: baseURL,
            token: "omn_broad",
            pairingGeneration: "tok_1",
            accountId: "local",
            deviceId: "device_1",
            gatewayName: "Example gateway",
            scopes: ["admin", "read"],
            fingerprint: fingerprint,
            spkiFingerprint: spkiFingerprint,
            directCandidates: candidates,
            tlsMode: tlsMode
        )
    }

    private func mint(_ pairing: Pairing) async throws -> SafariCaptureCredentials.StoredCredential {
        let store = InMemoryStore()
        try await SafariCaptureCredentialProvisioner(
            pairing: pairing,
            store: store,
            request: SafariScriptedHTTP([(200, minted)]).perform
        ).ensure()
        return try XCTUnwrap(SafariCaptureCredentials.stored(keychain: store))
    }

    func testAKeyPinnedPairingStoresTheKeyPinAndDirectAddresses() async throws {
        let stored = try await mint(pairing(tlsMode: .pinnedKeyStrict, fingerprint: nil, spkiFingerprint: keyPin))
        XCTAssertEqual(stored.tlsMode, "pinned-key-strict")
        XCTAssertEqual(stored.spkiFingerprint, keyPin.lowercased())
        XCTAssertNil(stored.fingerprint)
        XCTAssertEqual(stored.directCandidates, candidates)
        XCTAssertEqual(stored.baseURL, baseURL)
        XCTAssertEqual(stored.directRoute?.candidates, candidates)
    }

    func testAStrictLeafPairingStoresTheLeafPinAndDirectAddresses() async throws {
        let stored = try await mint(pairing(tlsMode: .pinnedLeafStrict, fingerprint: leafPin, spkiFingerprint: nil))
        XCTAssertEqual(stored.tlsMode, "pinned-leaf-strict")
        XCTAssertEqual(stored.fingerprint, leafPin)
        XCTAssertNil(stored.spkiFingerprint)
        XCTAssertEqual(stored.directCandidates, candidates)
        XCTAssertNotNil(stored.baseURL)
        XCTAssertEqual(stored.directRoute?.candidates, candidates)
    }

    func testANonStrictPairingKeepsNoDirectAddresses() async throws {
        let stored = try await mint(pairing(tlsMode: .pinnedLeaf, fingerprint: leafPin, spkiFingerprint: nil))
        XCTAssertNil(stored.directCandidates)
        XCTAssertNil(stored.directRoute)
    }

    func testAKeyPinnedPairingWithoutAValidKeyPinIsRefused() async throws {
        let http = SafariScriptedHTTP([(200, minted)])
        do {
            try await SafariCaptureCredentialProvisioner(
                pairing: pairing(tlsMode: .pinnedKeyStrict, fingerprint: leafPin, spkiFingerprint: "short"),
                store: InMemoryStore(),
                request: http.perform
            ).ensure()
            XCTFail("a key-pinned pairing without its key pin must be refused")
        } catch {
            XCTAssertEqual(error as? SafariCaptureCredentialError, .insecurePairing)
        }
        XCTAssertTrue(http.requests.isEmpty)
    }

    func testAStoredCredentialIsOnlyUsableWithThePinItsModeNeeds() {
        func credential(_ mode: String, fingerprint: String?, spki: String?) -> SafariCaptureCredentials.StoredCredential {
            .init(
                url: baseURL.absoluteString,
                token: "omn_web",
                deviceId: "device_1",
                generation: "tok_1",
                tlsMode: mode,
                fingerprint: fingerprint,
                spkiFingerprint: spki
            )
        }
        XCTAssertNotNil(credential("pinned-key-strict", fingerprint: nil, spki: keyPin).baseURL)
        XCTAssertNil(credential("pinned-key-strict", fingerprint: leafPin, spki: nil).baseURL)
        XCTAssertNotNil(credential("pinned-leaf-strict", fingerprint: leafPin, spki: nil).baseURL)
        XCTAssertNil(credential("pinned-leaf-strict", fingerprint: nil, spki: keyPin).baseURL)
        XCTAssertNil(credential("legacy", fingerprint: leafPin, spki: keyPin).baseURL)
    }

    func testACredentialStoredBeforeStrictModesStillDecodes() throws {
        let old = #"{"url":"https://gateway.example.test:17600","token":"omn_web","deviceId":"device_1","#
            + #""generation":"tok_1","tlsMode":"pinned-leaf","fingerprint":"\#(leafPin)"}"#
        let decoded = try JSONDecoder().decode(SafariCaptureCredentials.StoredCredential.self, from: Data(old.utf8))
        XCTAssertNil(decoded.spkiFingerprint)
        XCTAssertNil(decoded.directCandidates)
        XCTAssertNotNil(decoded.baseURL)
    }
}
