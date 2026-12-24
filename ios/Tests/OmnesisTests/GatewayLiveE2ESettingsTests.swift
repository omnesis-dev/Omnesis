// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The gateway's own settings, against a live gateway.
final class GatewayLiveE2ESettingsTests: GatewayLiveE2ECase {
    func testStandingInstructionsKeepTheirVersion() async throws {
        let none = try await admin.standingInstructions()
        XCTAssertFalse(none.exists)
        XCTAssertNil(none.updatedAt)
        XCTAssertGreaterThan(none.maxBytes ?? 0, 0)
        _ = try await admin.saveStandingInstructions("Answer in French.", expectedUpdatedAt: nil)
        let first = try await admin.standingInstructions()
        XCTAssertEqual(first.content?.contains("Answer in French."), true)
        _ = try await admin.saveStandingInstructions("Answer in Italian.", expectedUpdatedAt: first.updatedAt)
        let second = try await admin.standingInstructions()
        XCTAssertEqual(second.content?.contains("Answer in Italian."), true)
        let stale = try await refusal {
            try await admin.saveStandingInstructions("Answer in Spanish.", expectedUpdatedAt: 1)
        }
        XCTAssertEqual(stale.status, 409)
        let kept = try await admin.standingInstructions()
        XCTAssertEqual(kept, second)
        _ = try await admin.deleteStandingInstructions(expectedUpdatedAt: second.updatedAt)
        let deleted = try await admin.standingInstructions()
        XCTAssertFalse(deleted.exists)
    }

    func testStorageIsMeasuredAndLimited() async throws {
        _ = try await admin.measureStorage()
        let measured = try await eventually("the storage totals") {
            try await admin.storage()
        } until: { $0.logical?.sources.isEmpty == false }
        XCTAssertGreaterThan(measured.physical?.totalBytes ?? 0, 0)
        XCTAssertEqual(measured.physical?.stores?.allSatisfy { !$0.id.isEmpty && $0.bytes != nil }, true)
        XCTAssertEqual(measured.pressure.volumes?.allSatisfy { $0.totalBytes > 0 && $0.availableBytes > 0 }, true)
        let source = try XCTUnwrap(measured.logical?.sources.first { $0.sourceId.hasPrefix("gmail:") })
        XCTAssertGreaterThan(source.payloadBytes, 0)
        XCTAssertEqual(source.months?.isEmpty, false)

        let limit: Int64 = 500_000_000_000
        let limited = try await admin.setStorageLimit(limit)
        XCTAssertEqual(limited.policy?.maxBytes, limit)
        let unlimited = try await admin.setStorageLimit(nil)
        XCTAssertNil(unlimited.policy?.maxBytes)
        let retained = try await admin.setStorageRetention(sourceId: source.sourceId, maxAgeDays: 36000)
        XCTAssertEqual(retained.retention?.first { $0.sourceId == source.sourceId }?.maxAgeDays, 36000)
        let forever = try await admin.setStorageRetention(sourceId: source.sourceId, maxAgeDays: nil)
        XCTAssertNil(forever.retention?.first { $0.sourceId == source.sourceId }?.maxAgeDays)
    }

    func testStorageIsTrimmedAndCleaned() async throws {
        let sources = try await admin.listSources()
        let source = try XCTUnwrap(sources.first { $0.id.hasPrefix("gmail:") }).id
        let longAgo = Date(timeIntervalSince1970: 978_307_200)
        try await admin.trimStorage(sourceId: source, before: longAgo)
        let trimmed = try await eventually("the trim") {
            try await admin.storage().trimJobs?.first { $0.sourceId == source }
        } until: { $0?.active == false }
        XCTAssertEqual(trimmed?.deleted, 0)

        try await admin.startStorageCleanup(target: .conversations, before: longAgo, keepNewest: false)
        let cleaned = try await eventually("the cleanup") {
            try await admin.storage().cleanupJobs?.first { $0.target == "conversations" }
        } until: { $0?.active == false }
        let job = try XCTUnwrap(cleaned)
        XCTAssertEqual(job.removed, 0)
        // Cancelling a job that has ended leaves it as it was, or is refused.
        do {
            _ = try await admin.cancelStorageCleanup(id: job.id)
        } catch GatewayClient.Error.serverError {}
        let after = try await admin.storage().cleanupJobs?.first { $0.id == job.id }
        XCTAssertEqual(after?.state, job.state)
    }

    func testTheGatewaySaysWhatItRuns() async throws {
        let version = try await required(admin.runningGatewayVersion())
        XCTAssertNotNil(version.range(of: #"^\d+\.\d+\.\d+"#, options: .regularExpression), version)
        let update = try await admin.hostUpdate()
        XCTAssertNil(update.operation)
        // A test gateway never reports, whatever the setting says.
        let statistics = try await admin.installationStatistics()
        XCTAssertFalse(statistics.enabled)
        XCTAssertEqual(statistics.forcedDisabled, true)
        let wanted = try XCTUnwrap(statistics.configuredEnabled)
        let changed = try await admin.setInstallationStatistics(enabled: !wanted)
        XCTAssertEqual(changed.configuredEnabled, !wanted)
        let restored = try await admin.setInstallationStatistics(enabled: wanted)
        XCTAssertEqual(restored.configuredEnabled, wanted)
        let codex = try await admin.codexRuntimeUpdate()
        XCTAssertNil(codex.operation)
        let attestation = try await refusal { try await admin.backendAttestation(key: "verdicts", verifyAgain: false) }
        XCTAssertEqual(attestation.status, 400)
    }

    func testTheSearchIndexIsRebuilt() async throws {
        let index = try await admin.searchIndex()
        XCTAssertEqual(index.model?.name?.isEmpty, false)
        if index.state == "model-missing" {
            // A host without the model file has no vectors to rebuild, and says so.
            XCTAssertEqual(index.enabled, false)
            return
        }
        XCTAssertEqual(index.enabled, true)
        XCTAssertGreaterThan(index.totalGatewayDocs ?? 0, 0)
        try await admin.rebuildSearchIndex(immediate: false)
        _ = try await eventually("the rebuilt index") {
            try await admin.searchIndex()
        } until: { $0.indexVersions?.building == nil }
    }

    func testASweepIsWrittenForkedAndDeleted() async throws {
        _ = try await admin.setLabFeature("brain", enabled: true)
        let offered = try await admin.sweeps()
        let system = try XCTUnwrap(offered.items.first { $0.hasSystemVersion == true })
        XCTAssertEqual(system.steeringPrompt?.isEmpty, false)
        XCTAssertNotNil(system.stats?.runs)

        var draft = SweepDraft()
        draft.id = "fictional-weekly"
        draft.name = "Fictional weekly"
        draft.steeringPrompt = "Look for open invitations."
        let saved = try await admin.saveSweep(draft).items.first { $0.id == draft.id }
        XCTAssertEqual(saved?.days, 7)
        XCTAssertEqual(saved?.enabled, true)
        XCTAssertEqual(saved?.editable, true)
        let disabled = try await admin.setSweep(id: draft.id, enabled: false).items.first { $0.id == draft.id }
        XCTAssertEqual(disabled?.enabled, false)
        let deleted = try await admin.deleteSweepFile(id: draft.id)
        XCTAssertFalse(deleted.items.contains { $0.id == draft.id })

        let forked = try await admin.forkSweep(id: system.id).items.first { $0.id == system.id }
        XCTAssertEqual(forked?.modified, true)
        let reset = try await admin.deleteSweepFile(id: system.id).items.first { $0.id == system.id }
        XCTAssertEqual(reset?.modified, false)
        _ = try await admin.setLabFeature("brain", enabled: false)
    }

    func testAConfigurationValueIsSetAndCleared() async throws {
        let schema = try await admin.configurationSchema()
        let gateway = try XCTUnwrap(schema.children?.first { $0.key == "gateway" })
        XCTAssertEqual(gateway.children?.contains { $0.path == ["gateway", "publicBaseUrl"] }, true)
        XCTAssertEqual(schema.children?.allSatisfy { !$0.kind.isEmpty && $0.description?.isEmpty == false }, true)

        let url = "https://omnesis.example.com"
        let before = try await admin.gatewayConfiguration()
        XCTAssertNil(address(before))
        try await admin.setOwnAddress(url)
        let set = try await admin.gatewayConfiguration()
        XCTAssertEqual(address(set), .string(url))
        let reach = try await admin.remoteAccess()
        XCTAssertEqual(reach.publicBaseUrl?.configured, url)
        let cleared = try await admin.patchConfiguration(.object(["gateway": .object(["publicBaseUrl": .null])]))
        XCTAssertNil(address(cleared))
        let refused = try await refusal {
            try await admin.patchConfiguration(.object(["gateway": .object(["publicBaseUrl": .int(7)])]))
        }
        XCTAssertEqual(refused.status, 400)
    }

    private func address(_ configuration: GatewayConfiguration) -> JSONValue? {
        guard case .object(let root) = configuration.config, case .object(let gateway) = root["gateway"] else { return nil }
        return gateway["publicBaseUrl"]
    }

    func testWaysToReachTheGatewayAreChosen() async throws {
        let reach = try await admin.remoteAccess()
        let first = try XCTUnwrap(reach.first)
        let other = first == "relay" ? "tailscale" : "relay"
        let changed = try await admin.setFirstWay(other)
        XCTAssertEqual(changed.first, other)
        let restored = try await admin.setFirstWay(first)
        XCTAssertEqual(restored.first, first)

        XCTAssertNotNil(reach.mcpAddresses?.first { $0.id == "home" })
        let opened = try await admin.setMcpReach(address: "home", reach: "on", stepUp: noPasskey)
        XCTAssertEqual(opened.mcpAddresses?.first { $0.id == "home" }?.reach, "on")
        let closed = try await admin.setMcpReach(address: "home", reach: "off", stepUp: noPasskey)
        XCTAssertEqual(closed.mcpAddresses?.first { $0.id == "home" }?.reach, "off")

        let relay = try await admin.cloudRelayStatus()
        XCTAssertEqual(relay.serviceConfigured, false)
        XCTAssertEqual(relay.tunnel?.state, "disabled")
        // Nothing is linked, so no new device could ask and the choice is refused.
        let asking = try await refusal { try await admin.setNewDevicePolicy("ask", stepUp: noPasskey) }
        XCTAssertEqual(asking.code, "NO_WAY_TO_ASK")

        let checked = try await admin.checkAddress(baseURL.absoluteString)
        XCTAssertEqual(checked.steps?.isEmpty, false)
        // Whether this machine runs Tailscale is its own business; the answer only has to be readable.
        let host = try await admin.hostTailscale()
        XCTAssertFalse(host.state.isEmpty)
        let device = try await refusal { try await admin.tailscaleDevice() }
        XCTAssertEqual(device.status, 404)
    }
}
