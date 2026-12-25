// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// The rules for changing a privacy policy: what may be saved, who a change reaches, when a policy
// can be deleted, and what a refusal says. Free of SwiftUI so the logic lane covers them.

/// The gateway's own limits (`packages/gateway/src/http/routes/privacy.ts`), counted in UTF-16 units as it counts them.
enum PrivacyPolicyLimits {
    static let name = 120
    static let text = 64000

    static func acceptsName(_ name: String) -> Bool {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed.utf16.count <= Self.name
    }

    static func acceptsText(_ text: String) -> Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.utf16.count <= Self.text
    }
}

/// Text written over a policy and not saved, with the revision it was written over.
struct PrivacyPolicyDraft: Equatable, Sendable {
    var text: String
    let baseRevision: String
}

/// Unsaved policy texts, kept while the app runs so leaving a policy never loses one. They are held
/// in memory only, per gateway and policy.
@MainActor
final class PrivacyPolicyDraftStore {
    static let shared = PrivacyPolicyDraftStore()

    private var drafts: [String: PrivacyPolicyDraft] = [:]

    subscript(gateway: URL, familyId: String) -> PrivacyPolicyDraft? {
        get { drafts[Self.key(gateway, familyId)] }
        set { drafts[Self.key(gateway, familyId)] = newValue }
    }

    private static func key(_ gateway: URL, _ familyId: String) -> String {
        "\(gateway.absoluteString)\n\(familyId)"
    }
}

/// Who a policy reviews answers for: the access levels that name it, with the connections and
/// integrations on each, and the connections no listed level accounts for.
struct PrivacyPolicyAffectedAccess: Equatable, Sendable {
    struct Level: Equatable, Identifiable, Sendable {
        let id: String
        let name: String
        let users: [String]
    }

    struct Connection: Equatable, Identifiable, Sendable {
        let id: String
        let name: String
    }

    let levels: [Level]
    let connections: [Connection]

    var isEmpty: Bool {
        levels.isEmpty && connections.isEmpty
    }

    init(levels: [Level], connections: [Connection]) {
        self.levels = levels
        self.connections = connections
    }

    init(overview: AccessOverview, familyId: String, now: Date = Date()) {
        let nowMillis = Int64(now.timeIntervalSince1970 * 1000)
        let entries = overview.principals.filter { $0.revokedAt == nil }.flatMap { principal in
            principal.grants
                .filter { $0.revokedAt == nil && ($0.expiresAt.map { $0 > nowMillis } ?? true) }
                .map { (name: principal.name, grant: $0) }
        }
        let live = entries.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        let known = Set(overview.levels.map(\.id))
        levels = overview.levels.filter { Self.reviews($0.rules, under: familyId) }.map { level in
            Level(
                id: level.id,
                name: level.name,
                users: live.filter { $0.grant.levelId == level.id }.map(\.name) + (level.devices ?? []).map(\.name)
            )
        }
        connections = live
            .filter { entry in
                !(entry.grant.levelId.map(known.contains) ?? false) && Self.reviews(entry.grant.rules, under: familyId)
            }
            .map { Connection(id: $0.grant.id, name: $0.name) }
    }

    private static func reviews(_ rules: [AccessGrantRule], under familyId: String) -> Bool {
        rules.contains { rule in
            guard case .answer(_, let release, _, _, _, _) = rule else { return false }
            return release == .reviewed(policyFamilyId: familyId)
        }
    }
}

/// Why a policy cannot be deleted, or nil when it can. The gateway's own reason comes first; a
/// gateway that gives none is only trusted once the policy is known to be unused.
func privacyPolicyDeletionBlocker(
    familyId: String,
    summary: PrivacyPolicyFamilySummary?,
    overview: AccessOverview?
)
    -> String? {
    let deletion = summary?.deletion ?? .unreported
    if case .blocked(let reason) = deletion { return reason }
    if overview?.defaultPolicyFamilyId == familyId {
        return String(localized: "The default policy cannot be deleted.")
    }
    if let overview, !PrivacyPolicyAffectedAccess(overview: overview, familyId: familyId).isEmpty {
        return privacyPolicyInUseMessage
    }
    return deletion == .allowed
        ? nil
        : String(localized: "Policy usage could not be verified. Refresh before deleting it.")
}

let privacyPolicyInUseMessage = String(
    localized: "This policy is used by access levels, connections or integrations. Reassign them before deleting it."
)

/// Whether the gateway refused a write because the policy's text changed since it was read.
func isPrivacyPolicyConflict(_ error: Error) -> Bool {
    (error as? GatewayClient.Error)?.gatewayCode == "PRIVACY_POLICY_CONFLICT"
}

/// What a refused policy change says.
func privacyPolicyFailureMessage(_ error: Error) -> String {
    guard let error = error as? GatewayClient.Error else {
        return String(localized: "Your gateway could not be reached. Check the connection and try again.")
    }
    switch error {
    case .forbidden:
        return String(localized: "Your gateway does not let this app change policies. Update Omnesis on it, then try again.")
    case .notFound:
        return String(localized: "This policy is no longer on your gateway.")
    case .unauthorized:
        return String(localized: "Your gateway no longer accepts this device. Pair it again.")
    default:
        if error.gatewayCode == "POLICY_NAME_TAKEN" {
            return String(localized: "A privacy policy with this name already exists.")
        }
        return error.gatewaySentence ?? error.gatewayMessage
            ?? String(localized: "Your gateway could not make this change. Try again.")
    }
}

/// What made a saved version, as the history lists it.
func privacyPolicyVersionActionLabel(_ action: PrivacyPolicyVersion.Action) -> String {
    switch action {
    case .created: String(localized: "Initial version")
    case .edited: String(localized: "Edited")
    case .forked: String(localized: "Copied from another policy")
    case .fromTemplate: String(localized: "Created from a template")
    case .restored(.some(let version)): String(localized: "Restored version \(version)")
    case .restored(.none): String(localized: "Restored an earlier version")
    case .changed: String(localized: "Policy changed")
    }
}
