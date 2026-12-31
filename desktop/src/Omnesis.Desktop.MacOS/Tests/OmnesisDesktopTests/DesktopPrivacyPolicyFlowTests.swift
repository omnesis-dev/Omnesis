// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// An invented library holding privacy policies the way the real one does: reads with the app's
/// token, and changes only from the owner session that `/portal/api/login` opens, with its cookie
/// and synchronizer token and never a bearer token.
private final class PolicyLibraryProtocol: URLProtocol, @unchecked Sendable {
    static let token = "invented-policy-token"
    static let cookie = "omnesis_session_17600=invented-session"
    static let csrf = "invented-csrf"
    private static let lock = NSLock()

    struct Version {
        let number: Int
        let action: String
        let text: String
        let restoredFrom: Int?
    }

    struct Family {
        var name: String
        var versions: [Version]
        var revision: String { String(repeating: String(versions.count % 10), count: 64) }
    }

    nonisolated(unsafe) static var families: [String: Family] = [:]
    nonisolated(unsafe) static var log: [String] = []
    nonisolated(unsafe) static var sessionValid = true
    nonisolated(unsafe) static var logins = 0

    nonisolated(unsafe) private static var unavailable = false

    static func setUnavailable(_ value: Bool) {
        lock.withLock { unavailable = value }
    }

    static func reset() {
        lock.withLock {
            families = [
                DesktopPolicyLimits.builtInDefaultFamilyId: Family(name: "Default", versions: [Version(number: 1, action: "bootstrap", text: "# Default\nShare little.", restoredFrom: nil)]),
            ]
            unavailable = false
            log = []
            sessionValid = true
            logins = 0
        }
    }

    override class func canInit(with _: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url, url.host == "library.example.test" else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotFindHost))
            return
        }
        let method = request.httpMethod ?? "GET"
        let body = Self.body(request)
        let (status, reply, headers) = Self.lock.withLock { () -> (Int, String, [String: String]) in
            Self.log.append("\(method) \(url.path)")
            return Self.answer(method: method, path: url.path, query: url.query ?? "", body: body, request: request)
        }
        var fields = ["Content-Type": "application/json"]
        fields.merge(headers) { $1 }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: fields)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    /// The JSON body, which reaches a URL protocol as a stream rather than as `httpBody`.
    private static func body(_ request: URLRequest) -> [String: Any] {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var chunk = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&chunk, maxLength: chunk.count)
                if count <= 0 { break }
                data.append(contentsOf: chunk.prefix(count))
            }
        }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }

    private static func json(_ value: Any) -> String {
        String(data: try! JSONSerialization.data(withJSONObject: value), encoding: .utf8)!
    }

    private static func document(_ id: String) -> [String: Any] {
        let family = families[id]!
        let current = family.versions.last!
        return ["policy": current.text, "revision": family.revision, "generation": current.number, "familyId": id,
                "familyName": family.name, "familyVersion": current.number, "updatedAt": 1_700_000_000_000]
    }

    private static func answer(method: String, path: String, query: String, body: [String: Any], request: URLRequest)
        -> (Int, String, [String: String]) {
        let parts = path.split(separator: "/").map(String.init)
        let bearer = request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)"
        if method == "POST", path == "/portal/api/login" {
            guard body["token"] as? String == token else { return (401, #"{"error":"Invalid token"}"#, [:]) }
            logins += 1
            sessionValid = true
            return (200, json(["ok": true, "scopes": ["admin"], "csrfToken": csrf]),
                    ["Set-Cookie": "\(cookie); HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600"])
        }
        if method == "GET" {
            guard bearer else { return (401, #"{"error":"Unauthorized"}"#, [:]) }
            if unavailable { return (503, "{}", [:]) }
            switch parts {
            case ["admin", "privacy", "policies"]:
                let policies = families.map { id, family in
                    ["id": id, "name": family.name, "currentRevision": family.revision, "currentVersion": family.versions.count,
                     "updatedAt": 1_700_000_000_000, "archivedAt": NSNull(), "affectedGrantIds": [],
                     "deletionBlockedReason": id == DesktopPolicyLimits.builtInDefaultFamilyId ? "The default policy can’t be deleted." : NSNull()] as [String: Any]
                }
                return (200, json(["policies": policies]), [:])
            case ["admin", "access"]:
                return (200, json(["principals": [], "sources": [], "levels": [], "defaultPolicyFamilyId": DesktopPolicyLimits.builtInDefaultFamilyId,
                                   "policyFamilies": families.map { ["id": $0.key, "name": $0.value.name, "revision": $0.value.revision] }]), [:])
            case ["admin", "privacy", "policy", "templates"]:
                return (200, json(["templates": [
                    ["id": "guarded", "name": "Guarded", "description": "Asks before sharing anything personal.", "isDefault": false, "policy": "# Guarded\nAsk first."],
                    ["id": "balanced", "name": "Balanced", "description": "Shares everyday details.", "isDefault": true, "policy": "# Balanced\nShare everyday details."],
                ]]), [:])
            default:
                break
            }
            if parts.count >= 4, parts[0 ... 2] == ["admin", "privacy", "policies"], let family = families[parts[3]] {
                if parts.count == 4 { return (200, json(document(parts[3])), [:]) }
                let versions = family.versions.reversed().map { version -> [String: Any] in
                    ["generation": version.number, "familyVersion": version.number, "revision": family.revision, "action": version.action,
                     "revertedFromGeneration": NSNull(), "restoredFromVersion": version.restoredFrom ?? NSNull(), "createdAt": 1_700_000_000_000,
                     "policy": version.text]
                }
                if parts.count == 5 { return (200, json(["versions": versions, "pageInfo": ["hasMore": false, "limit": 25]]), [:]) }
                if let number = Int(parts[5]), let version = versions.first(where: { $0["familyVersion"] as? Int == number }) {
                    return (200, json(["version": version]), [:])
                }
            }
            return (404, #"{"error":"Not found"}"#, [:])
        }
        // Every change needs the owner session: its cookie and its synchronizer token, no bearer.
        guard request.value(forHTTPHeaderField: "Authorization") == nil,
              request.value(forHTTPHeaderField: "Cookie") == cookie, sessionValid else {
            return (401, #"{"error":"Unauthorized"}"#, [:])
        }
        guard request.value(forHTTPHeaderField: "X-Omnesis-CSRF") == csrf else {
            return (403, #"{"error":"valid portal CSRF token required"}"#, [:])
        }
        if method == "POST", path == "/admin/privacy/policies", let name = body["name"] as? String, let template = body["templateId"] as? String {
            let id = "44444444-4444-4444-8444-44444444444\(families.count)"
            let text = template == "guarded" ? "# Guarded\nAsk first." : "# Balanced\nShare everyday details."
            families[id] = Family(name: name, versions: [Version(number: 1, action: "template", text: text, restoredFrom: nil)])
            return (201, json(document(id)), [:])
        }
        guard parts.count >= 4, parts[0 ... 2] == ["admin", "privacy", "policies"], var family = families[parts[3]] else {
            return (404, #"{"error":"Not found"}"#, [:])
        }
        let id = parts[3]
        switch (method, parts.count > 4 ? parts[4] : "") {
        case ("PATCH", ""):
            if let name = body["name"] as? String {
                family.name = name
                families[id] = family
                return (200, json(document(id)), [:])
            }
            guard body["beforeVersion"] as? Int == family.versions.count, let text = body["policy"] as? String else {
                return (409, #"{"error":"The policy changed.","code":"PRIVACY_POLICY_CONFLICT"}"#, [:])
            }
            family.versions.append(Version(number: family.versions.count + 1, action: "edit", text: text, restoredFrom: nil))
            families[id] = family
            return (200, json(document(id)), [:])
        case ("DELETE", ""):
            families[id] = nil
            return (204, "", [:])
        case ("POST", "restore"):
            guard body["expectedRevision"] as? String == family.revision, let number = body["version"] as? Int,
                  let old = family.versions.first(where: { $0.number == number }) else {
                return (409, #"{"error":"The policy changed.","code":"PRIVACY_POLICY_CONFLICT"}"#, [:])
            }
            family.versions.append(Version(number: family.versions.count + 1, action: "restore", text: old.text, restoredFrom: number))
            families[id] = family
            return (200, json(document(id)), [:])
        case ("POST", "fork"):
            let copy = "55555555-5555-4555-8555-55555555555\(families.count)"
            families[copy] = Family(name: body["name"] as? String ?? "Copy",
                                    versions: [Version(number: 1, action: "fork", text: family.versions.last!.text, restoredFrom: nil)])
            return (201, json(document(copy)), [:])
        default:
            return (404, #"{"error":"Not found"}"#, [:])
        }
    }
}

@MainActor
final class DesktopPrivacyPolicyFlowTests: XCTestCase {
    override func setUp() {
        super.setUp()
        PolicyLibraryProtocol.reset()
    }

    private func context() throws -> DesktopAPIContext {
        DesktopPolicyDrafts.keep(nil, for: DesktopPolicyLimits.builtInDefaultFamilyId)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PolicyLibraryProtocol.self]
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"https://library.example.test","token":"invented-policy-token"}"#.utf8)
        )
        return try DesktopAPIContext(api: DesktopAPI(connection: connection, sessionOverride: URLSession(configuration: configuration)), id: 1)
    }

    func testRetryRecoversTheCatalogueAndPolicyWithoutWriting() async throws {
        let context = try context()
        let library = DesktopPrivacyPoliciesModel()
        let policy = DesktopPrivacyPolicyModel(familyId: DesktopPolicyLimits.builtInDefaultFamilyId, name: "Default")
        PolicyLibraryProtocol.setUnavailable(true)
        await library.load(context: context)
        await policy.loadIfNeeded(context: context)
        XCTAssertNotNil(library.failure)
        XCTAssertNotNil(policy.failure)
        PolicyLibraryProtocol.setUnavailable(false)
        await library.load(context: context)
        await policy.loadIfNeeded(context: context)
        XCTAssertNil(library.failure)
        XCTAssertEqual(library.listing.map(\.name), ["Default"])
        XCTAssertNil(policy.failure)
        XCTAssertEqual(policy.currentVersion, 1)
        XCTAssertTrue(PolicyLibraryProtocol.log.allSatisfy { $0.hasPrefix("GET ") })
    }

    /// List → template → create → edit → save → history and its diff → restore → copy → rename → delete.
    func testPolicyLifecycleThroughTheOwnerSession() async throws {
        let context = try context()
        let client = DesktopPolicyClient(context: context)

        let library = DesktopPrivacyPoliciesModel()
        await library.load(context: context)
        XCTAssertEqual(library.listing.map(\.name), ["Default"])
        XCTAssertTrue(library.isDefault(library.listing[0]))
        XCTAssertNotNil(library.deletionBlocked(library.listing[0]), "the default is never offered for deletion")

        let templates = try await client.templates()
        XCTAssertEqual(templates.first(where: \.isDefault)?.id, "balanced")
        let created = try await client.create(name: "Family assistants", templateId: "guarded")
        let id = try XCTUnwrap(created.familyId)
        XCTAssertEqual(PolicyLibraryProtocol.logins, 1, "the first change opens the owner session")

        let model = DesktopPrivacyPolicyModel(familyId: id, name: "Family assistants")
        await model.load(context: context)
        XCTAssertEqual(model.draft, "# Guarded\nAsk first.")
        XCTAssertEqual(model.versions.map(\.number), [1])
        XCTAssertNotNil(model.access)
        XCTAssertNil(model.deletionBlocked(), "a new, unused policy can be deleted")

        model.edit("# Guarded\nAsk first.\nNever share health details.")
        XCTAssertTrue(model.canSave)
        let review = DesktopPolicyDiff.page(before: model.document?.policy ?? "", after: model.draft)
        XCTAssertEqual(review.added, 1)
        XCTAssertEqual(review.removed, 0)
        try await model.save(context: context)
        XCTAssertFalse(model.dirty)
        XCTAssertEqual(model.currentVersion, 2)
        XCTAssertEqual(model.versions.map(\.number), [2, 1])
        XCTAssertEqual(model.notice?.kind, .success)
        XCTAssertNil(DesktopPolicyDrafts.draft(for: id), "a saved draft is forgotten")

        let first = try await client.version(id, number: 1)
        XCTAssertEqual(DesktopPolicyDiff.page(before: model.document?.policy ?? "", after: first.policy ?? "").removed, 1)
        try await model.restore(model.versions[1], context: context)
        XCTAssertEqual(model.currentVersion, 3)
        XCTAssertEqual(model.draft, "# Guarded\nAsk first.")
        XCTAssertEqual(model.versions.first?.restoredFrom, 1)

        try await model.rename(to: "Household assistants", context: context)
        XCTAssertEqual(model.name, "Household assistants")
        XCTAssertEqual(PolicyLibraryProtocol.families[id]?.name, "Household assistants")

        try await model.copy(as: "Household copy", context: context)
        XCTAssertNotEqual(model.familyId, id, "the copy opens in place of the original")
        XCTAssertEqual(model.name, "Household copy")
        XCTAssertEqual(model.versions.first?.changeLabel, "Copied from another policy")

        try await model.delete(context: context)
        XCTAssertNil(PolicyLibraryProtocol.families[model.familyId])
        XCTAssertEqual(PolicyLibraryProtocol.logins, 1, "one session serves every change")
    }

    func testAnEndedSessionIsOpenedAgainOnce() async throws {
        let context = try context()
        _ = try await DesktopPolicyClient(context: context).create(name: "First", templateId: "balanced")
        PolicyLibraryProtocol.sessionValid = false
        _ = try await DesktopPolicyClient(context: context).create(name: "Second", templateId: "balanced")
        XCTAssertEqual(PolicyLibraryProtocol.logins, 2)
    }

    func testAConflictingSaveKeepsTheDraftAndLoadsTheLatestVersion() async throws {
        let context = try context()
        let id = DesktopPolicyLimits.builtInDefaultFamilyId
        let model = DesktopPrivacyPolicyModel(familyId: id, name: "Default")
        await model.load(context: context)
        model.edit("# Default\nShare nothing.")
        PolicyLibraryProtocol.families[id]?.versions.append(.init(number: 2, action: "edit", text: "# Default\nChanged elsewhere.", restoredFrom: nil))
        do {
            try await model.save(context: context)
            XCTFail("a save based on an older version must be refused")
        } catch {
            XCTAssertTrue(error.localizedDescription.contains("changed elsewhere"))
        }
        XCTAssertEqual(model.draft, "# Default\nShare nothing.", "the draft survives")
        XCTAssertEqual(model.document?.policy, "# Default\nChanged elsewhere.", "the latest version is what the review now compares with")
        XCTAssertEqual(model.notice?.kind, .warning)
        try await model.save(context: context)
        XCTAssertEqual(model.currentVersion, 3)
    }

    func testAnOpenPolicyFollowsChangesMadeElsewhereAndKeepsADraft() async throws {
        let context = try context()
        let id = DesktopPolicyLimits.builtInDefaultFamilyId
        let model = DesktopPrivacyPolicyModel(familyId: id, name: "Default")
        await model.load(context: context)
        PolicyLibraryProtocol.families[id]?.versions.append(.init(number: 2, action: "edit", text: "# Default\nNewer.", restoredFrom: nil))
        await model.refresh(context: context)
        XCTAssertEqual(model.draft, "# Default\nNewer.")
        XCTAssertEqual(model.versions.map(\.number).first, 2)
        XCTAssertNil(model.notice)
        model.edit("# Default\nMine.")
        PolicyLibraryProtocol.families[id]?.versions.append(.init(number: 3, action: "edit", text: "# Default\nNewest.", restoredFrom: nil))
        await model.refresh(context: context)
        XCTAssertEqual(model.draft, "# Default\nMine.")
        XCTAssertEqual(model.document?.policy, "# Default\nNewest.")
        XCTAssertEqual(model.notice?.kind, .warning)
        await model.refresh(context: context)
        XCTAssertEqual(model.currentVersion, 3)
    }

    func testAnUnsavedDraftSurvivesLeavingAndIsFlaggedWhenThePolicyMoved() async throws {
        let context = try context()
        let id = DesktopPolicyLimits.builtInDefaultFamilyId
        let first = DesktopPrivacyPolicyModel(familyId: id, name: "Default")
        await first.load(context: context)
        first.edit("# Default\nMy draft.")
        let again = DesktopPrivacyPolicyModel(familyId: id, name: "Default")
        await again.load(context: context)
        XCTAssertEqual(again.draft, "# Default\nMy draft.")
        XCTAssertNil(again.notice)
        PolicyLibraryProtocol.families[id]?.versions.append(.init(number: 2, action: "edit", text: "# Default\nNewer.", restoredFrom: nil))
        let later = DesktopPrivacyPolicyModel(familyId: id, name: "Default")
        await later.load(context: context)
        XCTAssertEqual(later.draft, "# Default\nMy draft.")
        XCTAssertEqual(later.notice?.kind, .warning)
        later.discard()
        XCTAssertNil(DesktopPolicyDrafts.draft(for: id))
    }

    func testChangesNeverCarryTheAppToken() async throws {
        let context = try context()
        _ = try await DesktopPolicyClient(context: context).create(name: "Invented", templateId: "balanced")
        XCTAssertEqual(PolicyLibraryProtocol.log.filter { $0.hasPrefix("POST") }, ["POST /portal/api/login", "POST /admin/privacy/policies"])
    }

    func testPolicyPickerPutsTheDefaultFirst() {
        let policies = [
            AccessPolicyFamilySummary(id: "b", name: "research", revision: "r"),
            AccessPolicyFamilySummary(id: "d", name: "Zeta default", revision: "r"),
            AccessPolicyFamilySummary(id: "a", name: "Household", revision: "r"),
        ]
        XCTAssertEqual(DesktopPrivacyPolicyPicker.ordered(policies, defaultId: "d").map(\.id), ["d", "a", "b"])
    }
}
