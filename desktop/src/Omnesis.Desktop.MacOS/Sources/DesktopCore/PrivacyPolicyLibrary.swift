// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// The privacy policy library as the library's admin API serves it (`/admin/privacy/policies…`,
// `/admin/privacy/policy/templates`), and which access each policy reviews, read off the access
// overview (`/admin/access`) the way the web portal reads it. Free of SwiftUI so it is tested in the
// logic lane.

/// The longest name and text a policy may have; the library refuses anything longer.
public enum DesktopPolicyLimits {
    public static let maxNameLength = 120
    public static let maxPolicyCharacters = 64000
    /// The policy every library starts with, which a grant naming no policy is reviewed under.
    public static let builtInDefaultFamilyId = "00000000-0000-4000-8000-000000000001"

    /// The trimmed name when it can be saved, otherwise nil.
    public static func validName(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= maxNameLength, !trimmed.contains("\0") else { return nil }
        return trimmed
    }

    /// Whether a policy text can be saved: not blank and within the limit.
    public static func validText(_ text: String) -> Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.count <= maxPolicyCharacters
    }
}

/// One policy family as the catalogue lists it.
public struct DesktopPolicyFamily: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let currentRevision: String
    public let currentVersion: Int
    public let updatedAt: Int64
    public let archivedAt: Int64?
    public let affectedGrantIds: [String]
    /// Why the library would refuse to delete this policy, or nil when it would not.
    public let deletionBlockedReason: String?
    /// Whether the library said anything about deletion. A library that does not say is treated as
    /// unable to confirm the policy is unused.
    public let deletionReported: Bool

    public init(
        id: String, name: String, currentRevision: String, currentVersion: Int, updatedAt: Int64,
        archivedAt: Int64? = nil, affectedGrantIds: [String] = [], deletionBlockedReason: String? = nil, deletionReported: Bool = true
    ) {
        self.id = id
        self.name = name
        self.currentRevision = currentRevision
        self.currentVersion = currentVersion
        self.updatedAt = updatedAt
        self.archivedAt = archivedAt
        self.affectedGrantIds = affectedGrantIds
        self.deletionBlockedReason = deletionBlockedReason
        self.deletionReported = deletionReported
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, currentRevision, currentVersion, updatedAt, archivedAt, affectedGrantIds, deletionBlockedReason
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        name = try values.decode(String.self, forKey: .name)
        currentRevision = try values.decode(String.self, forKey: .currentRevision)
        currentVersion = try values.decode(Int.self, forKey: .currentVersion)
        updatedAt = try values.decode(Int64.self, forKey: .updatedAt)
        archivedAt = try values.decodeIfPresent(Int64.self, forKey: .archivedAt)
        affectedGrantIds = try values.decodeIfPresent([String].self, forKey: .affectedGrantIds) ?? []
        deletionReported = values.contains(.deletionBlockedReason)
        deletionBlockedReason = try values.decodeIfPresent(String.self, forKey: .deletionBlockedReason)
    }

    /// The policy's name as a heading; a nameless family still gets one.
    public var displayName: String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "Unnamed policy" : trimmed
    }

    /// The families a library lists: retired ones dropped, the default first, the rest by name.
    public static func listing(_ families: [DesktopPolicyFamily], defaultId: String?) -> [DesktopPolicyFamily] {
        families.filter { $0.archivedAt == nil }.sorted { lhs, rhs in
            if let defaultId, (lhs.id == defaultId) != (rhs.id == defaultId) { return lhs.id == defaultId }
            switch lhs.name.compare(rhs.name, options: [.caseInsensitive], locale: nil) {
            case .orderedAscending: return true
            case .orderedDescending: return false
            case .orderedSame: return lhs.id < rhs.id
            }
        }
    }
}

/// The catalogue envelope.
public struct DesktopPolicyCatalogue: Decodable, Sendable {
    public let policies: [DesktopPolicyFamily]
}

/// A policy's text at one version. The library sends it bare, or wrapped in the family it belongs to
/// (`{ "policy": { … } }`, `{ "family": { "current": … } }` or `{ "current": … }`); every spelling reads
/// the same here.
public struct DesktopPolicyDocument: Decodable, Equatable, Sendable {
    public let policy: String
    public let revision: String
    public let generation: Int?
    public let familyId: String?
    public let familyName: String?
    public let familyVersion: Int?
    public let updatedAt: Int64?

    public init(policy: String, revision: String, generation: Int? = nil, familyId: String? = nil, familyName: String? = nil,
                familyVersion: Int? = nil, updatedAt: Int64? = nil) {
        self.policy = policy
        self.revision = revision
        self.generation = generation
        self.familyId = familyId
        self.familyName = familyName
        self.familyVersion = familyVersion
        self.updatedAt = updatedAt
    }

    /// The version number within the family, which a save names as the one it was based on.
    public var version: Int? { familyVersion ?? generation }

    private struct Bare: Decodable {
        let policy: String
        let revision: String
        let generation: Int?
        let familyId: String?
        let familyName: String?
        let familyVersion: Int?
        let updatedAt: Int64?
    }

    private enum WrapperKeys: String, CodingKey { case policy, family, current }
    private enum FamilyKeys: String, CodingKey { case current }

    public init(from decoder: Decoder) throws {
        if let bare = try? Bare(from: decoder) {
            self.init(bare)
            return
        }
        let wrapper = try decoder.container(keyedBy: WrapperKeys.self)
        if let inner = try? wrapper.decode(Bare.self, forKey: .policy) {
            self.init(inner)
        } else if let family = try? wrapper.nestedContainer(keyedBy: FamilyKeys.self, forKey: .family),
                  let current = try? family.decode(Bare.self, forKey: .current) {
            self.init(current)
        } else {
            try self.init(wrapper.decode(Bare.self, forKey: .current))
        }
    }

    private init(_ bare: Bare) {
        self.init(policy: bare.policy, revision: bare.revision, generation: bare.generation, familyId: bare.familyId,
                  familyName: bare.familyName, familyVersion: bare.familyVersion, updatedAt: bare.updatedAt)
    }
}

/// One entry of a policy's version history; `policy` is present when one version is read on its own.
public struct DesktopPolicyVersion: Decodable, Equatable, Identifiable, Sendable {
    public let generation: Int
    public let familyVersion: Int?
    public let revision: String
    public let action: String
    public let revertedFromGeneration: Int?
    public let restoredFromVersion: Int?
    public let createdAt: Int64?
    public let policy: String?

    public init(generation: Int, familyVersion: Int? = nil, revision: String, action: String, revertedFromGeneration: Int? = nil,
                restoredFromVersion: Int? = nil, createdAt: Int64? = nil, policy: String? = nil) {
        self.generation = generation
        self.familyVersion = familyVersion
        self.revision = revision
        self.action = action
        self.revertedFromGeneration = revertedFromGeneration
        self.restoredFromVersion = restoredFromVersion
        self.createdAt = createdAt
        self.policy = policy
    }

    public var id: Int { number }
    /// The version number shown to people and used to read or restore it.
    public var number: Int { familyVersion ?? generation }
    /// The version this one copied back, when it is a restore.
    public var restoredFrom: Int? { restoredFromVersion ?? revertedFromGeneration }

    /// What happened at this version, in plain words.
    public var changeLabel: String {
        switch action {
        case "bootstrap": "Initial version"
        case "edit": "Edited"
        case "revert", "restore": "Restored an earlier version"
        case "fork": "Copied from another policy"
        case "template": "Created from a template"
        default: "Policy changed"
        }
    }
}

public struct DesktopPolicyHistoryPage: Decodable, Equatable, Sendable {
    public struct PageInfo: Decodable, Equatable, Sendable {
        public let hasMore: Bool
        public let nextBeforeVersion: Int?
        public let nextBeforeGeneration: Int?

        public init(hasMore: Bool, nextBeforeVersion: Int? = nil, nextBeforeGeneration: Int? = nil) {
            self.hasMore = hasMore
            self.nextBeforeVersion = nextBeforeVersion
            self.nextBeforeGeneration = nextBeforeGeneration
        }
    }

    public let versions: [DesktopPolicyVersion]
    public let pageInfo: PageInfo?

    public init(versions: [DesktopPolicyVersion], pageInfo: PageInfo?) {
        self.versions = versions
        self.pageInfo = pageInfo
    }

    /// Where the next, older page starts, when there is one.
    public var nextBefore: Int? {
        guard pageInfo?.hasMore == true else { return nil }
        return pageInfo?.nextBeforeVersion ?? pageInfo?.nextBeforeGeneration
    }
}

public struct DesktopPolicyVersionEnvelope: Decodable, Sendable {
    public let version: DesktopPolicyVersion
}

/// A built-in starting policy.
public struct DesktopPolicyTemplate: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let description: String
    public let isDefault: Bool
    public let policy: String

    public init(id: String, name: String, description: String, isDefault: Bool, policy: String) {
        self.id = id
        self.name = name
        self.description = description
        self.isDefault = isDefault
        self.policy = policy
    }
}

public struct DesktopPolicyTemplates: Decodable, Sendable {
    public let templates: [DesktopPolicyTemplate]
}

// MARK: - Drafts

/// An unsaved edit kept while the person moves around the app, and the revision it started from.
public struct DesktopPolicyDraft: Equatable, Sendable {
    public let text: String
    public let baseRevision: String

    public init(text: String, baseRevision: String) {
        self.text = text
        self.baseRevision = baseRevision
    }

    /// The text the editor opens with for `current`, and whether it was written against an older
    /// version and so must be reviewed against the latest before it is saved.
    public static func restore(_ saved: DesktopPolicyDraft?, current: DesktopPolicyDocument) -> (text: String, stale: Bool) {
        guard let saved else { return (current.policy, false) }
        return (saved.text, saved.baseRevision != current.revision)
    }
}

// MARK: - Which access a policy reviews

/// The parts of the access overview that say which access reviews its answers under which policy.
public struct DesktopPolicyAccess: Decodable, Equatable, Sendable {
    public struct Family: Decodable, Equatable, Sendable {
        public let id: String
        public let name: String
    }

    public struct Rule: Decodable, Equatable, Sendable {
        public struct Release: Decodable, Equatable, Sendable {
            public let mode: String
            public let policyFamilyId: String?
        }

        public let capability: String
        public let release: Release?

        public init(capability: String, release: Release?) {
            self.capability = capability
            self.release = release
        }
    }

    public struct Member: Decodable, Equatable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let clientName: String?
    }

    public struct Level: Decodable, Equatable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let rules: [Rule]
        public let devices: [Member]

        private enum CodingKeys: String, CodingKey { case id, name, rules, capabilities, devices }

        public init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            id = try values.decode(String.self, forKey: .id)
            name = try values.decode(String.self, forKey: .name)
            rules = try DesktopPolicyAccess.rules(values, .rules, .capabilities)
            devices = try values.decodeIfPresent([Member].self, forKey: .devices) ?? []
        }
    }

    public struct Grant: Decodable, Equatable, Sendable {
        public let rules: [Rule]
        public let levelId: String?
        public let expiresAt: Int64?
        public let revokedAt: Int64?

        private struct Credential: Decodable {
            let clientName: String?
            let revokedAt: Int64?
        }

        public let clientName: String?
        private enum CodingKeys: String, CodingKey { case rules, capabilities, levelId, expiresAt, revokedAt, credentials }

        public init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            rules = try DesktopPolicyAccess.rules(values, .rules, .capabilities)
            let credentials = try values.decodeIfPresent([Credential].self, forKey: .credentials) ?? []
            clientName = credentials.first { $0.revokedAt == nil && $0.clientName != nil }?.clientName
            levelId = try values.decodeIfPresent(String.self, forKey: .levelId)
            expiresAt = try values.decodeIfPresent(Int64.self, forKey: .expiresAt)
            revokedAt = try values.decodeIfPresent(Int64.self, forKey: .revokedAt)
        }
    }

    public struct Principal: Decodable, Equatable, Sendable {
        public let id: String
        public let name: String
        public let revokedAt: Int64?
        public let grants: [Grant]
    }

    /// The access levels that review under one policy, with who uses each, and the connections no
    /// listed level accounts for. Saving the policy changes review for all of them at once.
    public struct Affected: Equatable, Sendable {
        public struct AffectedLevel: Equatable, Identifiable, Sendable {
            public let id: String
            public let name: String
            public let connections: [Member]
            public let devices: [Member]
        }

        public let levels: [AffectedLevel]
        public let connections: [Member]

        public var connectionCount: Int { levels.reduce(0) { $0 + $1.connections.count } + connections.count }
        public var deviceCount: Int { levels.reduce(0) { $0 + $1.devices.count } }
        public var isEmpty: Bool { levels.isEmpty && connections.isEmpty }

        /// Every assistant and integration reviewed under the policy, each once.
        public var users: [Member] {
            var seen = Set<String>()
            let everyone = levels.flatMap(\.devices) + levels.flatMap(\.connections) + connections
            return everyone.filter { seen.insert($0.id).inserted }
        }
    }

    public let policyFamilies: [Family]
    public let defaultPolicyFamilyId: String?
    public let levels: [Level]
    public let principals: [Principal]

    private enum CodingKeys: String, CodingKey { case policyFamilies, privacyPolicies, defaultPolicyFamilyId, levels, principals }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        policyFamilies = try values.decodeIfPresent([Family].self, forKey: .policyFamilies)
            ?? values.decodeIfPresent([Family].self, forKey: .privacyPolicies) ?? []
        defaultPolicyFamilyId = try values.decodeIfPresent(String.self, forKey: .defaultPolicyFamilyId)
        levels = try values.decodeIfPresent([Level].self, forKey: .levels) ?? []
        principals = try values.decodeIfPresent([Principal].self, forKey: .principals) ?? []
    }

    private static func rules<Key: CodingKey>(_ values: KeyedDecodingContainer<Key>, _ primary: Key, _ alias: Key) throws -> [Rule] {
        try values.decodeIfPresent([Rule].self, forKey: primary) ?? values.decodeIfPresent([Rule].self, forKey: alias) ?? []
    }

    /// The policy a grant or level with these rules reviews its answers under, or nil when it releases
    /// answers unreviewed or has no Answer rule. A reviewed rule naming no policy is reviewed under
    /// the library's default.
    public func reviewingPolicy(_ rules: [Rule]) -> String? {
        guard let answer = rules.first(where: { $0.capability == "answer" }) else { return nil }
        if answer.release?.mode == "unreviewed" { return nil }
        if let named = answer.release?.policyFamilyId, !named.isEmpty { return named }
        return defaultPolicyFamilyId ?? DesktopPolicyLimits.builtInDefaultFamilyId
    }

    /// Who reviews under `familyId`, counting only live connections at `now` (milliseconds).
    public func affected(by familyId: String, now: Int64) -> Affected {
        let live: [(member: Member, grant: Grant)] = principals.filter { $0.revokedAt == nil }.flatMap { principal in
            principal.grants
                .filter { $0.revokedAt == nil && !($0.expiresAt.map { $0 <= now } ?? false) }
                .map { (member: Member(id: principal.id, name: principal.name, clientName: $0.clientName), grant: $0) }
        }
        let known = Set(levels.map(\.id))
        let sortedLevels = levels.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        let affectedLevels = sortedLevels.filter { reviewingPolicy($0.rules) == familyId }.map { level in
            Affected.AffectedLevel(
                id: level.id,
                name: level.name,
                connections: live.filter { $0.grant.levelId == level.id }.map(\.member),
                devices: level.devices
            )
        }
        let loose = live.filter { entry in
            !(entry.grant.levelId.map { known.contains($0) } ?? false) && reviewingPolicy(entry.grant.rules) == familyId
        }.map(\.member)
        return Affected(levels: affectedLevels, connections: loose)
    }

    /// Why `family` cannot be deleted, or nil when it can. The library's own reason wins; otherwise
    /// the default and any policy still in use are kept, and a library that cannot confirm the policy
    /// is unused is not asked to delete it.
    public func deletionBlocked(_ family: DesktopPolicyFamily, now: Int64) -> String? {
        if let reason = family.deletionBlockedReason, !reason.isEmpty { return reason }
        if family.id == defaultPolicyFamilyId { return "The default policy can’t be deleted." }
        if !affected(by: family.id, now: now).isEmpty {
            return "Assistants or access levels use this policy. Move them to another policy first."
        }
        return family.deletionReported ? nil : "Omnesis couldn’t confirm that nothing uses this policy."
    }

    /// A short line naming who a policy reviews, for a list row.
    public func usageLine(_ familyId: String, now: Int64) -> String {
        let affected = affected(by: familyId, now: now)
        let users = affected.users
        if users.isEmpty {
            if affected.levels.isEmpty { return "Not used" }
            let names = affected.levels.map(\.name)
            return names.count == 1 ? "Access level \(names[0]) · no assistant yet" : "\(names.count) access levels · no assistant yet"
        }
        switch users.count {
        case 1: return "Used by \(users[0].name)"
        case 2: return "Used by \(users[0].name) and \(users[1].name)"
        default: return "Used by \(users[0].name) and \(users.count - 1) others"
        }
    }
}
