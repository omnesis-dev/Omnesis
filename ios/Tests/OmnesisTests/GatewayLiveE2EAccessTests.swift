// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The agents connected to a gateway and what each may do, against a live gateway.
final class GatewayLiveE2EAccessTests: GatewayLiveE2ECase {
    private var access: AccessClient {
        AccessClient(baseURL: baseURL, token: token, session: session)
    }

    private func grant(of connectionId: String) async throws -> AccessGrantSummary {
        let principal = try await access.overview().principals.first { $0.id == connectionId }
        return try XCTUnwrap(principal?.grants.first { $0.revokedAt == nil })
    }

    private func level(_ id: String?) async throws -> AccessLevelSummary? {
        try await access.overview().levels.first { $0.id == id }
    }

    /// The gateway gives an agent host three seconds to answer, which a busy test machine can
    /// use up by itself. A host that did not answer is asked again, as its owner would.
    private func checkedHost(_ issuer: String) async throws -> AccessHostCheck {
        var checked = try await access.checkHost(issuer: issuer)
        for _ in 0 ..< 4 where checked.reason == "unreachable" {
            try await Task.sleep(for: .seconds(1))
            checked = try await access.checkHost(issuer: issuer)
        }
        return checked
    }

    func testTheOverviewSaysWhereAgentsConnect() async throws {
        let overview = try await access.overview()
        XCTAssertTrue(overview.principals.contains {
            $0.id == fixture.keeperConnectionId && $0.name == "Fictional mail assistant"
        })
        XCTAssertTrue(overview.levels.contains { $0.connectionCount > 0 && !$0.rules.isEmpty })
        let oauth = try XCTUnwrap(overview.oauth)
        XCTAssertTrue(oauth.resource.hasSuffix("/mcp"))
        XCTAssertEqual(oauth.resources?.isEmpty, false)
        XCTAssertEqual(oauth.certificate?.kind, "self-signed")
        XCTAssertEqual(oauth.thisComputer?.state, "listening")
        let certificate = try await access.gatewayCertificate()
        XCTAssertTrue(certificate.starts(with: Data("-----BEGIN CERTIFICATE-----".utf8)))
        let tailscale = try await refusal { try await access.agentTailscaleAddress() }
        XCTAssertEqual(tailscale.status, 404)
    }

    func testAConnectionIsRenamedAndMovedBetweenLevels() async throws {
        let spare = fixture.spareConnectionId
        let before = try await required(access.overview().principals.first { $0.id == spare }).name
        try await access.renameConnection(id: spare, name: "Fictional night assistant")
        let renamed = try await access.overview().principals.first { $0.id == spare }
        XCTAssertEqual(renamed?.name, "Fictional night assistant")
        try await access.renameConnection(id: spare, name: before)

        let grant = try await grant(of: spare)
        let home = try await required(level(grant.levelId))
        try await access.moveConnection(id: spare, to: .new(name: "Fictional reading level"), expectedGrantRevision: grant.revision)
        let moved = try await self.grant(of: spare)
        XCTAssertNotEqual(moved.levelId, home.id)
        let own = try await required(level(moved.levelId))
        XCTAssertEqual(own.name, "Fictional reading level")
        let stale = try await refusal {
            try await access.moveConnection(
                id: spare,
                to: .existing(id: home.id, revision: home.revision),
                expectedGrantRevision: grant.revision + 1000
            )
        }
        XCTAssertEqual(stale.status, 409)
        XCTAssertEqual(stale.code, "stale-revision")
        let current = try await required(level(home.id))
        try await access.moveConnection(
            id: spare,
            to: .existing(id: home.id, revision: current.revision),
            expectedGrantRevision: moved.revision
        )
        let returned = try await self.grant(of: spare)
        XCTAssertEqual(returned.levelId, home.id)
        try await access.deleteLevel(id: own.id)
        let deleted = try await level(own.id)
        XCTAssertNil(deleted)
    }

    func testAConnectionCallsForTheAgentsOfItsHost() async throws {
        let spare = fixture.spareConnectionId
        let issuer = fixture.hostIssuer
        let checked = try await checkedHost(issuer)
        XCTAssertTrue(checked.ok, "\(checked)")
        XCTAssertEqual(checked.keys, 1)
        let identity = try await access.hostIdentity()
        XCTAssertTrue(identity.bindings.isEmpty)
        try await access.bindHost(connectionId: spare, issuer: issuer, audience: XCTUnwrap(identity.audiences.first))
        let level = try await required(access.overview().levels.first { $0.connectionCount > 0 })
        let person = "maya.reeves@example.com"
        try await access.setHostAgent(
            connectionId: spare, person: person, agent: "instance:planner", levelId: level.id, stepUp: noPasskey
        )
        try await access.setHostDefault(connectionId: spare, person: person, levelId: level.id, stepUp: noPasskey)
        let binding = try await required(access.hostIdentity().bindings.first)
        XCTAssertEqual(binding.connectionId, spare)
        XCTAssertEqual(binding.issuer, issuer)
        let agent = try XCTUnwrap(binding.agents?.first)
        XCTAssertEqual(agent.agent, "instance:planner")
        XCTAssertEqual(agent.levelName, level.name)
        XCTAssertEqual(binding.defaults?.first?.person, person)

        let refused = try await refusal {
            try await access.removeHostAgent(id: agent.id, acceptingDefault: false, stepUp: noPasskey)
        }
        XCTAssertEqual(refused.code, "default-would-apply")
        try await access.removeHostAgent(id: agent.id, acceptingDefault: true, stepUp: noPasskey)
        try await access.clearHostDefault(connectionId: spare, person: person)
        let emptied = try await access.hostIdentity().bindings.first
        XCTAssertEqual(emptied?.agents ?? [], [])
        XCTAssertEqual(emptied?.defaults ?? [], [])
        try await access.unbindHost(connectionId: spare, stepUp: noPasskey)
        let after = try await access.hostIdentity()
        XCTAssertTrue(after.bindings.isEmpty)
    }

    func testAConnectionReportsToAWebhook() async throws {
        let keeper = fixture.keeperConnectionId
        let before = try await access.connectionHook(connectionId: keeper)
        XCTAssertNil(before)
        let url = "\(fixture.receiverOrigin)/connection"
        let saved = try await access.setConnectionHook(connectionId: keeper, url: url, stepUp: noPasskey)
        XCTAssertEqual(saved.secret?.isEmpty, false)
        let set = try await access.connectionHook(connectionId: keeper)
        XCTAssertEqual(set?.url, url)
        let rotated = try await access.rotateConnectionHook(connectionId: keeper, stepUp: noPasskey)
        XCTAssertNotEqual(rotated.secret, saved.secret)
        let tested = try await access.testConnectionHook(connectionId: keeper)
        XCTAssertTrue(tested.delivered, "\(tested)")
        try await access.removeConnectionHook(connectionId: keeper)
        let after = try await access.connectionHook(connectionId: keeper)
        XCTAssertNil(after)
    }

    func testAHomeNetworkAgentIsLetIn() async throws {
        try await access.allowHomeNetworkAgents(stepUp: noPasskey)
        let opened = try await access.overview()
        _ = try await admin.setMcpReach(address: "home", reach: "off", stepUp: noPasskey)
        XCTAssertEqual(opened.oauth?.homeNetwork?.allowed, true)
        let closed = try await access.overview()
        XCTAssertEqual(closed.oauth?.homeNetwork?.allowed, false)
    }

    func testAnIntegrationIsPairedOntoALevel() async throws {
        let level = try await required(access.overview().levels.first)
        let pairing = try await admin.createPairing(
            kind: "integration",
            name: "Fictional workshop agent",
            accessLevelId: level.id,
            stepUp: noPasskey
        )
        XCTAssertFalse(pairing.pairingCode.isEmpty)
        XCTAssertGreaterThan(Double(pairing.expiresAt), Date().timeIntervalSince1970 * 1000)
        // Only an agent device has a level, and this phone is not one.
        let refused = try await refusal {
            try await access.setIntegrationLevel(deviceId: deviceId, level: level, stepUp: noPasskey)
        }
        XCTAssertGreaterThanOrEqual(refused.status, 400)
    }

    func testARemovedConnectionLosesItsAccess() async throws {
        let leaving = fixture.leavingConnectionId
        let removed = try await access.removeConnection(id: leaving)
        XCTAssertTrue(removed)
        let overview = try await access.overview()
        XCTAssertFalse(overview.principals.contains { $0.id == leaving && $0.revokedAt == nil })
        let again = try await access.removeConnection(id: leaving)
        XCTAssertFalse(again)
    }
}
