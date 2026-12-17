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
    let principalId: String?
    let standaloneLevel: AccessLevelSummary?
    private(set) var usage: DesktopAccessUsage?
    var draft = DesktopGrantDraft()
    private(set) var original = DesktopGrantDraft()
    /// For a level other assistants share: true changes it for all of them, false gives this one
    /// its own level with the new permissions.
    var appliesToLevel = true
    /// Keep the owner's separate Direct choices while temporarily linking it to Answer.
    private typealias Reading = (sources: AccessSourceBoundary, filters: DesktopGrantDraft.Filters)
    private var independentReading: Reading?
    private var removedReading: Reading?
    private var removedAnswer: DesktopGrantDraft.Answer?
    private var separate = false

    var separateSources: Bool {
        get { separate }
        set {
            guard newValue != separate, let direct = draft.direct, draft.answer != nil else { return }
            if newValue {
                if let independentReading {
                    draft.direct = independentReading.sources
                    draft.directFilters = independentReading.filters
                    self.independentReading = nil
                }
            } else {
                guard canShareSources else { return }
                independentReading = (direct, draft.directFilters)
                draft.copyAnswer(levelId: levelId)
            }
            separate = newValue
        }
    }

    private(set) var loadFailure: String?

    init(principalId: String) {
        self.principalId = principalId
        standaloneLevel = nil
    }

    init(level: AccessLevelSummary?, overview: AccessOverview) {
        principalId = nil
        standaloneLevel = level
        usage = DesktopAccessUsage(overview: overview)
        if let level {
            original = DesktopGrantDraft(rules: level.rules, fallbackPolicyFamilyId: defaultPolicyFamilyId)
        } else {
            original.setAnswer(true, defaultPolicyFamilyId: defaultPolicyFamilyId)
        }
        revert()
    }

    struct Connection: Equatable {
        let principal: AccessPrincipalSummary
        let grant: AccessGrantSummary
        let level: AccessLevelSummary?
        /// Other assistants and paired integrations affected by editing this level.
        let sharers: [String]
    }

    var overview: AccessOverview? {
        usage?.overview
    }

    var connection: Connection? {
        guard let principalId, let overview else { return nil }
        return Self.connection(principalId, in: overview)
    }

    static func connection(_ principalId: String, in overview: AccessOverview) -> Connection? {
        guard let principal = overview.principals.first(where: { $0.id == principalId && $0.revokedAt == nil }),
              let grant = principal.grants.first(where: { $0.revokedAt == nil }) else { return nil }
        let level = grant.levelId.flatMap { id in overview.levels.first { $0.id == id } }
        let sharers: [String] = level.map { level in
            var names = overview.principals.filter { other in
                other.id != principalId && other.revokedAt == nil
                    && other.grants.contains { $0.revokedAt == nil && $0.levelId == level.id }
            }.map(\.name)
            // The gateway counts live interactive grants separately from device bindings.
            let unnamed = level.connectionCount - names.count - 1
            if unnamed > 0 { names.append(unnamed == 1 ? "one other connection" : "\(unnamed) other connections") }
            names += level.devices?.map(\.name) ?? []
            return names.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
        } ?? []
        return Connection(principal: principal, grant: grant, level: level, sharers: sharers)
    }

    /// A disconnected account with a saved decision still needs a visible row for inspection.
    var sources: [AccessSourceInstance] {
        guard let overview else { return [] }
        var referenced = Set(original.answer?.sources.sourceIds ?? [])
        referenced.formUnion(original.direct?.sourceIds ?? [])
        referenced.formUnion(original.answer?.filters.policies.map(\.sourceId) ?? [])
        referenced.formUnion(original.directFilters.policies.map(\.sourceId))
        let missing = referenced.subtracting(overview.sources.map(\.id)).sorted()
        return overview.sources.filter { $0.available || referenced.contains($0.id) } + missing.map {
            AccessSourceInstance(id: $0, name: $0, available: false)
        }
    }

    var knownSourceIds: [String] {
        sources.map(\.id)
    }

    var levelId: String {
        standaloneLevel?.id ?? connection?.level?.id ?? "new"
    }

    var authoringEnabled: Bool {
        overview?.sourceFilters?.enabled == true
    }

    var canShareSources: Bool {
        authoringEnabled || (draft.answer?.filters.policies.isEmpty != false && draft.directFilters.policies.isEmpty)
    }

    func setAnswer(_ on: Bool) {
        guard on != (draft.answer != nil) else { return }
        if on, let removedAnswer {
            draft.answer = removedAnswer
            self.removedAnswer = nil
        } else {
            if !on { removedAnswer = draft.answer }
            draft.setAnswer(on, defaultPolicyFamilyId: defaultPolicyFamilyId)
        }
        separate = !draft.sharesSources
        independentReading = nil
    }

    func setDirect(_ on: Bool) {
        guard on != (draft.direct != nil) else { return }
        if on, let removedReading {
            draft.direct = removedReading.sources
            draft.directFilters = removedReading.filters
            self.removedReading = nil
        } else {
            if let direct = draft.direct { removedReading = (direct, draft.directFilters) }
            draft.setDirect(on, levelId: levelId, authoringEnabled: authoringEnabled)
        }
        separate = !draft.sharesSources
        independentReading = nil
    }

    func policy(sourceId: String, answer: Bool) -> ScopePolicy? {
        answer ? draft.answer?.filters.policy(sourceId: sourceId) : draft.directFilters.policy(sourceId: sourceId)
    }

    func setPolicy(_ policy: ScopePolicy?, sourceId: String, answer: Bool) {
        guard authoringEnabled, (answer ? draft.answer?.sources : draft.direct)?.allows(sourceId) == true else { return }
        if let policy {
            guard policy.audience.accessLevel == levelId, policy.audience.capability == (answer ? "answer" : "direct") else { return }
        }
        if answer {
            draft.answer?.filters.setPolicy(policy, sourceId: sourceId)
            if !separate { draft.copyAnswer(levelId: levelId) }
        } else {
            draft.directFilters.setPolicy(policy, sourceId: sourceId)
        }
    }

    func canSetSource(_ id: String, allowed: Bool, answer: Bool) -> Bool {
        if allowed { return overview?.availableSourceIds.contains(id) == true }
        return authoringEnabled || policy(sourceId: id, answer: answer) == nil
    }

    func updateSources(answer: Bool, _ change: (AccessSourceBoundary) -> AccessSourceBoundary) {
        var next = draft
        let disconnected = sources.filter { !$0.available }
        next.updateSources(answer: answer, together: !separate) { boundary in
            var changed = change(boundary)
            for source in disconnected where !boundary.allows(source.id) && changed.allows(source.id) {
                changed = changed.allowing(source.id, false)
            }
            return changed
        }
        guard authoringEnabled || next.preservesFilters(of: original) else { return }
        draft = next
    }

    var defaultPolicyFamilyId: String {
        overview.map { $0.defaultPolicyFamilyId ?? $0.policyFamilies.first?.id ?? "" } ?? ""
    }

    var hasChanges: Bool {
        draft.rules != original.rules
    }

    var problem: String? {
        if !authoringEnabled, !draft.preservesFilters(of: original) {
            return "This library allows saved filters to be viewed only. Keep the filtered accounts as they were."
        }
        return draft.problem(known: knownSourceIds)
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
        revert()
    }

    func revert() {
        draft = original
        separate = !original.sharesSources
        removedAnswer = nil
        removedReading = nil
        independentReading = nil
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
        let edited = draft
        let saved = original
        let plan = Self.plan(connection, appliesToLevel: appliesToLevel, levels: overview.levels)
        do {
            try await context.perform { (api: DesktopAPI) async throws in
                switch plan {
                case .level(let id, let revision):
                    try await api.ownerMutate(
                        "PATCH", "admin/access/levels/\(pathPart(id))",
                        body: try edited.updateBody(levelId: id, revision: revision, saved: saved)
                    )
                case .ownLevel(let principal, let grantRevision, let name):
                    let moved: Moved = try await api.ownerRequest(
                        "PUT", "admin/access/connections/\(pathPart(principal))/level",
                        body: ["newLevel": ["name": name], "expectedGrantRevision": grantRevision]
                    )
                    try context.check()
                    let copied = DesktopGrantDraft(rules: moved.level.rules, fallbackPolicyFamilyId: "")
                    try await api.ownerMutate(
                        "PATCH", "admin/access/levels/\(pathPart(moved.level.id))",
                        body: try edited.updateBody(levelId: moved.level.id, revision: moved.level.revision, saved: copied)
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
                try await api.ownerMutate(
                    "PUT", "admin/access/connections/\(pathPart(connection.principal.id))/level", body: sent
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
        guard let principalId else { throw DesktopAPIError.message("No assistant is selected.") }
        let level = deletingLevel ? levelLeftUnused : nil
        struct Revoked: Decodable { let revoked: Bool }
        let result: Revoked
        do {
            result = try await context.perform { [principalId] api in
                try await api.ownerRequest("POST", "portal/api/access/revoke", body: ["kind": "principal", "id": principalId])
            }
        } catch {
            throw Self.refusal(error, fallback: "This assistant could not be disconnected. Try again.")
        }
        guard result.revoked else { return "This assistant was already disconnected." }
        guard let level else { return nil }
        do {
            try await context.perform { (api: DesktopAPI) async throws in
                try await api.ownerMutate("DELETE", "admin/access/levels/\(pathPart(level.id))")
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
        let level: AccessLevelSummary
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
            "These permissions changed elsewhere. Close and reopen the editor to review the latest permissions."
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
