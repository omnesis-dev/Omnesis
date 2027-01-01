// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// One connection as its own page shows it, and the rules behind managing it. UIKit-free so the `swift test` lane
// covers it; the portal's connection menu and Android follow the same rules.

struct AccessConnectionDetail: Equatable, Identifiable {
    enum State: Equatable { case active, pending, signedOut, expired }

    /// The principal's id, which every management route addresses the connection by.
    let id: String
    let name: String
    let state: State
    let grant: AccessGrantSummary
    let level: AccessLevelSummary?
    /// The sign-ins that have not been revoked, newest first.
    let signIns: [AccessCredentialSummary]

    /// The app it signed in with, as it names itself on the newest sign-in that carries a name.
    var clientName: String? {
        signIns.lazy.compactMap { $0.clientName.flatMap(accessConnectionTrimmedName) }.first
    }

    var lastUsedAt: Int64? {
        signIns.compactMap(\.lastUsedAt).max()
    }

    /// Whether it can still be moved or bound. An expired connection is only renamed or removed.
    var isLive: Bool {
        state != .expired
    }

    init?(id: String, overview: AccessOverview, nowMillis: Int64) {
        guard let principal = overview.principals.first(where: { $0.id == id && $0.revokedAt == nil }),
              let grant = principal.grants.first(where: { $0.revokedAt == nil }) else { return nil }
        self.id = principal.id
        name = principal.name
        self.grant = grant
        level = overview.levels.first { $0.id == grant.levelId }
        signIns = grant.credentials.filter { $0.revokedAt == nil }.sorted { ($0.createdAt ?? 0) > ($1.createdAt ?? 0) }
        if let expiresAt = grant.expiresAt, expiresAt <= nowMillis {
            state = .expired
        } else if signIns.contains(where: { $0.status != "pending" }) {
            state = .active
        } else {
            state = signIns.isEmpty && !grant.credentials.isEmpty ? .signedOut : .pending
        }
    }

    /// The level that goes unused once this connection is removed, which its removal offers to delete too.
    /// `hostUses` counts the agents and defaults of hosts that get each level.
    func levelLeftUnused(hostUses: [String: Int]) -> AccessLevelSummary? {
        guard let level, (level.devices ?? []).isEmpty, hostUses[level.id] == nil,
              level.connectionCount - (isLive ? 1 : 0) <= 0 else { return nil }
        return level
    }
}

/// The connections no listed level accounts for, so that no access is ever left off the Access page.
func accessUnlistedConnections(_ overview: AccessOverview, nowMillis: Int64) -> [AccessConnectionDetail] {
    let known = Set(overview.levels.map(\.id))
    return overview.principals
        .filter { principal in
            principal.kind == "interactive" && principal.revokedAt == nil
                && principal.grants.contains { $0.revokedAt == nil && !($0.levelId.map(known.contains) ?? false) }
        }
        .compactMap { AccessConnectionDetail(id: $0.id, overview: overview, nowMillis: nowMillis) }
        .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
}

/// The first name a new level can take: `base`, then `base 2`, `base 3`…, cut so the number fits.
func accessFreeLevelName(_ base: String, levels: [AccessLevelSummary]) -> String {
    let root = accessConnectionClampedName(base.trimmingCharacters(in: .whitespacesAndNewlines))
    var candidate = root
    var suffix = 2
    while accessLevelNameProblem(candidate, id: "new", levels: levels) == accessLevelNameTakenMessage {
        let tail = " \(suffix)"
        candidate = accessAuthorizationPrefix(root, maxUTF16Length: accessConnectionNameMaxLength - tail.utf16.count) + tail
        suffix += 1
    }
    return candidate
}

/// The levels an integration can be put on: those that answer questions, by name.
func accessLevelsForIntegrations(_ overview: AccessOverview) -> [AccessLevelSummary] {
    accessLevelsByName(overview).filter { accessCapabilityHoldings(rules: $0.rules).answer }
}

/// What an integration's questions meet once it redeems its code.
enum IntegrationAnswers: Equatable {
    case chosen(level: String)
    case kept(level: String)
    /// It keeps its level, whose name could not be read.
    case keptUnread
    case refused

    /// `chosen` is the level a new integration's code was made with; `keptLevelId` the one a repaired integration
    /// holds. Questions are refused on no level, and on one that is gone or cannot answer. `overview` is nil when
    /// the levels could not be read.
    init(chosen: AccessLevelSummary?, keptLevelId: String?, overview: AccessOverview?) {
        if let chosen {
            self = .chosen(level: chosen.name)
        } else if let keptLevelId {
            guard let overview else {
                self = .keptUnread
                return
            }
            let level = accessLevelsForIntegrations(overview).first { $0.id == keptLevelId }
            self = level.map { .kept(level: $0.name) } ?? .refused
        } else {
            self = .refused
        }
    }

    var sentence: String {
        switch self {
        case .chosen(let level):
            String(localized: "Its answers use the access level “\(level)”.")
        case .kept(let level):
            String(localized: "It comes back on the access level “\(level)”.")
        case .keptUnread:
            String(localized: "It keeps the access level it already has.")
        case .refused:
            String(localized: "Its questions are refused until you choose its access level on its page in Devices.")
        }
    }
}

/// Why an access action failed, in the owner's words, or nil when they closed the passkey page themselves.
/// `known` words the gateway's own refusal names; a sentence of the gateway's passes through; anything else is
/// `fallback`.
func accessActionFailure(_ error: Error, known: [String: String] = [:], fallback: String) -> String? {
    if error is CancellationError { return nil }
    if let stepUp = error as? GatewayStepUpError {
        return switch stepUp {
        case .cancelled: nil
        case .notConfirmed: String(localized: "The passkey confirmation did not finish, so nothing changed.")
        case .unavailable: String(localized: "This change can only be made on the computer running Omnesis right now.")
        case .unexpectedResponse: fallback
        }
    }
    guard let error = error as? GatewayClient.Error else { return fallback }
    switch StepUpRefusal(error) {
    case .unavailable: return String(localized: "This change can only be made on the computer running Omnesis right now.")
    case .required: return String(localized: "The passkey confirmation did not finish, so nothing changed.")
    case nil: break
    }
    if error == .forbidden { return String(localized: """
    This gateway does not let this phone make that change. Update the gateway, then try again.
    """) }
    if error == .notFound { return known["not-found"] ?? fallback }
    guard let refusal = accessRefusalCode(error) else { return fallback }
    if let message = known[refusal] ?? error.gatewayMessage.flatMap({ known[$0] }) { return message }
    // The access routes refuse with a kebab-case name, the others with a sentence.
    guard let sentence = error.gatewayMessage, sentence.contains(" ") else { return fallback }
    return sentence
}

enum AccessConnectionManagementCopy {
    static let removeFailed = String(localized: "The connection could not be removed.")
    static let moveFailed = String(localized: "The connection could not be moved.")
    static let renameFailed = String(localized: "The connection could not be renamed.")
    static let gone = String(localized: "This connection no longer exists.")
    static let levelSaveFailed = String(localized: "The access level could not be changed.")

    static let moveRefusals = [
        "not-found": gone,
        "level-name-taken": accessLevelNameTakenMessage,
        "inactive-grant": String(localized: "That access level no longer exists."),
        "stale-revision": String(localized: "Access choices changed. Review the refreshed choices and try again."),
    ]

    static let integrationRefusals = [
        "invalid-selection": String(localized: "That access level cannot answer questions. Give it Answer first."),
        "stale-revision": String(localized: "That access level just changed. Choose it again to use its new permissions."),
        "inactive-grant": String(localized: "That access level no longer exists."),
        "device-not-integration": String(localized: "Only an integration is put on an access level."),
    ]
}

extension AccessConnectionDetail.State {
    /// What the page's tag says; an active connection has none.
    var label: String? {
        switch self {
        case .active: nil
        case .pending: String(localized: "No sign-in yet")
        case .signedOut: String(localized: "Signed out")
        case .expired: String(localized: "Expired")
        }
    }
}
