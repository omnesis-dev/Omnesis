// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class GatewaySettingsClientTests: XCTestCase {
    private let cutoff = Date(timeIntervalSince1970: 1_780_272_000)

    func testEachChangeSendsWhatItsRouteTakes() async throws {
        let session = GatewaySettingsSession()
        let storage = #"{"pressure":{"state":"normal"}}"#
        session.replies = [
            "PUT /admin/instructions": [.json(#"{"exists":true,"content":"Hi","updatedAt":1772442000000.25}"#)],
            "DELETE /admin/instructions": [.json(#"{"exists":false}"#)],
            "PATCH /admin/storage/policy": [.json(storage)],
            "PATCH /admin/storage/retention": [.json(storage)],
            "POST /admin/storage/trim/jobs": [.json("{}")],
            "POST /admin/storage/cleanup/jobs": [.json("{}")],
            "POST /admin/fleet/host-update": [.json(#"{"operation":{"targetVersion":"1.1.0","state":"queued"}}"#)],
            "POST /admin/index/rebuild": [.json("{}")],
            "PATCH /admin/config": [.json(#"{"config":{},"version":3}"#)],
            "PATCH /admin/remote-access": [.json("{}")],
            "PATCH /admin/tailscale/settings": [.json(#"{"enabled":true}"#)],
        ]
        let client = try session.client

        _ = try await client.saveStandingInstructions("Hi", expectedUpdatedAt: 1_772_442_000_000.5)
        XCTAssertEqual(session.last, #"PUT /admin/instructions {"content":"Hi","expectedUpdatedAt":1772442000000.5}"#)
        _ = try await client.saveStandingInstructions("Hi", expectedUpdatedAt: nil)
        XCTAssertEqual(session.last, #"PUT /admin/instructions {"content":"Hi","expectedUpdatedAt":null}"#)
        _ = try await client.deleteStandingInstructions(expectedUpdatedAt: 1_772_442_000_000.25)
        XCTAssertEqual(session.last, #"DELETE /admin/instructions {"expectedUpdatedAt":1772442000000.25}"#)
        _ = try await client.setStorageLimit(nil)
        XCTAssertEqual(session.last, #"PATCH /admin/storage/policy {"maxBytes":null}"#)
        _ = try await client.setStorageRetention(sourceId: "notes:local", maxAgeDays: 30)
        XCTAssertEqual(session.last, #"PATCH /admin/storage/retention {"maxAgeDays":30,"sourceId":"notes:local"}"#)
        try await client.trimStorage(sourceId: "notes:local", before: cutoff)
        XCTAssertEqual(
            session.last, #"POST /admin/storage/trim/jobs {"before":"2026-06-01T00:00:00.000Z","sourceId":"notes:local"}"#
        )
        try await client.startStorageCleanup(target: .backups, before: cutoff, keepNewest: true)
        XCTAssertEqual(
            session.last,
            #"POST /admin/storage/cleanup/jobs {"before":"2026-06-01T00:00:00.000Z","keepNewest":true,"target":"backups"}"#
        )
        // The other kinds have no newest to keep, and the gateway refuses the field for them.
        try await client.startStorageCleanup(target: .brainTranscripts, before: cutoff, keepNewest: true)
        XCTAssertEqual(
            session.last, #"POST /admin/storage/cleanup/jobs {"before":"2026-06-01T00:00:00.000Z","target":"brain-transcripts"}"#
        )
        _ = try await client.startHostUpdate(planId: "plan-1")
        XCTAssertEqual(session.last, #"POST /admin/fleet/host-update {"planId":"plan-1"}"#)
        try await client.rebuildSearchIndex(immediate: false)
        XCTAssertEqual(session.last, #"POST /admin/index/rebuild {"mode":"graceful"}"#)
        try await client.setOwnAddress(nil)
        XCTAssertEqual(session.last, #"PATCH /admin/config {"gateway":{"publicBaseUrl":null}}"#)
        _ = try await client.setMcpReach(address: "home", reach: "on") { _, _ in throw GatewayStepUpError.cancelled }
        XCTAssertEqual(session.last, #"PATCH /admin/remote-access {"mcp":{"home":"on"}}"#)
        _ = try await client.changeTailscaleDevice(.name("omnesis-home")) { _, _ in throw GatewayStepUpError.cancelled }
        XCTAssertEqual(session.last, #"PATCH /admin/tailscale/settings {"deviceName":"omnesis-home"}"#)
    }

    /// The gateway forgets a sweep's note on anniversaries when it is saved without it.
    func testSavingASweepKeepsWhatTheEditorDoesNotShow() async throws {
        let session = GatewaySettingsSession()
        session.replies = ["PUT /admin/brain/sweeps/weekly%2Dreview": [.json(#"{"items":[]}"#)]]
        let sweep: SweepList.Sweep = try gatewayValue(#"""
        {"id":"weekly-review","name":"Weekly review","enabled":true,"cadenceHours":168,"at":"09:30","anchorExplicit":false,
         "modified":true,"steeringPrompt":"Look back.","temporalAnnotationPrimeDays":14}
        """#)
        _ = try await session.client.saveSweep(SweepDraft(sweep))
        XCTAssertEqual(
            session.last,
            #"PUT /admin/brain/sweeps/weekly%2Dreview {"at":null,"cadenceHours":168,"enabled":true,"name":"Weekly review","#
                + #""steeringPrompt":"Look back.","temporalAnnotationPrimeDays":14}"#
        )
    }

    func testAGatewayWithoutARouteSaysSoRatherThanFailing() async throws {
        let client = try GatewaySettingsSession().client
        do {
            _ = try await client.storage()
            XCTFail("Expected notFound")
        } catch {
            XCTAssertEqual(error as? GatewayClient.Error, .notFound)
        }
    }

    func testAnswersWithUnknownStatesAndMissingFieldsStillDecode() throws {
        let storage: StorageSnapshot = try gatewayValue(#"{"pressure":{"state":"frozen"},"future":1}"#)
        XCTAssertFalse(storage.pending)
        XCTAssertTrue(storage.sourceTotals().isEmpty)
        let remote: RemoteAccess = try gatewayValue(#"{"mcpAddresses":[{"id":"satellite","reach":"orbit"}]}"#)
        XCTAssertEqual(remote.mcpAddresses?.first?.reach, "orbit")
        let device: TailscaleDevice = try gatewayValue(#"{"enabled":true,"connection":"dreaming"}"#)
        XCTAssertEqual(device.phase, .starting)
        let update: CodexRuntimeUpdate = try gatewayValue(#"{"operation":{"state":"polishing"}}"#)
        XCTAssertEqual(update.operation?.finished, false)
        let node: ConfigNode = try gatewayValue(#"{"kind":"colour","key":"accent","path":["accent"],"options":[1,2]}"#)
        XCTAssertNil(node.options)
    }

    // MARK: Claude Code

    func testClaudeCodeModelsAreOfferedForTheRolesTheyServe() throws {
        let status: ClaudeCodeBackendStatus = try gatewayValue(#"""
        {"type":"claude-code","installed":true,"status":"ok","loggedIn":true,"models":["opus","haiku"],
         "modelDetails":[{"id":"opus","name":"Opus"},{"id":"haiku","name":"Haiku"}],
         "modelRoles":{"opus":["agent","background-agent"],"haiku":["background-agent"]}}
        """#)
        XCTAssertEqual(status.state, .ready)
        XCTAssertEqual(status.models(for: "agent").map(\.id), ["opus"])
        XCTAssertEqual(status.models(for: "background-agent").map(\.name), ["Opus", "Haiku"])
        XCTAssertTrue(status.models(for: "embedder").isEmpty)
    }

    func testClaudeCodeSaysWhatIsMissing() throws {
        func state(_ json: String) throws -> ClaudeCodeBackendStatus.State {
            try gatewayValue(json, as: ClaudeCodeBackendStatus.self).state
        }
        XCTAssertEqual(try state(#"{"installed":false,"status":"unreachable"}"#), .notInstalled)
        XCTAssertEqual(try state(#"{"status":"probing"}"#), .checking)
        XCTAssertEqual(
            try state(#"{"installed":true,"status":"unreachable","runtime":{"version":"1.0","supported":false}}"#), .outdated
        )
        XCTAssertEqual(try state(#"{"installed":true,"status":"unreachable","loggedIn":false}"#), .signedOut)
        XCTAssertEqual(try state(#"{"installed":true,"status":"unreachable","loggedIn":true}"#), .unavailable)
    }
}
