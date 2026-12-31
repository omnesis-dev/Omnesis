// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation

/// The privacy policy library over the library's admin API, as the web portal's Policies tab uses it.
@MainActor
struct DesktopPolicyClient {
    let context: DesktopAPIContext

    func families() async throws -> [DesktopPolicyFamily] {
        let catalogue: DesktopPolicyCatalogue = try await context.request("GET", "admin/privacy/policies")
        return catalogue.policies
    }

    func access() async throws -> DesktopPolicyAccess {
        try await context.request("GET", "admin/access")
    }

    func document(_ familyId: String) async throws -> DesktopPolicyDocument {
        try await context.request("GET", "admin/privacy/policies/\(pathPart(familyId))")
    }

    func history(_ familyId: String, before: Int? = nil, limit: Int = 25) async throws -> DesktopPolicyHistoryPage {
        var path = try "admin/privacy/policies/\(pathPart(familyId))/history?limit=\(limit)"
        if let before { path += "&beforeVersion=\(before)" }
        return try await context.request("GET", path)
    }

    func version(_ familyId: String, number: Int) async throws -> DesktopPolicyVersion {
        let envelope: DesktopPolicyVersionEnvelope = try await context.request(
            "GET", "admin/privacy/policies/\(pathPart(familyId))/history/\(number)"
        )
        return envelope.version
    }

    func templates() async throws -> [DesktopPolicyTemplate] {
        let reply: DesktopPolicyTemplates = try await context.request("GET", "admin/privacy/policy/templates")
        return reply.templates
    }

    func create(name: String, templateId: String) async throws -> DesktopPolicyDocument {
        try await context.perform { try await $0.ownerRequest("POST", "admin/privacy/policies", body: ["name": name, "templateId": templateId]) }
    }

    func rename(_ familyId: String, to name: String) async throws {
        let path = try "admin/privacy/policies/\(pathPart(familyId))"
        try await context.perform { try await $0.ownerMutate("PATCH", path, body: ["name": name]) }
    }

    func delete(_ familyId: String) async throws {
        let path = try "admin/privacy/policies/\(pathPart(familyId))"
        try await context.perform { try await $0.ownerMutate("DELETE", path) }
    }

    /// Saves `text` as the next version of a policy that is still at `beforeVersion`. A policy that
    /// moved since is refused with status 409.
    func save(_ familyId: String, text: String, beforeVersion: Int) async throws -> DesktopPolicyDocument {
        let path = try "admin/privacy/policies/\(pathPart(familyId))"
        return try await context.perform {
            try await $0.ownerRequest("PATCH", path, body: ["policy": text, "beforeVersion": beforeVersion])
        }
    }

    func restore(_ familyId: String, version: Int, expectedRevision: String) async throws -> DesktopPolicyDocument {
        let path = try "admin/privacy/policies/\(pathPart(familyId))/restore"
        return try await context.perform {
            try await $0.ownerRequest("POST", path, body: ["version": version, "expectedRevision": expectedRevision])
        }
    }

    func fork(_ familyId: String, name: String) async throws -> DesktopPolicyDocument {
        let path = try "admin/privacy/policies/\(pathPart(familyId))/fork"
        return try await context.perform { try await $0.ownerRequest("POST", path, body: ["name": name]) }
    }
}

/// One sentence for a failed policy request: the library's own sentence when it refused the change
/// for a reason a person can act on, otherwise `fallback`.
enum DesktopPolicyFailure {
    /// The library's own sentence says which rule a policy broke. A bare code such as `not_found` is not one.
    static func message(_ error: Error, fallback: String) -> String {
        if case let .refusal(status, _, message)? = error as? DesktopAPIError, [400, 404, 409, 422].contains(status), message.contains(" ") {
            return message
        }
        return DesktopPlainFailure.message(error, fallback: fallback)
    }

    static func isConflict(_ error: Error) -> Bool {
        if case let .refusal(status, _, _)? = error as? DesktopAPIError { return status == 409 }
        return false
    }

    /// The same failure as an error an action button can show.
    static func plain(_ error: Error, fallback: String) -> Error {
        DesktopPlainFailure.isCancellation(error) ? error : DesktopAPIError.message(message(error, fallback: fallback))
    }
}
