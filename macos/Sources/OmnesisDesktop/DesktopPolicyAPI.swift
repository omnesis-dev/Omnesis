// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation

/// The owner session this Mac opened with its library, kept for the life of one connection.
actor DesktopOwnerSessionCache {
    private var session: DesktopPortalSession?

    func current() -> DesktopPortalSession? { session }
    func store(_ session: DesktopPortalSession) { self.session = session }
    func forget(_ session: DesktopPortalSession) { if self.session == session { self.session = nil } }
}

/// Requests the library accepts only from the owner's signed-in session, not from an app token:
/// writing, renaming, copying, restoring and deleting a privacy policy. This Mac signs in with its
/// own token the way the web page does (`POST /portal/api/login`), then sends the session cookie
/// and its synchronizer token with each change. A session the library has since ended is opened
/// again once.
extension DesktopAPI {
    func ownerRequest<T: Decodable>(_ method: String, _ path: String, body: [String: Any]? = nil) async throws -> T {
        try await JSONDecoder().decode(T.self, from: ownerData(method, path, body: body))
    }

    func ownerMutate(_ method: String, _ path: String, body: [String: Any]? = nil) async throws {
        _ = try await ownerData(method, path, body: body)
    }

    private func ownerData(_ method: String, _ path: String, body: [String: Any]?) async throws -> Data {
        var renewed = false
        while true {
            let owner: DesktopPortalSession
            if let opened = await ownerSession.current() { owner = opened } else { owner = try await signInOwner() }
            var request = try URLRequest(url: libraryURL(path))
            request.httpMethod = method
            request.httpShouldHandleCookies = false
            request.setValue(owner.cookie, forHTTPHeaderField: "Cookie")
            request.setValue(owner.csrfToken, forHTTPHeaderField: "X-Omnesis-CSRF")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.timeoutInterval = 70
            if let body {
                request.httpBody = try JSONSerialization.data(withJSONObject: body)
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            let (data, response) = try await session.data(for: request)
            guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
            if response.statusCode == 401, !renewed {
                await ownerSession.forget(owner)
                renewed = true
                continue
            }
            guard (200 ..< 300).contains(response.statusCode) else { throw Self.refusal(response.statusCode, data) }
            return data
        }
    }

    private func signInOwner() async throws -> DesktopPortalSession {
        struct Reply: Decodable { let csrfToken: String? }
        var request = try URLRequest(url: libraryURL("portal/api/login"))
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["token": connection.token])
        request.timeoutInterval = 30
        let (data, response) = try await session.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard (200 ..< 300).contains(response.statusCode) else { throw Self.refusal(response.statusCode, data) }
        let reply = try JSONDecoder().decode(Reply.self, from: data)
        guard let owner = DesktopPortalSession.from(
            setCookie: response.value(forHTTPHeaderField: "Set-Cookie"), csrfToken: reply.csrfToken
        ) else {
            throw DesktopAPIError.message("Your library didn’t open a session for this change.")
        }
        await ownerSession.store(owner)
        return owner
    }

    private func libraryURL(_ path: String) throws -> URL {
        guard !path.hasPrefix("/"), !path.contains("://"),
              let url = URL(string: path, relativeTo: connection.url)?.absoluteURL,
              url.host == connection.url.host, url.port == connection.url.port, url.scheme == connection.url.scheme else {
            throw DesktopAPIError.message("Omnesis received an invalid request path.")
        }
        return url
    }

    private static func refusal(_ status: Int, _ data: Data) -> DesktopAPIError {
        struct Body: Decodable {
            let error: String?
            let code: String?
        }
        let body = try? JSONDecoder().decode(Body.self, from: data)
        return .refusal(status: status, code: body?.code,
                        message: body?.error ?? "Omnesis could not complete this request (\(status)).")
    }
}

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
    static func message(_ error: Error, fallback: String) -> String {
        if case let .refusal(status, _, message)? = error as? DesktopAPIError, [400, 404, 409, 422].contains(status) {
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
