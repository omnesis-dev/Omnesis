// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
import Omnesis

/// The access overview with how many integrations use each access level, which decides whether a
/// level can go when its last assistant is disconnected.
struct DesktopAccessUsage: Decodable {
    let overview: AccessOverview
    let levelDevices: [String: Int]

    private struct Levels: Decodable {
        let levels: [Level]?
        struct Level: Decodable {
            let id: String
            let devices: [Device]?
        }

        /// Only counted, whatever the library says about each integration.
        struct Device: Decodable {
            init(from _: Decoder) throws {}
        }
    }

    init(overview: AccessOverview, levelDevices: [String: Int] = [:]) {
        self.overview = overview
        self.levelDevices = levelDevices
    }

    init(from decoder: Decoder) throws {
        overview = try AccessOverview(from: decoder)
        let levels = try Levels(from: decoder).levels ?? []
        levelDevices = Dictionary(levels.map { ($0.id, $0.devices?.count ?? 0) }) { first, _ in first }
    }
}

/// One connected assistant's permissions, as the portal's Access settings change them: its access
/// level's rules, the level it uses, and disconnecting it. Every change is a portal-session request.
@MainActor @Observable
final class DesktopAssistantPermissions {
    let principalId: String
    private(set) var usage: DesktopAccessUsage?
    var draft = DesktopGrantDraft()
    private(set) var original = DesktopGrantDraft()
    /// For a level other assistants share: true changes it for all of them, false gives this one
    /// its own level with the new permissions.
    var appliesToLevel = true
    /// Whether asking and reading each have their own list of sources.
    var separateSources = false {
        didSet { if !separateSources { draft.shareSources() } }
    }

    private(set) var loadFailure: String?

    init(principalId: String) {
        self.principalId = principalId
    }

    struct Connection: Equatable {
        let principal: AccessPrincipalSummary
        let grant: AccessGrantSummary
        let level: AccessLevelSummary?
        /// The other live assistants on the same level.
        let sharers: [String]
    }

    var overview: AccessOverview? {
        usage?.overview
    }

    var connection: Connection? {
        usage.flatMap { Self.connection(principalId, in: $0.overview) }
    }

    static func connection(_ principalId: String, in overview: AccessOverview) -> Connection? {
        guard let principal = overview.principals.first(where: { $0.id == principalId && $0.revokedAt == nil }),
              let grant = principal.grants.first(where: { $0.revokedAt == nil }) else { return nil }
        let level = grant.levelId.flatMap { id in overview.levels.first { $0.id == id } }
        let sharers = level.map { level in
            overview.principals.filter { other in
                other.id != principalId && other.revokedAt == nil
                    && other.grants.contains { $0.revokedAt == nil && $0.levelId == level.id }
            }.map(\.name).sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
        } ?? []
        return Connection(principal: principal, grant: grant, level: level, sharers: sharers)
    }

    /// The sources offered for a decision: the ones that can be read now.
    var sources: [AccessSourceInstance] {
        overview?.sources.filter(\.available) ?? []
    }

    var knownSourceIds: [String] {
        sources.map(\.id)
    }

    var defaultPolicyFamilyId: String {
        overview.map { $0.defaultPolicyFamilyId ?? $0.policyFamilies.first?.id ?? "" } ?? ""
    }

    var hasChanges: Bool {
        draft != original
    }

    var problem: String? {
        draft.problem(known: knownSourceIds)
    }

    /// The other levels this assistant can move to.
    var otherLevels: [AccessLevelSummary] {
        guard let overview else { return [] }
        let current = connection?.grant.levelId
        return overview.levels.filter { $0.id != current }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    func load(context: DesktopAPIContext) async {
        do {
            let read: DesktopAccessUsage = try await context.request("GET", "admin/access")
            apply(read)
            loadFailure = connection == nil ? "This assistant is no longer connected." : nil
        } catch is CancellationError {} catch {
            loadFailure = DesktopPlainFailure.message(error, fallback: "This assistant’s permissions could not be read. Try again.")
        }
    }

    /// Takes a fresh read; unsaved choices are replaced by what the library now holds.
    func apply(_ read: DesktopAccessUsage) {
        usage = read
        guard let connection else { return }
        let rules = connection.level?.rules ?? connection.grant.rules
        original = DesktopGrantDraft(rules: rules, fallbackPolicyFamilyId: defaultPolicyFamilyId)
        draft = original
        separateSources = !original.sharesSources
        appliesToLevel = true
    }

    // MARK: - Saving

    enum SavePlan: Equatable {
        /// Changes the level, and so every assistant on it.
        case level(id: String, expectedRevision: Int)
        /// Moves the connection onto a new level copying its rules, then changes that level: for an
        /// assistant leaving a shared level, or one that has no level yet.
        case ownLevel(principalId: String, expectedGrantRevision: Int, name: String)
    }

    static func plan(_ connection: Connection, appliesToLevel: Bool, levels: [AccessLevelSummary]) -> SavePlan {
        if let level = connection.level, connection.sharers.isEmpty || appliesToLevel {
            return .level(id: level.id, expectedRevision: level.revision)
        }
        return .ownLevel(
            principalId: connection.principal.id,
            expectedGrantRevision: connection.grant.revision,
            name: firstFreeLevelName(connection.principal.name, levels: levels)
        )
    }

    func save(context: DesktopAPIContext) async throws {
        guard let connection, let overview else { throw DesktopAPIError.message("This assistant is no longer connected.") }
        if let problem { throw DesktopAPIError.message(problem) }
        let rules = try Self.json(draft.rules)
        let plan = Self.plan(connection, appliesToLevel: appliesToLevel, levels: overview.levels)
        do {
            try await context.perform { (api: DesktopAPI) async throws in
                switch plan {
                case .level(let id, let revision):
                    try await DesktopPortalRequest.mutate(
                        api, "PATCH", "admin/access/levels/\(pathPart(id))",
                        body: ["expectedRevision": revision, "rules": rules]
                    )
                case .ownLevel(let principal, let grantRevision, let name):
                    let moved: Moved = try await DesktopPortalRequest.send(
                        api, "PUT", "admin/access/connections/\(pathPart(principal))/level",
                        body: ["newLevel": ["name": name], "expectedGrantRevision": grantRevision]
                    )
                    try await DesktopPortalRequest.mutate(
                        api, "PATCH", "admin/access/levels/\(pathPart(moved.level.id))",
                        body: ["expectedRevision": moved.level.revision, "rules": rules]
                    )
                }
            }
        } catch {
            await load(context: context)
            throw Self.refusal(error, fallback: "These permissions could not be saved. Try again.")
        }
        await load(context: context)
    }

    // MARK: - Moving and disconnecting

    enum MoveTarget: Equatable {
        case existing(AccessLevelSummary)
        case new(name: String)
    }

    func move(to target: MoveTarget, context: DesktopAPIContext) async throws {
        guard let connection else { throw DesktopAPIError.message("This assistant is no longer connected.") }
        var body: [String: Any] = ["expectedGrantRevision": connection.grant.revision]
        switch target {
        case .existing(let level):
            body["levelId"] = level.id
            body["expectedLevelRevision"] = level.revision
        case .new(let name):
            let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { throw DesktopAPIError.message("Name the new access level.") }
            guard !Self.levelNameTaken(trimmed, levels: overview?.levels ?? []) else {
                throw DesktopAPIError.message("Another access level already has this name.")
            }
            body["newLevel"] = ["name": trimmed]
        }
        let sent = body
        do {
            try await context.perform { (api: DesktopAPI) async throws in
                try await DesktopPortalRequest.mutate(
                    api,
                    "PUT",
                    "admin/access/connections/\(pathPart(connection.principal.id))/level",
                    body: sent
                )
            }
        } catch {
            await load(context: context)
            throw Self.refusal(error, fallback: "This assistant could not be moved. Try again.")
        }
        await load(context: context)
    }

    /// The level that goes unused once this assistant is disconnected, which the owner may delete too.
    var levelLeftUnused: AccessLevelSummary? {
        guard let connection, let level = connection.level, connection.sharers.isEmpty,
              (usage?.levelDevices[level.id] ?? 0) == 0 else { return nil }
        return level
    }

    /// Disconnects the assistant: its sign-ins stop working at once. Returns what happened to its
    /// level when it was asked to go too, or nil when nothing more needs saying.
    @discardableResult
    func disconnect(deletingLevel: Bool, context: DesktopAPIContext) async throws -> String? {
        let level = deletingLevel ? levelLeftUnused : nil
        struct Revoked: Decodable { let revoked: Bool }
        let result: Revoked
        do {
            result = try await context.perform { [principalId] api in
                try await DesktopPortalRequest.send(api, "POST", "portal/api/access/revoke", body: ["kind": "principal", "id": principalId])
            }
        } catch {
            throw Self.refusal(error, fallback: "This assistant could not be disconnected. Try again.")
        }
        guard result.revoked else { return "This assistant was already disconnected." }
        guard let level else { return nil }
        do {
            try await context.perform { (api: DesktopAPI) async throws in
                try await DesktopPortalRequest.mutate(api, "DELETE", "admin/access/levels/\(pathPart(level.id))")
            }
            return nil
        } catch {
            if case .refusal(_, "level-in-use", _)? = error as? DesktopAPIError {
                return "The access level “\(level.name)” is still used by another connection or an integration, so it was kept."
            }
            return "The assistant was disconnected, but its access level “\(level.name)” could not be deleted."
        }
    }

    // MARK: - Helpers

    private struct Moved: Decodable {
        let level: Level
        struct Level: Decodable {
            let id: String
            let revision: Int
        }
    }

    static func json(_ rules: [AccessGrantRule]) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(rules))
    }

    /// The first name a new level can take: `base`, then `base 2`, `base 3`…, compared without
    /// regard to case, as the library compares level names.
    static func firstFreeLevelName(_ base: String, levels: [AccessLevelSummary], limit: Int = 80) -> String {
        let root = String(base.trimmingCharacters(in: .whitespacesAndNewlines).prefix(limit))
        if !levelNameTaken(root, levels: levels) { return root }
        var suffix = 2
        while true {
            let tail = " \(suffix)"
            let candidate = String(root.prefix(limit - tail.count)) + tail
            if !levelNameTaken(candidate, levels: levels) { return candidate }
            suffix += 1
        }
    }

    static func levelNameTaken(_ name: String, levels: [AccessLevelSummary]) -> Bool {
        let wanted = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return levels.contains { $0.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == wanted }
    }

    /// The library's refusal in plain words.
    static func refusal(_ error: Error, fallback: String) -> DesktopAPIError {
        if error is CancellationError { return .message(fallback) }
        guard case .refusal(let status, let code, _)? = error as? DesktopAPIError else {
            return .message(DesktopPlainFailure.message(error, fallback: fallback))
        }
        let sentence: String = switch code {
        case "stale-revision", "stale-level-revision", "stale-grant-revision":
            "These permissions changed somewhere else. Review them again, then save."
        case "inactive-grant", "not-found": "This assistant or its access level no longer exists."
        case "level-name-taken": "Another access level already has this name."
        case "level-in-use": "This access level is still in use."
        case "invalid-selection": "Your library refused these permissions. Review them and try again."
        default: status == 404 ? "This assistant or its access level no longer exists." :
            DesktopPlainFailure.message(error, fallback: fallback)
        }
        return .message(sentence)
    }
}
