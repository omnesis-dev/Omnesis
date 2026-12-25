// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Who a change to an access level reaches: its live connections and its integrations.
struct AccessLevelUsage: Equatable {
    var connectionCount: Int
    var connections: [String]
    var integrations: [String]
    /// How many agents and defaults of agent hosts get the level.
    var hostUses = 0

    init(level: AccessLevelSummary, overview: AccessOverview, hostUses: Int = 0) {
        self.hostUses = hostUses
        connectionCount = level.connectionCount
        let names = overview.principals.filter { $0.revokedAt == nil }.flatMap { principal in
            principal.grants.filter { $0.revokedAt == nil && $0.levelId == level.id }.map { _ in principal.name }
        }
        connections = names.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
        integrations = (level.devices ?? []).map(\.name)
    }

    /// The agents a document's access check lists on a level, in the gateway's order: its connections, and the
    /// paired devices that answer under it.
    init(agents: [DocumentAccessAudit.Agent]) {
        let names = agents.filter { $0.kind != "device" }.map(\.name)
        connections = names
        connectionCount = names.count
        integrations = agents.filter { $0.kind == "device" }.map(\.name)
    }

    var inUse: Bool {
        connectionCount > 0 || !integrations.isEmpty
    }

    /// Why the level cannot be deleted yet, or nil when nothing uses it.
    var deletionBlock: String? {
        guard inUse else {
            return hostUses == 0
                ? nil
                : String(localized: "Move the agent host grants and defaults that use it to another level first.")
        }
        if integrations.isEmpty { return String(localized: "Move or remove its connections first.") }
        if connectionCount == 0 { return String(localized: "Move its integrations to another access level first.") }
        return accessLevelInUseDeletionMessage
    }
}

/// One connection under an access level, as the Access page lists it: its name, the app it signed in from, when it
/// was last used and whether it is live access right now. The portal's Connected agents rows carry the same facts.
struct AccessLevelConnection: Equatable, Identifiable {
    let id: String
    /// The connection the row opens; `id` names its access.
    let connectionId: String
    let name: String
    /// The name the app reported for itself on the connection's most recently used sign-in that carries one.
    let clientName: String?
    let lastUsedAt: Int64?
    /// Whether the connection can read now: its permissions have not expired and one of its sign-ins is active,
    /// or it was approved and has not signed in yet. A signed-out, pending or expired connection is not.
    let isActive: Bool
    /// Why it is not, in a word or two.
    var inactiveLabel: String?

    /// What it is waiting for when it cannot read, then "Signed in from <app> · Last used <when>", or only the last use when no sign-in
    /// names its app.
    var detail: String {
        [isActive ? nil : inactiveLabel, clientName.map(AccessConnectionCopy.signedInFrom), AccessConnectionCopy.lastUsed(lastUsedAt)]
            .compactMap(\.self)
            .joined(separator: " · ")
    }
}

extension AccessLevelConnection {
    /// A connection the Access page lists under no level.
    init(detail: AccessConnectionDetail) {
        self.init(
            id: detail.grant.id,
            connectionId: detail.id,
            name: detail.name,
            clientName: detail.clientName,
            lastUsedAt: detail.lastUsedAt,
            isActive: detail.state == .active || (detail.state == .pending && detail.signIns.isEmpty),
            inactiveLabel: detail.state.label
        )
    }
}

/// The connections on `level` that have not been removed, by name: the ones `AccessLevelUsage` names, expired ones
/// included. `nowMillis` only decides which have expired.
func accessLevelConnections(level: AccessLevelSummary, overview: AccessOverview, nowMillis: Int64) -> [AccessLevelConnection] {
    let rows = overview.principals.filter { $0.revokedAt == nil }.flatMap { principal in
        principal.grants.filter { $0.revokedAt == nil && $0.levelId == level.id }.map { grant in
            let signIns = grant.credentials.filter { $0.revokedAt == nil }
            let byUse = signIns.sorted { ($0.lastUsedAt ?? Int64.min) > ($1.lastUsedAt ?? Int64.min) }
            let clientName = byUse.lazy.compactMap { $0.clientName.flatMap(accessConnectionTrimmedName) }.first
            let expired = grant.expiresAt.map { $0 <= nowMillis } ?? false
            let signedIn = signIns.isEmpty ? grant.credentials.isEmpty : signIns.contains { $0.status != "pending" }
            return AccessLevelConnection(
                id: grant.id,
                connectionId: principal.id,
                name: principal.name,
                clientName: clientName,
                lastUsedAt: signIns.compactMap(\.lastUsedAt).max(),
                isActive: !expired && signedIn,
                inactiveLabel: AccessConnectionDetail(id: principal.id, overview: overview, nowMillis: nowMillis)?.state.label
            )
        }
    }
    return rows.sorted { lhs, rhs in
        let order = lhs.name.localizedCaseInsensitiveCompare(rhs.name)
        return order == .orderedSame ? lhs.id < rhs.id : order == .orderedAscending
    }
}

/// When a saved change takes effect for the agents that use the level.
let accessLevelImpactDetail = String(localized: "Connected agents receive the new permissions when they refresh.") + " "
    + String(localized: "They do not need to reconnect.")

let accessLevelInUseDeletionMessage = String(localized: "Move its connections and integrations off it first.")

/// How a refused access-level deletion is presented. A level that is already gone needs no message.
func accessLevelDeletionFailureMessage(_ error: Error) -> String? {
    if error as? GatewayClient.Error == .forbidden { return accessLevelPortalGuidance }
    if error as? GatewayClient.Error == .notFound { return nil }
    if accessLevelMutationCode(error) == "level-in-use" { return accessLevelInUseDeletionMessage }
    return String(localized: "The access level could not be deleted.")
}
