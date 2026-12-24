// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Pure-logic coverage for the Devices screen grouping + status rules. Runs in
/// the sim-less logic lane (`scripts/ios-logic.sh`).
final class DeviceGroupingTests: XCTestCase {
    func testAgentPairKindIsOfferedWithoutExperimentalMode() {
        XCTAssertEqual(
            DeviceKindMeta.pairKinds(ownerActions: false),
            ["collector", "cli", "portal", "ios", "android", "agent", "browser"]
        )
    }

    func testAgentPairResultUsesOnlySupportedHarnessConnectCommands() {
        XCTAssertEqual(
            agentConnectCommands(
                gatewayURL: "https://gateway.example:7600/",
                pairingCode: "FICTION-2486"
            ),
            [
                "omnesis connect openclaw --gateway-url https://gateway.example:7600 --code FICTION-2486",
                "omnesis connect hermes --gateway-url https://gateway.example:7600 --code FICTION-2486",
            ]
        )
        XCTAssertFalse(
            agentConnectCommands(gatewayURL: nil, pairingCode: "FICTION-2486")
                .joined(separator: "\n")
                .contains("devices pair")
        )
    }

    func testEachKindsStepsNameTheChosenAddress() {
        func copies(_ kind: String) -> [String] {
            pairingSteps(kind: kind, gatewayURL: "https://gateway.example:7600/", pairingCode: "FICTION-2486").map(\.copy)
        }
        XCTAssertEqual(copies("collector"), [
            "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url https://gateway.example:7600",
            "omnesis pair FICTION-2486 --gateway-url https://gateway.example:7600 --save ~/.config/omnesis/collector-token",
        ])
        XCTAssertEqual(copies("portal"), ["https://gateway.example:7600/portal/"])
        XCTAssertEqual(copies("browser"), ["https://gateway.example:7600"])
        XCTAssertEqual(copies("cli"), [
            "omnesis pair FICTION-2486 --gateway-url https://gateway.example:7600",
            "curl -X POST https://gateway.example:7600/devices/pair \\\n"
                + "  -H 'Content-Type: application/json' \\\n"
                + "  -d '{\"pairingCode\":\"FICTION-2486\"}'",
        ])
    }

    func testTheTimeLeftIsMinutesAndSeconds() {
        XCTAssertEqual(pairingTimeLeft(until: 539_000, nowMillis: 0), "8:59")
        XCTAssertEqual(pairingTimeLeft(until: 65000, nowMillis: 0), "1:05")
        XCTAssertNil(pairingTimeLeft(until: 1000, nowMillis: 1000))
    }

    func testTheOwnerChoosesTheAddressForEveryKindTheAppPairs() {
        XCTAssertTrue(["collector", "cli", "portal", "ios", "android", "agent", "browser"].allSatisfy(pairingChoosesAddress))
        XCTAssertFalse(pairingChoosesAddress("integration"))
    }

    func testABrowsersCertificateVerdictNeverCostsTheCode() throws {
        func decode(_ certificate: String) throws -> PendingPairing {
            try JSONDecoder().decode(
                PendingPairing.self,
                from: Data(#"{"pairingCode":"FICTION-2486","expiresAt":1000\#(certificate)}"#.utf8)
            )
        }
        XCTAssertNil(try decode("").browserCertificate)
        XCTAssertNil(try decode(#","browserCertificate":"later""#).browserCertificate)
        let verdict = try decode(#","browserCertificate":{"status":"trusted","title":null,"message":null,"names":[]}"#)
        XCTAssertEqual(verdict.pairingCode, "FICTION-2486")
        XCTAssertEqual(verdict.browserCertificate?.status, "trusted")
        XCTAssertNil(verdict.browserCertificate?.title)
    }

    private func device(_ id: String, online: Bool, lastSeenAt: Int64?) -> DeviceRecord {
        DeviceRecord(
            id: id,
            name: id,
            kind: "cli",
            pairedAt: 1000,
            lastSeenAt: lastSeenAt,
            capabilities: nil,
            online: online
        )
    }

    func testPinsThisDeviceAndSplitsTheRest() {
        let devices = [
            device("cli", online: false, lastSeenAt: 100),
            device("collector", online: true, lastSeenAt: 900),
            device("phone", online: false, lastSeenAt: 500),
            device("portal", online: false, lastSeenAt: 950),
        ]
        let grouped = DeviceGrouping.group(devices, thisDeviceId: "portal")
        XCTAssertEqual(grouped.thisDevice?.id, "portal")
        XCTAssertEqual(grouped.live.map(\.id), ["collector"])
        // other sorted most-recently-active first
        XCTAssertEqual(grouped.other.map(\.id), ["phone", "cli"])
    }

    func testPinsCurrentDeviceEvenWhenOffline() {
        let devices = [
            device("cli", online: false, lastSeenAt: 100),
            device("collector", online: true, lastSeenAt: 900),
        ]
        let grouped = DeviceGrouping.group(devices, thisDeviceId: "cli")
        XCTAssertEqual(grouped.thisDevice?.id, "cli")
        XCTAssertEqual(grouped.live.map(\.id), ["collector"])
        XCTAssertTrue(grouped.other.isEmpty)
    }

    func testNoThisDeviceMatchLeavesItNil() {
        let devices = [device("a", online: true, lastSeenAt: 1), device("b", online: false, lastSeenAt: 1)]
        let grouped = DeviceGrouping.group(devices, thisDeviceId: nil)
        XCTAssertNil(grouped.thisDevice)
        XCTAssertEqual(grouped.live.count, 1)
        XCTAssertEqual(grouped.other.count, 1)
    }

    func testStatusLine() {
        XCTAssertEqual(
            DeviceGrouping.statusLine(
                device("x", online: false, lastSeenAt: nil),
                isCurrent: true
            ),
            "Active now"
        )
        XCTAssertEqual(
            DeviceGrouping.statusLine(device("x", online: true, lastSeenAt: 1)),
            "Live connection"
        )
        XCTAssertTrue(
            DeviceGrouping.statusLine(device("x", online: false, lastSeenAt: 1))
                .hasPrefix("Last active ")
        )
        XCTAssertEqual(
            DeviceGrouping.statusLine(device("x", online: false, lastSeenAt: nil)),
            "No activity recorded"
        )
    }

    private func revoked(_ id: String, online: Bool, lastSeenAt: Int64?) -> DeviceRecord {
        DeviceRecord(
            id: id,
            name: id,
            kind: "ios",
            pairedAt: 1000,
            lastSeenAt: lastSeenAt,
            revokedAt: 5000,
            capabilities: nil,
            online: online
        )
    }

    func testRevokedBeatsOnlineAndSortsLast() {
        let devices = [
            revoked("gone-but-draining", online: true, lastSeenAt: 999),
            device("collector", online: true, lastSeenAt: 900),
            revoked("gone", online: false, lastSeenAt: 800),
            device("cli", online: false, lastSeenAt: 100),
        ]
        let grouped = DeviceGrouping.group(devices, thisDeviceId: nil)
        XCTAssertEqual(grouped.live.map(\.id), ["collector"])
        XCTAssertEqual(grouped.other.map(\.id), ["cli", "gone-but-draining", "gone"])
    }

    func testRevokedStatusLineBeatsEverythingElse() {
        let line = DeviceGrouping.statusLine(revoked("x", online: true, lastSeenAt: 1), isCurrent: true)
        XCTAssertTrue(line.hasPrefix("Revoked "), line)
    }

    func testRevokedCountAndLiveCountExcludeEachOther() {
        let devices = [
            revoked("gone-but-draining", online: true, lastSeenAt: 1),
            device("collector", online: true, lastSeenAt: 1),
            revoked("gone", online: false, lastSeenAt: nil),
        ]
        XCTAssertEqual(DeviceGrouping.liveConnectionCount(devices), 1)
        XCTAssertEqual(DeviceGrouping.revokedCount(devices), 2)
    }

    func testLiveConnectionCountUsesOnlyWebSocketPresence() {
        let devices = [
            device("portal", online: false, lastSeenAt: nil),
            device("collector", online: true, lastSeenAt: 1),
        ]
        XCTAssertEqual(DeviceGrouping.liveConnectionCount(devices), 1)
    }
}
