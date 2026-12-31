// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The commands for a device that scans nothing: each checks it reached this gateway wherever the gateway serves a
/// certificate of its own.
final class PairingCertificatePinTests: XCTestCase {
    private let url = "https://192.0.2.42:7600/"
    private let pin = PairingCertificatePin(fingerprint: "sha256:AA:BB", publicKey: "sha256//Zm9v")
    private let keyless = PairingCertificatePin(fingerprint: "sha256:AA:BB")

    private func steps(_ kind: String, _ pin: PairingCertificatePin?) -> [PairingStep] {
        pairingSteps(kind: kind, gatewayURL: url, pairingCode: "FICTION-2486", pin: pin)
    }

    func testAnAddressDecodesItsPin() throws {
        func pin(_ field: String) throws -> PairingCertificatePin? {
            let json = #"{"gatewayUrl":"https://192.0.2.42:7600","host":"192.0.2.42","label":"Local network","usable":true\#(field)}"#
            return try JSONDecoder().decode(PairingAddressOption.self, from: Data(json.utf8)).certificatePin
        }
        XCTAssertNil(try pin(""))
        XCTAssertEqual(try pin(#","certificatePin":{"fingerprint":"sha256:AA:BB"}"#), keyless)
        XCTAssertEqual(try pin(#","certificatePin":{"fingerprint":"sha256:AA:BB","publicKey":"sha256//Zm9v"}"#), self.pin)
    }

    func testEveryOmnesisCommandCarriesTheFingerprint() {
        XCTAssertEqual(steps("collector", pin).map(\.copy), [
            "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url https://192.0.2.42:7600"
                + " --trust-fingerprint sha256:AA:BB",
            "omnesis pair FICTION-2486 --gateway-url https://192.0.2.42:7600 --save ~/.config/omnesis/collector-token"
                + " --trust-fingerprint sha256:AA:BB",
        ])
        XCTAssertEqual(
            steps("cli", pin).first?.copy,
            "omnesis pair FICTION-2486 --gateway-url https://192.0.2.42:7600 --trust-fingerprint sha256:AA:BB"
        )
        XCTAssertEqual(agentConnectCommands(gatewayURL: url, pairingCode: "FICTION-2486", pin: pin), [
            "omnesis connect openclaw --gateway-url https://192.0.2.42:7600 --code FICTION-2486 --trust-fingerprint sha256:AA:BB",
            "omnesis connect hermes --gateway-url https://192.0.2.42:7600 --code FICTION-2486 --trust-fingerprint sha256:AA:BB",
        ])
        XCTAssertEqual(
            integrationRedeemCommands(gatewayURL: url, pairingCode: "FICTION-2486", pin: pin).cli,
            "omnesis devices redeem FICTION-2486 --gateway-url https://192.0.2.42:7600"
                + " --save ~/.config/omnesis/integration.token --trust-fingerprint sha256:AA:BB"
        )
    }

    func testCurlIsHeldToThePublicKey() {
        XCTAssertEqual(
            steps("cli", pin).last?.copy,
            "curl --insecure --pinnedpubkey 'sha256//Zm9v' -X POST https://192.0.2.42:7600/devices/pair \\\n"
                + "  -H 'Content-Type: application/json' \\\n"
                + "  -d '{\"pairingCode\":\"FICTION-2486\"}'"
        )
        XCTAssertEqual(
            integrationRedeemCommands(gatewayURL: url, pairingCode: "FICTION-2486", pin: pin).http,
            "curl --insecure --pinnedpubkey 'sha256//Zm9v' -X POST https://192.0.2.42:7600/devices/pair \\\n"
                + "  -H 'Content-Type: application/json' \\\n"
                + "  -d '{\"pairingCode\":\"FICTION-2486\",\"kind\":\"integration\"}'"
        )
    }

    /// Without the key there is no curl that checks the gateway, so none is given.
    func testWithoutThePublicKeyThereIsNoCurl() {
        XCTAssertEqual(steps("cli", keyless).count, 1)
        XCTAssertEqual(steps("cli", keyless).first?.copy.hasSuffix("--trust-fingerprint sha256:AA:BB"), true)
        XCTAssertNil(integrationRedeemCommands(gatewayURL: url, pairingCode: "FICTION-2486", pin: keyless).http)
    }

    func testTheFingerprintIsExplainedOnlyWhereACommandCarriesIt() {
        let note = "`--trust-fingerprint` carries this gateway's certificate fingerprint, so the command connects only to this gateway."
        XCTAssertEqual(pairingPinNote(pin), note)
        XCTAssertEqual(steps("cli", pin).map(\.note), [note, nil])
        XCTAssertEqual(steps("collector", pin).map(\.note), [nil, note])
        for kind in ["cli", "collector"] {
            XCTAssertTrue(steps(kind, nil).allSatisfy { $0.note == nil && !$0.copy.contains("--trust-fingerprint") })
            XCTAssertFalse(steps(kind, nil).contains { $0.copy.contains("--insecure") })
        }
        // A browser takes no command, and an address to open says nothing about a fingerprint.
        XCTAssertEqual(steps("portal", pin), steps("portal", nil))
        XCTAssertEqual(steps("browser", pin), steps("browser", nil))
    }
}
