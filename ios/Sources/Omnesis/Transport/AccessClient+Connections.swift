// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Where a connection moves: onto a level that exists, on the revision the owner was looking at, or onto a new one
/// that copies the permissions the connection has now.
public enum AccessLevelTarget: Equatable, Sendable {
    case existing(id: String, revision: Int)
    case new(name: String)
}

/// Managing a connection once it is approved, and the addresses a new one is made at.
extension AccessClient {
    public func renameConnection(id: String, name: String) async throws {
        struct Body: Encodable { let name: String }
        _ = try await dispatch(
            method: "PATCH",
            path: "/admin/access/principals/\(percentEncode(id))",
            body: encoder.encode(Body(name: name))
        )
    }

    /// Ends the connection's access. Answers false when it was already removed.
    public func removeConnection(id: String) async throws -> Bool {
        struct Body: Encodable { let kind = "principal"
            let id: String
        }
        struct Reply: Decodable { let revoked: Bool? }
        let data = try await dispatch(method: "POST", path: "/portal/api/access/revoke", body: encoder.encode(Body(id: id)))
        return try decodeOrThrow(Reply.self, from: data).revoked ?? true
    }

    /// The gateway refuses with `stale-revision` when the connection or the level changed since it was read.
    public func moveConnection(id: String, to target: AccessLevelTarget, expectedGrantRevision: Int) async throws {
        struct NewLevel: Encodable { let name: String }
        struct Body: Encodable {
            var levelId: String?
            var newLevel: NewLevel?
            let expectedGrantRevision: Int
            var expectedLevelRevision: Int?
        }
        var body = Body(expectedGrantRevision: expectedGrantRevision)
        switch target {
        case .existing(let levelId, let revision):
            body.levelId = levelId
            body.expectedLevelRevision = revision
        case .new(let name):
            body.newLevel = NewLevel(name: name)
        }
        _ = try await dispatch(
            method: "PUT",
            path: "/admin/access/connections/\(percentEncode(id))/level",
            body: encoder.encode(body)
        )
    }

    /// Puts an integration on an access level, or on none, which refuses its questions.
    public func setIntegrationLevel(deviceId: String, level: AccessLevelSummary?, stepUp: GatewayStepUp.Confirm?) async throws {
        _ = try await dispatch(
            method: "PUT",
            path: "/admin/access/devices/\(percentEncode(deviceId))/level",
            body: encoder.encode(IntegrationLevelBody(level: level)),
            stepUp: stepUp
        )
    }

    /// The certificate a computer at home trusts this gateway by, as PEM text.
    public func gatewayCertificate() async throws -> Data {
        try await dispatch(method: "GET", path: "/portal/api/access/certificate", body: nil)
    }

    public func allowHomeNetworkAgents(stepUp: GatewayStepUp.Confirm?) async throws {
        _ = try await dispatch(
            method: "PATCH",
            path: "/admin/remote-access",
            body: encoder.encode(["mcp": ["home": "on"]]),
            stepUp: stepUp
        )
    }

    public func agentTailscaleAddress() async throws -> AgentTailscaleAddress {
        try await decodeOrThrow(
            AgentTailscaleAddress.self,
            from: dispatch(method: "GET", path: "/admin/tailscale", body: nil)
        )
    }
}

private struct IntegrationLevelBody: Encodable {
    enum CodingKeys: String, CodingKey { case levelId, expectedLevelRevision }

    let level: AccessLevelSummary?

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        // `null` is the choice of no level, so it is written out.
        try values.encode(level?.id, forKey: .levelId)
        try values.encodeIfPresent(level?.revision, forKey: .expectedLevelRevision)
    }
}
