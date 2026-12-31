// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Which sign-ins need the person, and what they cover.
final class SourceAttentionTests: XCTestCase {
    private func source(_ id: String, on device: String = "studio", members: [String] = []) -> ListedSource {
        ListedSource(id: id, type: sourceTypeOf(id), accountId: sourceAccountOf(id), deviceId: device, members: members)
    }

    private func statuses(_ json: String) throws -> [String: SourceSyncStatus] {
        let list = try JSONDecoder().decode([SourceSyncStatus].self, from: Data(json.utf8))
        return Dictionary(uniqueKeysWithValues: list.map { ($0.sourceId, $0) })
    }

    func testOneSignInCoversEverySourceOfItsAccountOnItsComputer() throws {
        let sources = [source("mail:me"), source("calendar:me"), source("mail:other"), source("notes:me", on: "laptop")]
        let attention = try SourceAttention(sources: sources, statuses: statuses(#"""
        [{"sourceId":"mail:me","state":"needs-auth","providerId":"example:me"},
         {"sourceId":"calendar:me","state":"idle","providerId":"example:me"},
         {"sourceId":"mail:other","state":"idle","providerId":"example:other"},
         {"sourceId":"notes:me","state":"idle","providerId":"example:me"}]
        """#))
        XCTAssertEqual(attention.lapsed.count, 1)
        XCTAssertEqual(attention.lapsed.first?.sourceIds, ["calendar:me", "mail:me"])
        XCTAssertEqual(attention.lapsed.first?.sourceType, "calendar")
        XCTAssertEqual(attention.lapsed.first?.deviceId, "studio")
        XCTAssertTrue(attention.expiring.isEmpty)
    }

    func testALapsedMemberNamesItsOwnComputer() throws {
        let attention = try SourceAttention(sources: [source("mail:me", members: ["laptop"])], statuses: statuses(#"""
        [{"sourceId":"mail:me","state":"idle","providerId":"example:me","members":[
          {"sourceId":"mail:me","deviceId":"studio","state":"idle"},
          {"sourceId":"mail:me","deviceId":"laptop","state":"needs-auth"}]}]
        """#))
        XCTAssertEqual(attention.lapsed.map(\.deviceId), ["laptop"])
    }

    private func device(_ id: String, revoked: Bool = true, needsPairing: Bool? = true, kind: String = "collector") -> DeviceRecord {
        var device = DeviceRecord(id: id, name: id.capitalized, kind: kind, pairedAt: 0, revokedAt: revoked ? 1 : nil)
        device.needsPairing = needsPairing
        return device
    }

    func testADeviceToPairAgainSpeaksForAllItReads() throws {
        let sources = [source("mail:me", on: "laptop"), source("files:x", members: ["laptop"]), source("notes:x")]
        let known = try statuses(#"""
        [{"sourceId":"mail:me","deviceId":"laptop","state":"needs-auth","providerId":"example:me"},
         {"sourceId":"files:x","state":"synced","members":[
          {"sourceId":"files:x","deviceId":"studio","state":"synced"},
          {"sourceId":"files:x","deviceId":"laptop","state":"error","remediation":{"summary":"Pair again","steps":[]}}]},
         {"sourceId":"notes:x","state":"error","remediation":{"summary":"Allow files","steps":[]}}]
        """#)
        let attention = SourceAttention(sources: sources, statuses: known, lostDevices: [device("laptop"), device("spare")])
        XCTAssertEqual(attention.reconnects.map(\.device.id), ["laptop"])
        XCTAssertEqual(attention.reconnects.first?.sourceIds, ["files:x", "mail:me"])
        XCTAssertEqual(attention.devicesToReconnect(for: "files:x").map(\.id), ["laptop"])
        XCTAssertTrue(attention.devicesToReconnect(for: "notes:x").isEmpty)
        XCTAssertFalse(attention.needsSignIn("mail:me"))
        XCTAssertEqual(attention.remediations.map(\.sourceIds), [["notes:x"]])
        XCTAssertNil(SourceAttention.signIn(behind: sources[0], sources: sources, statuses: known, lostDevices: [device("laptop")]))
        XCTAssertFalse(attention.isEmpty)
    }

    func testOnlyADeviceTheGatewaySaysToPairAgainIsOffered() {
        XCTAssertTrue(device("laptop").isToPairAgain)
        XCTAssertFalse(device("laptop", needsPairing: nil).isToPairAgain, "an older gateway")
        XCTAssertFalse(device("laptop", needsPairing: false).isToPairAgain)
        XCTAssertFalse(device("laptop", revoked: false).isToPairAgain)
        XCTAssertFalse(device("browser", kind: "portal").isToPairAgain)
    }

    func testTheSoonestDeadlineSpeaksForAGroup() throws {
        let attention = try SourceAttention(sources: [source("bank:me"), source("cards:me")], statuses: statuses(#"""
        [{"sourceId":"bank:me","state":"auth-expiring","providerId":"example:me","consentExpiresAt":"2030-03-02T00:00:00.000Z"},
         {"sourceId":"cards:me","state":"auth-expiring","providerId":"example:me","consentExpiresAt":"2030-03-01"}]
        """#))
        XCTAssertEqual(attention.expiring.count, 1)
        XCTAssertEqual(attention.expiring.first?.expiresAt, SourceMoment.date("2030-03-01"))
    }

    func testOneFixIsShownOnceForEverySourceItFrees() throws {
        let fix = #""remediation":{"summary":"Allow files","steps":["Open Settings"],"executable":"/bin/node","restartRequired":true}"#
        let attention = try SourceAttention(sources: [source("a:x"), source("b:x"), source("c:x")], statuses: statuses("""
        [{"sourceId":"a:x","state":"error",\(fix)},{"sourceId":"b:x","state":"error",\(fix)},{"sourceId":"c:x","state":"idle",\(fix)}]
        """))
        XCTAssertEqual(attention.remediations.map(\.sourceIds), [["a:x", "b:x"]])
        XCTAssertEqual(attention.remediations.first?.remediation.restartRequired, true)
    }

    func testAHealthySourceStillKnowsItsSignIn() throws {
        let sources = [source("mail:me"), source("files:local")]
        let known =
            try statuses(#"[{"sourceId":"mail:me","state":"idle","providerId":"example:me"},{"sourceId":"files:local","state":"idle"}]"#)
        XCTAssertEqual(SourceAttention.signIn(behind: sources[0], sources: sources, statuses: known)?.accountId, "me")
        XCTAssertNil(SourceAttention.signIn(behind: sources[1], sources: sources, statuses: known))
    }

    func testWaitsAreRoundedUp() {
        XCTAssertNil(SourceMoment.wait(milliseconds: 0))
        XCTAssertEqual(SourceMoment.wait(milliseconds: 30000), AddSourceCopy.waitMinute)
        XCTAssertEqual(SourceMoment.wait(milliseconds: 61000), AddSourceCopy.waitMinutes("2"))
        XCTAssertEqual(SourceMoment.wait(milliseconds: 3_600_000), AddSourceCopy.waitHour)
        XCTAssertEqual(SourceMoment.wait(milliseconds: 7_300_000), AddSourceCopy.waitHours("2"))
    }
}
