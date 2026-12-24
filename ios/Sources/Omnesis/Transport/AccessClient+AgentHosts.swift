// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The connections agent hosts call through, and the gateway addresses a host may be bound at.
public struct AccessHostIdentity: Decodable, Equatable, Sendable {
    public let bindings: [AccessHostBinding]
    public let audiences: [String]

    public init(bindings: [AccessHostBinding], audiences: [String]) {
        self.bindings = bindings
        self.audiences = audiences
    }

    enum CodingKeys: String, CodingKey { case bindings, audiences }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        bindings = try values.decodeIfPresent([AccessHostBinding].self, forKey: .bindings) ?? []
        audiences = try values.decodeIfPresent([String].self, forKey: .audiences) ?? []
    }
}

/// One connection bound to an agent host: who signs its calls, and the level each of its agents gets.
public struct AccessHostBinding: Decodable, Equatable, Identifiable, Sendable {
    /// One agent of the host acting for one person. No level denies it.
    public struct Agent: Decodable, Equatable, Identifiable, Sendable {
        public let id: String
        public let person: String
        public let agent: String
        public let levelId: String?
        public let levelName: String?
        /// Whether its level allows more than the connection's own, which is the most any call gets.
        public let beyondConnection: Bool?

        public init(id: String, person: String, agent: String, levelId: String?, levelName: String? = nil, beyondConnection: Bool? = nil) {
            self.id = id
            self.person = person
            self.agent = agent
            self.levelId = levelId
            self.levelName = levelName
            self.beyondConnection = beyondConnection
        }
    }

    /// The level every agent not named gets when it acts for `person`.
    public struct Default: Decodable, Equatable, Sendable {
        public let person: String
        public let levelId: String
        public let levelName: String?
        public let beyondConnection: Bool?

        public init(person: String, levelId: String, levelName: String? = nil, beyondConnection: Bool? = nil) {
            self.person = person
            self.levelId = levelId
            self.levelName = levelName
            self.beyondConnection = beyondConnection
        }
    }

    public let connectionId: String
    public let issuer: String
    public let audience: String
    public let state: String?
    public let agents: [Agent]?
    public let defaults: [Default]?

    public var id: String {
        connectionId
    }

    /// Nothing calls through an expired connection, and it can only be narrowed.
    public var isExpired: Bool {
        state == "expired"
    }

    public init(
        connectionId: String,
        issuer: String,
        audience: String,
        state: String? = "active",
        agents: [Agent] = [],
        defaults: [Default] = []
    ) {
        self.connectionId = connectionId
        self.issuer = issuer
        self.audience = audience
        self.state = state
        self.agents = agents
        self.defaults = defaults
    }
}

/// What the gateway found when it read an agent host's published keys.
public struct AccessHostCheck: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let keys: Int?
    public let reason: String?

    public init(ok: Bool, keys: Int? = nil, reason: String? = nil) {
        self.ok = ok
        self.keys = keys
        self.reason = reason
    }
}

/// Where an agent host receives the watch firings of its agents that registered no webhook of their own.
public struct AccessConnectionHook: Decodable, Equatable, Sendable {
    public let url: String
    public let host: String?
    public let suspended: Bool?
    public let lastDeliveryAt: Int64?
    public let lastError: String?
    /// Whether the secret replaced last still signs beside the new one.
    public let previousSecretSigning: Bool?

    public init(
        url: String,
        host: String? = nil,
        suspended: Bool? = nil,
        lastDeliveryAt: Int64? = nil,
        lastError: String? = nil,
        previousSecretSigning: Bool? = nil
    ) {
        self.url = url
        self.host = host
        self.suspended = suspended
        self.lastDeliveryAt = lastDeliveryAt
        self.lastError = lastError
        self.previousSecretSigning = previousSecretSigning
    }
}

/// A saved hook. `secret` is present when the gateway made one, and is never answered again.
public struct AccessConnectionHookSaved: Decodable, Equatable, Sendable {
    public let hook: AccessConnectionHook
    public let secret: String?
}

public struct AccessConnectionHookTest: Decodable, Equatable, Sendable {
    public let delivered: Bool
    public let host: String?
    public let status: Int?
    public let failure: String?

    public init(delivered: Bool, host: String?, status: Int? = nil, failure: String? = nil) {
        self.delivered = delivered
        self.host = host
        self.status = status
        self.failure = failure
    }
}

extension AccessClient {
    /// A gateway that predates agent hosts answers `notFound`.
    public func hostIdentity() async throws -> AccessHostIdentity {
        try await decodeOrThrow(
            AccessHostIdentity.self,
            from: dispatch(method: "GET", path: "/admin/access/host-identity", body: nil)
        )
    }

    /// Reads the keys an agent host publishes, before anything depends on them.
    public func checkHost(issuer: String) async throws -> AccessHostCheck {
        try await decodeOrThrow(
            AccessHostCheck.self,
            from: dispatch(method: "POST", path: "/admin/access/host-identity/check", body: encoder.encode(["issuer": issuer]))
        )
    }

    /// Binds the connection to a host. Naming another host or address removes every agent level and default.
    public func bindHost(connectionId: String, issuer: String, audience: String) async throws {
        _ = try await dispatch(
            method: "PUT",
            path: hostPath(connectionId, "host-identity"),
            body: encoder.encode(["issuer": issuer, "audience": audience])
        )
    }

    public func unbindHost(connectionId: String, stepUp: GatewayStepUp.Confirm?) async throws {
        _ = try await dispatch(method: "DELETE", path: hostPath(connectionId, "host-identity"), body: nil, stepUp: stepUp)
    }

    /// Gives one agent a level for the person it acts for; nil denies it.
    public func setHostAgent(
        connectionId: String,
        person: String,
        agent: String,
        levelId: String?,
        stepUp: GatewayStepUp.Confirm?
    ) async throws {
        // `null` denies the agent, so the key is always written.
        let body: [String: String?] = ["person": person, "agent": agent, "levelId": levelId]
        _ = try await dispatch(
            method: "PUT",
            path: hostPath(connectionId, "host-agents"),
            body: encoder.encode(body),
            stepUp: stepUp
        )
    }

    /// Removes an agent's own entry. The gateway refuses with `default-would-apply` when that would hand the agent
    /// its person's default, unless `acceptingDefault` says that is meant.
    public func removeHostAgent(id: String, acceptingDefault: Bool, stepUp: GatewayStepUp.Confirm?) async throws {
        _ = try await dispatch(
            method: "DELETE",
            path: "/admin/access/host-agents/\(percentEncode(id))" + (acceptingDefault ? "?fallback=default" : ""),
            body: nil,
            stepUp: stepUp
        )
    }

    public func setHostDefault(connectionId: String, person: String, levelId: String, stepUp: GatewayStepUp.Confirm?) async throws {
        _ = try await dispatch(
            method: "PUT",
            path: hostPath(connectionId, "host-agent-default"),
            body: encoder.encode(["person": person, "levelId": levelId]),
            stepUp: stepUp
        )
    }

    public func clearHostDefault(connectionId: String, person: String) async throws {
        _ = try await dispatch(
            method: "DELETE",
            path: hostPath(connectionId, "host-agent-default") + "?person=\(percentEncode(person))",
            body: nil
        )
    }

    /// The connection's watch hook, or nil when it has none. `notFound` while Watches is off and none is set.
    public func connectionHook(connectionId: String) async throws -> AccessConnectionHook? {
        struct Reply: Decodable { let hook: AccessConnectionHook? }
        let data = try await dispatch(method: "GET", path: hostPath(connectionId, "hook"), body: nil)
        return try decodeOrThrow(Reply.self, from: data).hook
    }

    public func setConnectionHook(
        connectionId: String,
        url: String,
        stepUp: GatewayStepUp.Confirm?
    ) async throws
        -> AccessConnectionHookSaved {
        let data = try await dispatch(
            method: "PUT", path: hostPath(connectionId, "hook"), body: encoder.encode(["url": url]), stepUp: stepUp
        )
        return try decodeOrThrow(AccessConnectionHookSaved.self, from: data)
    }

    /// Replaces the signing secret. The old one keeps signing beside it for a day.
    public func rotateConnectionHook(connectionId: String, stepUp: GatewayStepUp.Confirm?) async throws -> AccessConnectionHookSaved {
        let data = try await dispatch(method: "POST", path: hostPath(connectionId, "hook/rotate"), body: nil, stepUp: stepUp)
        return try decodeOrThrow(AccessConnectionHookSaved.self, from: data)
    }

    public func testConnectionHook(connectionId: String) async throws -> AccessConnectionHookTest {
        struct Reply: Decodable { let result: AccessConnectionHookTest }
        let data = try await dispatch(method: "POST", path: hostPath(connectionId, "hook/test"), body: nil)
        return try decodeOrThrow(Reply.self, from: data).result
    }

    public func removeConnectionHook(connectionId: String) async throws {
        _ = try await dispatch(method: "DELETE", path: hostPath(connectionId, "hook"), body: nil)
    }

    private func hostPath(_ connectionId: String, _ leaf: String) -> String {
        "/admin/access/connections/\(percentEncode(connectionId))/\(leaf)"
    }
}
