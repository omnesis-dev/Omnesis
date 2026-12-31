// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What a source offers about its devices, and the lines that say where a sync
/// or a resync went.
final class SourceAdminOptionsTests: XCTestCase {
    private let names = ["studio": "studio-mac", "travel": "travel-laptop"]

    private func decode<T: Decodable>(_ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    private func device(_ id: String, _ extra: String = "") throws -> DeviceRecord {
        try decode(#"{"id":"\#(id)","name":"\#(names[id] ?? id)","kind":"collector","pairedAt":0\#(extra)}"#)
    }

    private func descriptor(_ extra: String = "") throws -> SerializedDescriptor {
        try decode("""
        {"id":"notes","name":"Notes","description":"Notes kept on a computer.","authType":"none","singleInstance":false,
         "hasAuthFlow":false,"hasDiscover":true,"provider":{"id":"notes","name":"Notes"}\(extra)}
        """)
    }

    private func source(_ mode: String?, members: [String] = ["studio", "travel"], archived: Bool = false) -> SourceRecord {
        SourceRecord(
            id: "notes:local",
            type: "notes",
            accountId: "local",
            deviceId: "studio",
            members: members,
            multiDeviceMode: mode,
            resyncModes: mode == nil ? nil : ["in-place", "from-scratch"],
            archived: archived
        )
    }

    func testPartitionedSourceWarnsThatLeavingDeletes() throws {
        var record = source("partitioned")
        record.joinCandidates = ["third"]
        let options = try SourceAdminOptions(
            source: record, descriptor: nil, devices: [device("studio"), device("travel"), device("third")], thisDeviceId: nil
        )
        XCTAssertEqual(options.hostChanges, [.join, .detach])
        XCTAssertEqual(options.join.map(\.id), ["third"])
        XCTAssertEqual(options.memberModes, SourceResyncMode.allCases)
        let words = options.consequence(.detach, device: options.members[1], sourceName: "Notes")
        XCTAssertEqual(
            words.text, "Everything travel-laptop sent for Notes is deleted from Omnesis. What the other devices sent stays."
        )
        XCTAssertEqual(words.details?.contains("The last device cannot be removed."), true)
    }

    func testDevicesThatShareRecordsLeaveThemBehind() throws {
        let options = try SourceAdminOptions(
            source: source("replicated"), descriptor: nil, devices: [device("studio"), device("travel")], thisDeviceId: nil
        )
        XCTAssertFalse(options.detachDeletes)
        XCTAssertEqual(options.memberModes, [.inPlace])
        XCTAssertEqual(
            options.consequence(.detach, device: options.members[0], sourceName: "Notes").text,
            "studio-mac stops reading Notes. What is already in Omnesis stays."
        )
        // Hosts that take turns share one position, so one cannot be re-read alone.
        let handoff = SourceAdminOptions(source: source("handoff"), descriptor: nil, devices: [], thisDeviceId: nil)
        XCTAssertEqual(handoff.memberModes, [])
    }

    func testSingleHostSourceMovesAndNeverJoins() throws {
        let options = try SourceAdminOptions(
            source: source("exclusive", members: ["studio"]),
            descriptor: descriptor(#","devices":[{"id":"studio"},{"id":"travel"}]"#),
            devices: [device("studio"), device("travel"), device("third")],
            thisDeviceId: nil
        )
        XCTAssertEqual(options.hostChanges, [.move])
        XCTAssertEqual(options.move, [DeviceChoice(id: "travel", name: "travel-laptop")])
        XCTAssertEqual(
            options.consequence(.move, device: options.move[0], sourceName: "Notes"),
            ConsequenceText(text: "travel-laptop reads Notes from now on, and studio-mac stops. What is already in Omnesis "
                + "stays. If the source needs a sign-in, sign in again on travel-laptop afterwards.")
        )
    }

    func testADeviceThatIsNotConnectedIsMarkedInThePicker() throws {
        let devices = try [device("studio", #","online":true"#), device("travel", #","online":false"#)]
        let shared = SourceAdminOptions(source: source("replicated"), descriptor: nil, devices: devices, thisDeviceId: nil)
        XCTAssertEqual(shared.members.map(\.offline), [false, true])
        let single = try SourceAdminOptions(
            source: source("exclusive", members: ["studio"]),
            descriptor: descriptor(#","devices":[{"id":"studio"},{"id":"travel"}]"#),
            devices: devices,
            thisDeviceId: nil
        )
        XCTAssertEqual(single.move.map(\.offline), [true])
    }

    func testPushedSourceIsSyncedOnlyByThePhoneThatSendsIt() {
        var record = source("partitioned")
        record.pushBased = true
        func canSync(_ id: String?) -> Bool {
            SourceAdminOptions(source: record, descriptor: nil, devices: [], thisDeviceId: id).canSync
        }
        XCTAssertFalse(canSync(nil))
        XCTAssertFalse(canSync("other"))
        XCTAssertTrue(canSync("travel"))
    }

    func testGatewayThatPredatesTheFieldsOffersNothingNew() throws {
        let options = try SourceAdminOptions(
            source: source(nil, members: []),
            descriptor: descriptor(),
            devices: [device("studio"), device("travel")],
            thisDeviceId: nil
        )
        XCTAssertTrue(options.canSync)
        XCTAssertEqual(options.hostChanges, [])
        XCTAssertEqual(options.memberModes, [])
        XCTAssertNil(options.historyImport)
        XCTAssertFalse(options.capturesPages)
    }

    func testImportAndPageCaptureComeFromTheDescriptor() throws {
        let declared = try descriptor("""
        ,"setupGuide":"browser-extension","historyImport":{"label":"Import","fields":[{"key":"p","label":"P","type":"file"}]}
        """)
        let live = SourceAdminOptions(source: source("exclusive"), descriptor: declared, devices: [], thisDeviceId: nil)
        XCTAssertNotNil(live.historyImport)
        XCTAssertTrue(live.capturesPages)
        let archived = SourceAdminOptions(
            source: source("exclusive", archived: true), descriptor: declared, devices: [], thisDeviceId: nil
        )
        XCTAssertNil(archived.historyImport)
        XCTAssertFalse(archived.capturesPages)
    }

    func testEachDeviceSaysWhatItIsDoing() throws {
        var record = source("handoff")
        record.leaseHolder = "studio"
        let status: SourceSyncStatus = try decode("""
        {"sourceId":"notes:local","state":"needs-auth",
         "members":[{"sourceId":"notes:local","deviceId":"studio","state":"needs-auth"}]}
        """)
        func state(_ id: String, _ device: DeviceRecord?) -> SourceMemberState {
            SourceMemberState(source: record, status: status, device: device, deviceId: id)
        }
        XCTAssertEqual(state("studio", nil), .needsSignIn)
        XCTAssertEqual(state("travel", nil), .standby)
        XCTAssertEqual(try state("travel", device("travel", #","online":false"#)), .offline)
        let lost = try state("studio", device("studio", #","revokedAt":1,"needsPairing":true"#))
        XCTAssertEqual(lost, .needsReconnecting)
        XCTAssertTrue(lost.needsAttention)
        record.leaseHolder = nil
        XCTAssertEqual(state("travel", nil), .idle)
    }

    func testSyncNoteSaysWhichDevicesTookIt() {
        func said(_ outcome: SourceSyncOutcome) -> String {
            sourceActionNote(.sync(outcome), names: names)
        }
        XCTAssertEqual(said(.init()), "Sync sent")
        XCTAssertEqual(
            said(.init(deviceId: "studio", result: .init(triggered: 0))), "Sync skipped; studio-mac was already syncing"
        )
        XCTAssertEqual(
            said(.init(deviceId: "studio", result: .init(triggered: 0, disabled: 1))),
            "Sync skipped; the source is paused on studio-mac"
        )
        XCTAssertEqual(
            said(.init(results: [
                .init(deviceId: "studio", ok: true, triggered: 1), .init(deviceId: "travel", ok: false, error: "offline"),
            ])),
            "Sync sent to studio-mac; failed on travel-laptop (offline)"
        )
        XCTAssertFalse(SourceActionAnswer.sync(.init()).failedSomewhere)
        XCTAssertTrue(SourceActionAnswer.sync(.init(results: [
            .init(deviceId: "studio", ok: true, triggered: 1), .init(deviceId: "travel", ok: false, error: "offline"),
        ])).failedSomewhere)
    }

    func testResyncNoteSaysWhereItWentAndWhetherItDeleted() {
        func said(_ outcome: SourceResyncOutcome) -> String {
            sourceActionNote(.resync(outcome), names: names)
        }
        XCTAssertEqual(said(.init()), "Resync queued; no device is online")
        XCTAssertEqual(
            said(.init(mode: "in-place", deviceIds: ["studio"], skipped: ["travel"])),
            "Resync sent to studio-mac; travel-laptop was already syncing; nothing was deleted"
        )
        XCTAssertEqual(
            said(.init(mode: "from-scratch", scope: "stream", deviceIds: ["travel"])),
            "Resync sent to travel-laptop; its contribution was removed first"
        )
        // One kind of content read on its own waits for the sync in progress.
        XCTAssertEqual(
            said(.init(mode: "in-place", skipped: ["travel"], content: "pictures", narrow: true)),
            "Resync queued; it starts on travel-laptop once the sync in progress ends; nothing was deleted"
        )
        XCTAssertEqual(
            said(.init(mode: "in-place", skipped: ["travel"], content: "pdfs", narrow: false)),
            "Resync skipped; travel-laptop was already syncing; nothing was deleted"
        )
    }

    func testCaptureDomain() {
        let hosts = [
            "Example.com": "example.com", " .example.com ": "example.com", "https://www.example.com/a?b": "www.example.com",
            "example.com.": "example.com", "192.0.2.7": "192.0.2.7", "bücher.example": "xn--bcher-kva.example",
        ]
        for (typed, host) in hosts {
            XCTAssertEqual(captureDomain(typed), host, typed)
        }
        for typed in ["", "  ", "localhost", "-bad.example", "a..example", "not a domain.example", "300.1.1.1"] {
            XCTAssertNil(captureDomain(typed), typed)
        }
    }
}
