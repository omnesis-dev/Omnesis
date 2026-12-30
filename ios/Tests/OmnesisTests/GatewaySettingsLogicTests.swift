// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class GatewaySettingsLogicTests: XCTestCase {
    // MARK: Storage

    private let storage = #"""
    {"physical":{"totalBytes":900,"stores":[{"id":"backups","bytes":1},{"id":"transcripts","bytes":2}]},
     "logical":{"sources":[
       {"sourceId":"notes:local","payloadBytes":100,"months":[{"month":"2026-01","payloadBytes":60},{"month":"undated","payloadBytes":40}]},
       {"sourceId":"mail:maya","payloadBytes":300,"months":[{"month":"2026-02","payloadBytes":300}]}]},
     "index":{"lexicalBytes":100,"sources":[
       {"sourceId":"notes:local","month":"2026-01","textBytes":30,"embeddingBytes":10},
       {"sourceId":"mail:maya","month":"2026-02","textBytes":10,"embeddingBytes":10}]},
     "pressure":{"state":"normal"},
     "retention":[{"sourceId":"files:old","maxAgeDays":90}],
     "trimJobs":[{"id":"t1","sourceId":"notes:local","state":"completed","updatedAt":1},
                 {"id":"t2","sourceId":"notes:local","state":"cancelled","updatedAt":2}],
     "cleanupJobs":[{"id":"c1","target":"backups","state":"failed","hasPendingRemoval":true}]}
    """#

    func testASourceTotalsItsDocumentsAndItsShareOfTheIndex() throws {
        let value: StorageSnapshot = try gatewayValue(storage)
        let totals = value.sourceTotals()
        XCTAssertEqual(totals.map(\.id), ["mail:maya", "notes:local", "files:old"])
        XCTAssertEqual(totals.map(\.bytes), [345, 215, 0])
        XCTAssertEqual(totals[1].months.map(\.month), ["2026-01"])
        let march = try XCTUnwrap(try? Date("2026-03-15T00:00:00Z", strategy: .iso8601))
        XCTAssertEqual(totals[1].estimate(before: march), 175)
        XCTAssertEqual(value.retentionDays("files:old"), 90)
        XCTAssertEqual(value.visibleTrims("notes:local").map(\.id), ["t2"])
        XCTAssertEqual(value.cleanupTargets, [.backups, .brainTranscripts])
        XCTAssertTrue(value.pending, "a clean-up the gateway retries is still under way")
    }

    private func advice(_ state: String, _ reasons: String, _ toFree: Int64?...) throws -> [StorageAdvice] {
        let disks = toFree.map { bytes in
            #"{"totalBytes":100,"availableBytes":4\#(bytes.map { #","bytesToFree":\#($0)"# } ?? "")}"#
        }
        let value: StorageSnapshot = try gatewayValue(
            #"{"pressure":{"state":"\#(state)","reasons":[\#(reasons)],"volumes":[\#(disks.joined(separator: ","))]}}"#
        )
        return value.pressure.advice
    }

    func testPausedGrowthSaysWhatResumesIt() throws {
        XCTAssertEqual(try advice("blocked", #""quota""#, nil), [.limit, .resumesItself])
        XCTAssertEqual(try advice("blocked", #""disk-used""#, 30), [.freeDisk(bytes: 30, disk: nil), .resumesItself])
        XCTAssertEqual(
            try advice("blocked", #""quota","disk-reserve""#, nil, 30),
            [.limit, .freeDisk(bytes: 30, disk: 2), .resumesItself]
        )
        XCTAssertEqual(try advice("blocked", #""measurement""#, nil), [.resumesItself])
        XCTAssertEqual(try advice("warning", #""disk-used""#, nil), [])
    }

    func testAnOlderGatewayThatDoesNotSayHowMuchToFreeGetsTheGeneralAdvice() throws {
        XCTAssertEqual(try advice("blocked", #""disk-used""#, nil), [.freeSpaceOrRaiseLimit])
        XCTAssertEqual(try advice("blocked", #""quota","disk-used""#, nil), [.freeSpaceOrRaiseLimit])
    }

    func testALimitIsReadInTheOwnersNumberFormat() {
        let french = Locale(identifier: "fr_FR")
        XCTAssertEqual(StorageSnapshot.limitBytes("1,5", locale: french), 1_500_000_000)
        XCTAssertEqual(StorageSnapshot.limitText(1_500_000_000, locale: french), "1,5")
        for text in ["0", "-1", "lots", ""] {
            XCTAssertNil(StorageSnapshot.limitBytes(text, locale: Locale(identifier: "en_US")), text)
        }
    }

    // MARK: Configuration

    private func configuration(_ json: String, _ version: Int = 1) throws -> GatewayConfiguration {
        try gatewayValue(#"{"config":\#(json),"version":\#(version)}"#)
    }

    private let schema = ConfigNode(path: [], kind: "object", children: [
        ConfigNode(key: "search", path: ["search"], kind: "object", children: [
            ConfigNode(
                key: "maxResults", path: ["search", "maxResults"], kind: "number", constraints: .init(int: true, min: 1, max: 50)
            ),
            ConfigNode(key: "cacheTtl", path: ["search", "cacheTtl"], kind: "duration"),
        ]),
        ConfigNode(
            key: "limits",
            path: ["limits"],
            kind: "record",
            value: ConfigNode(path: ["limits", "*"], kind: "object", children: [
                ConfigNode(key: "perDay", path: ["limits", "*", "perDay"], kind: "number"),
            ])
        ),
        ConfigNode(key: "models", path: ["models"], kind: "object", ownedBy: .init(page: "models", reason: nil), children: []),
        ConfigNode(key: "sources", path: ["sources"], kind: "record"),
        ConfigNode(key: "apiToken", path: ["apiToken"], kind: "string"),
    ])

    func testOnlyWhatWasTouchedIsPatched() throws {
        var draft = try ConfigDraft(configuration(#"{"search":{"maxResults":10,"cacheTtl":"5m"},"unknown":true}"#))
        let results = try XCTUnwrap(schema.children?[0].children?[0])
        draft.type("20", for: results, at: ["search", "maxResults"])
        draft.clear(["search", "cacheTtl"])
        draft.set(.object([:]), at: ["limits", "mail"])
        draft.set(.int(5), at: ["limits", "mail", "perDay"])
        XCTAssertTrue(draft.canSave)
        XCTAssertEqual(draft.keys(at: ["limits"]), ["mail"])
        XCTAssertEqual(draft.patch, .object([
            "search": .object(["maxResults": .int(20), "cacheTtl": .null]),
            "limits": .object(["mail": .object(["perDay": .int(5)])]),
        ]))
        // Going back to what is saved leaves nothing to send.
        draft.type("10", for: results, at: ["search", "maxResults"])
        XCTAssertFalse(draft.changes.contains { $0.path == ["search", "maxResults"] })
    }

    func testTextTheSettingDoesNotTakeIsKeptAndBlocksTheSave() throws {
        var draft = try ConfigDraft(configuration("{}"))
        let results = try XCTUnwrap(schema.children?[0].children?[0])
        for text in ["0", "51", "2.5", "many"] {
            draft.type(text, for: results, at: ["search", "maxResults"])
            XCTAssertEqual(draft.rejected[["search", "maxResults"]], text)
            XCTAssertFalse(draft.canSave)
        }
        let ttl = try XCTUnwrap(schema.children?[0].children?[1])
        for text in ["5m", "1.5 h", "unlimited", "3M", "90"] {
            XCTAssertNotNil(ttl.parse(text), text)
        }
        for text in ["soon", "5 weeks", "-5m"] {
            XCTAssertNil(ttl.parse(text), text)
        }
    }

    func testAChangeMadeElsewhereKeepsTheEditsThatStillMatter() throws {
        var draft = try ConfigDraft(configuration(#"{"a":1,"b":2}"#))
        draft.set(.int(5), at: ["a"])
        draft.clear(["b"])
        try draft.rebase(on: configuration(#"{"a":5,"b":3}"#, 2))
        XCTAssertEqual(draft.changes.map(\.id), ["b"])
        XCTAssertEqual(draft.version, 2)
    }

    func testARefusedSaveNamesTheSetting() {
        let error = GatewayClient.Error.serverError(
            status: 400, body: #"{"error":"Invalid","detail":[{"path":"/search/maxResults","message":"Too many"}]}"#
        )
        XCTAssertEqual(ConfigDraft.problems(error), [["search", "maxResults"]: "Too many"])
        XCTAssertEqual(ConfigDraft.problems(GatewayClient.Error.notFound), [:])
    }

    func testTheEditorLeavesOutWhatOtherScreensOwnAndHidesCredentials() {
        XCTAssertEqual(schema.editableChildren.compactMap(\.key), ["search", "limits", "apiToken"])
        XCTAssertEqual(schema.children?.last?.sensitive, true)
        XCTAssertEqual(schema.settings(at: [], matching: "results").map(\.path), [["search", "maxResults"]])
        XCTAssertEqual(schema.settings(at: [], matching: "search").count, 2)
        XCTAssertEqual(ConfigNode.humanize("maxHttpRetries"), "Max HTTP retries")
    }

    // MARK: Sweeps

    func testASweepNeedsAnIdARhythmAndAPrompt() {
        var draft = SweepDraft()
        XCTAssertEqual(draft.problem, .id)
        draft.id = SweepDraft.suggestedId("Révision du budget, Q4")
        XCTAssertEqual(draft.id, "revision-du-budget-q4")
        XCTAssertEqual(draft.problem, .prompt)
        draft.steeringPrompt = "Look for unpaid invoices."
        XCTAssertNil(draft.problem)
        draft.days = 0
        XCTAssertEqual(draft.problem, .days)
    }

    // MARK: Connectivity

    func testAPhoneKnowsWhenAChangeWouldCutItOff() {
        let phone = PhoneRoute(URL(string: "https://Gateway.tail0a1b2c.ts.net:7600"))
        XCTAssertTrue(phone.uses("https://gateway.tail0a1b2c.ts.net"))
        XCTAssertTrue(phone.uses("gateway.tail0a1b2c.ts.net."))
        XCTAssertFalse(phone.uses("https://omnesis.example.org"))
        XCTAssertFalse(phone.uses(nil))
        XCTAssertFalse(PhoneRoute(nil).uses("https://omnesis.example.org"))
    }

    func testOneAnswerForNewDevicesOverBothWaysIn() {
        XCTAssertNil(NewDevicePolicy(account: nil, tailscale: nil).answer)
        XCTAssertEqual(NewDevicePolicy(account: "ask", tailscale: nil).answer, .ask)
        XCTAssertEqual(NewDevicePolicy(account: "ask", tailscale: "automatic").answer, .split)
        XCTAssertEqual(NewDevicePolicy(account: nil, tailscale: "off").answer, .code)
        XCTAssertFalse(NewDevicePolicy(account: "ask", tailscale: nil).choices.contains(.code))
    }

    func testMcpEndpointsNameTheServerOnce() throws {
        let row: RemoteAccess.McpAddress = try gatewayValue(#"{"id":"home","reach":"on","urls":["https://192.0.2.4:7600/"]}"#)
        XCTAssertEqual(row.endpoints, ["https://192.0.2.4:7600/mcp"])
        XCTAssertFalse(row.namesPort)
    }

    /// The public address that was Tailscale's own goes with it; an address of the owner's stays.
    func testStoppingTheHostsTailscaleDropsOnlyItsOwnPublicAddress() async throws {
        for (configured, clears) in [("https://mac.tail0a1b2c.ts.net", true), ("https://omnesis.example.org", false)] {
            let session = GatewaySettingsSession()
            let remote = #"{"publicBaseUrl":{"configured":"\#(configured)"}}"#
            session.replies = [
                "POST /admin/remote-access/host-tailscale/unpublish": [.json(#"{"ok":true}"#)],
                "GET /admin/remote-access": [.json(remote)],
                "PATCH /admin/config": [.json("{}")],
            ]
            let known = try Connectivity(
                remote: gatewayValue(remote), host: gatewayValue(#"{"state":"available","url":"https://mac.tail0a1b2c.ts.net"}"#)
            )
            _ = try await Connectivity.stopHost(session.client, known: known)
            XCTAssertEqual(session.requests.contains { $0.httpMethod == "PATCH" }, clears, configured)
        }
    }

    // MARK: Omnesis account

    func testAnInviteIsReadFromTheLinkOrTheCode() {
        let code = "abc.def.\(String(repeating: "x", count: 86))"
        XCTAssertEqual(CloudRelaySignup.invite(in: " https://relay.example.org/_relay/invite#\(code)\n"), code)
        XCTAssertEqual(CloudRelaySignup.invite(in: code), code)
        XCTAssertNil(CloudRelaySignup.invite(in: "https://relay.example.org/_relay/invite"))
        XCTAssertNil(CloudRelaySignup.invite(in: String(code.dropLast())))
    }

    func testAnInviteIsSentOnlyWhenThereIsOne() async throws {
        let session = GatewaySettingsSession()
        session.replies = ["POST /admin/cloud-relay/connect": [.json("{}")]]
        let client = try session.client
        _ = try await client.cloudRelay(.connect(.create, invite: "a.b.c"))
        XCTAssertEqual(session.last, #"POST /admin/cloud-relay/connect {"intent":"create","invite":"a.b.c","termsAccepted":true}"#)
        _ = try await client.cloudRelay(.connect(.existing))
        XCTAssertEqual(session.last, #"POST /admin/cloud-relay/connect {"intent":"existing","termsAccepted":true}"#)
    }

    func testAConnectionThatNeverFinishedCanBeGivenUp() throws {
        let status: CloudRelayStatus = try gatewayValue(
            #"{"enabled":false,"serviceConfigured":true,"unfinished":{},"connect":{"state":"failed","error":"relay-unreachable"},"#
                + #""can":{"startOver":true}}"#
        )
        XCTAssertEqual(status.phase, .unfinished)
        XCTAssertEqual(status.can?.startOver, true)
    }

    func testEachSignInSaysWhatItMeansForANewDevice() throws {
        let status: CloudRelayStatus = try gatewayValue(#"""
        {"enabled":true,"deviceEnrollment":{"policy":"automatic","confirmOrigin":"https://g-1.relay.example.test",
         "trustedSignIns":[{"type":"passkey","id":"k1","label":"Work laptop","addedAt":1780000000},{"type":"google","id":"g1"},{"id":3}],
         "confirmedSignIns":[{"type":"google","id":"g1","via":"gateway-origin"}]}}
        """#)
        let enrollment = try XCTUnwrap(status.deviceEnrollment)
        let rows = CloudRelayPresentation.signIns(enrollment)
        XCTAssertEqual(rows.map(\.name), ["Passkey “Work laptop”", "Google account"])
        XCTAssertEqual(rows.map(\.confirmed), [false, true])
        XCTAssertEqual(
            CloudRelayPresentation.passkeyPage(enrollment)?.absoluteString, "https://g-1.relay.example.test/portal/settings/account"
        )
    }
}
