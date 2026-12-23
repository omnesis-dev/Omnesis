// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A gateway-provided text a new policy can start from.
public struct PrivacyPolicyTemplate: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let description: String
    public let isDefault: Bool

    private enum CodingKeys: String, CodingKey { case id, name, description, isDefault }

    public init(id: String, name: String, description: String, isDefault: Bool) {
        self.id = id
        self.name = name
        self.description = description
        self.isDefault = isDefault
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        name = try values.decode(String.self, forKey: .name)
        description = try values.decodeIfPresent(String.self, forKey: .description) ?? ""
        isDefault = try values.decodeIfPresent(Bool.self, forKey: .isDefault) ?? false
    }
}

/// One saved version of a policy, without its text.
public struct PrivacyPolicyVersion: Decodable, Equatable, Identifiable, Sendable {
    /// What made a version. A value this app does not know reads as a plain change.
    public enum Action: Equatable, Sendable {
        case created, edited, forked, fromTemplate, changed
        /// Copied from an earlier version, when the record names it.
        case restored(from: Int?)
    }

    public let familyVersion: Int
    public let revision: String
    public let createdAt: Int64?
    public let action: Action

    public var id: Int {
        familyVersion
    }

    private enum CodingKeys: String, CodingKey { case familyVersion, revision, createdAt, action, restoredFromVersion }

    public init(familyVersion: Int, revision: String, createdAt: Int64?, action: Action) {
        self.familyVersion = familyVersion
        self.revision = revision
        self.createdAt = createdAt
        self.action = action
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        familyVersion = try values.decode(Int.self, forKey: .familyVersion)
        revision = try values.decode(String.self, forKey: .revision)
        createdAt = try values.decodeIfPresent(Int64.self, forKey: .createdAt)
        let restoredFrom = try values.decodeIfPresent(Int.self, forKey: .restoredFromVersion)
        action = switch try values.decodeIfPresent(String.self, forKey: .action) {
        case "bootstrap": .created
        case "edit": .edited
        case "restore", "revert": .restored(from: restoredFrom)
        case "fork": .forked
        case "template": .fromTemplate
        default: .changed
        }
    }
}

/// A page of a policy's versions, newest first. `nextBeforeVersion` continues into older ones.
public struct PrivacyPolicyHistoryPage: Equatable, Sendable {
    public let versions: [PrivacyPolicyVersion]
    public let nextBeforeVersion: Int?
}

extension PrivacyPolicyHistoryPage: Decodable {
    private enum CodingKeys: String, CodingKey { case versions, pageInfo }
    private struct PageInfo: Decodable { let nextBeforeVersion: Int? }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        versions = try values.decode([PrivacyPolicyVersion].self, forKey: .versions)
        nextBeforeVersion = try values.decodeIfPresent(PageInfo.self, forKey: .pageInfo)?.nextBeforeVersion
    }
}

/// Creating, editing and restoring privacy policies. Writes that change a policy's text carry the
/// revision they were based on, so the gateway refuses one made against a text that has changed.
extension PrivacyClient {
    public func listPolicyTemplates() async throws -> [PrivacyPolicyTemplate] {
        struct Wrap: Decodable { let templates: [PrivacyPolicyTemplate] }
        let (data, _) = try await dispatch(method: "GET", path: "/admin/privacy/policy/templates", body: nil)
        return try decodeOrThrow(Wrap.self, from: data).templates
    }

    public func createPolicyFamily(name: String, templateId: String) async throws -> PrivacyPolicyDocument {
        try await writePolicy("POST", "/admin/privacy/policies", ["name": name, "templateId": templateId])
    }

    /// Copies a policy's current text into a new policy that then changes on its own.
    public func duplicatePolicyFamily(id: String, name: String) async throws -> PrivacyPolicyDocument {
        try await writePolicy("POST", "\(policyPath(id))/fork", ["name": name])
    }

    public func renamePolicyFamily(id: String, name: String) async throws -> PrivacyPolicyDocument {
        try await writePolicy("PATCH", policyPath(id), ["name": name])
    }

    public func savePolicyFamily(id: String, policy: String, expectedRevision: String) async throws -> PrivacyPolicyDocument {
        try await writePolicy("PATCH", policyPath(id), ["policy": policy, "expectedRevision": expectedRevision])
    }

    public func deletePolicyFamily(id: String) async throws {
        _ = try await dispatch(method: "DELETE", path: policyPath(id), body: nil)
    }

    public func policyHistory(id: String, beforeVersion: Int? = nil, limit: Int = 50) async throws -> PrivacyPolicyHistoryPage {
        var path = "\(policyPath(id))/history?limit=\(limit)"
        if let beforeVersion { path += "&beforeVersion=\(beforeVersion)" }
        let (data, _) = try await dispatch(method: "GET", path: path, body: nil)
        return try decodeOrThrow(PrivacyPolicyHistoryPage.self, from: data)
    }

    /// The text one saved version held.
    public func policyVersionText(id: String, version: Int) async throws -> String {
        struct Version: Decodable { let policy: String }
        struct Wrap: Decodable { let version: Version }
        let (data, _) = try await dispatch(method: "GET", path: "\(policyPath(id))/history/\(version)", body: nil)
        return try decodeOrThrow(Wrap.self, from: data).version.policy
    }

    /// Copies an earlier version's text into a new current version.
    public func restorePolicyVersion(id: String, version: Int, expectedRevision: String) async throws -> PrivacyPolicyDocument {
        struct Body: Encodable { let version: Int
            let expectedRevision: String
        }
        return try await writePolicy("POST", "\(policyPath(id))/restore", Body(version: version, expectedRevision: expectedRevision))
    }

    private func policyPath(_ id: String) -> String {
        "/admin/privacy/policies/\(percentEncode(id))"
    }

    private func writePolicy(_ method: String, _ path: String, _ body: some Encodable) async throws -> PrivacyPolicyDocument {
        let (data, _) = try await dispatch(method: method, path: path, body: JSONEncoder().encode(body))
        return try decodeOrThrow(PrivacyPolicyDocument.self, from: data)
    }
}
