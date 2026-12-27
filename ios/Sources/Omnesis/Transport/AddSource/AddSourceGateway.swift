// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Each wire shape sits inside the one thing that reads it.
// swiftlint:disable nesting

/// What a request to start a sign-in carries.
struct SignInRequest: Encodable, Equatable {
    var sourceType: String
    var deviceId: String
    /// The account being signed in to again; nil when connecting a new one.
    var accountId: String?
    var params: [String: String]?
    /// Credentials that belong to the account being added.
    var credentials: [String: String]?
    /// The kinds of step this app draws.
    var renders = ["redirect", "code", "qr", "fields", "widget", "wait"]
    var returns = Returns()

    /// Where a sign-in may end for this phone to notice.
    struct Returns: Encodable, Equatable {
        /// The app listens on the loopback address the provider sends people to.
        var localhost = "caught"
        /// A sign-in page can open the app.
        var page = true
        /// The gateway's own words for the ways to leave out, as a challenge gave them.
        var skip: [String]?
    }
}

/// What the provider sent the browser back with instead of a code.
enum SignInCancelReason: String {
    /// The person said no there.
    case denied
    case failed
}

/// A new source, for every account it covers.
struct AddSourceRequest: Encodable, Equatable {
    var deviceId: String
    var descriptorId: String
    var accountIds: [String]
    var params: [String: String]?
    var settings: [String: JSONValue]?
}

/// The gateway calls behind adding a source and signing in to one again.
protocol AddSourceGateway: Sendable {
    func sourceOffers() async throws -> [SourceOffer]
    func listedSources() async throws -> [ListedSource]
    func hostDevices() async throws -> [HostDevice]
    /// The ids of the sources running on one computer, as it reports them.
    func runningSourceIds(deviceId: String) async throws -> Set<String>
    /// The computer's objection to a value, or nil when it accepts it.
    func objection(toParam name: String, value: String, offerId: String, deviceId: String) async throws -> String?
    func discoverAccounts(offerId: String, deviceId: String) async throws -> [String]
    func resolveAccount(offerId: String, deviceId: String, params: [String: String]) async throws -> String
    func credentialsEntries(deviceId: String) async throws -> [SourceCredentialsEntry]
    func saveCredentials(fileKey: String, deviceId: String, fields: [String: String]) async throws
    /// The address providers are told to send people back to.
    func gatewayOrigin() async -> String

    func startSignIn(_ request: SignInRequest) async throws -> String
    func signIn(flowId: String) async throws -> SignInRecord
    /// `scope` is what the provider said it granted, when it said so beside the code.
    func sendSignInCode(flowId: String, code: String, scope: String?) async throws
    func answerSignIn(flowId: String, challengeId: String, answer: [String: String]) async throws
    func sendWidgetResult(flowId: String, token: String, metadata: JSONValue) async throws
    /// Stops the sign-in; without a reason, the person left it.
    func cancelSignIn(flowId: String, reason: SignInCancelReason?) async throws
    /// Has the computer load the sign-in it just renewed.
    func finishSigningInAgain(deviceId: String, providerType: String, accountId: String) async throws

    func addSource(_ request: AddSourceRequest) async throws -> [String]
    func joinSource(sourceId: String, deviceId: String, params: [String: String]) async throws
    func changeMemberParams(sourceId: String, deviceId: String, params: [String: String]) async throws
    func changeMode(sourceId: String, mode: String) async throws
    func resumeSource(sourceId: String) async throws
}

extension AddSourceGateway {
    /// What can be set up and what is there already; without its sources or
    /// devices when the gateway would not name them.
    func catalogue() async throws -> SourceCatalogue {
        async let sources = try? listedSources()
        async let devices = try? hostDevices()
        let offers = try await sourceOffers()
        return await SourceCatalogue(offers: offers, sources: sources ?? [], devices: devices ?? [])
    }
}

extension AdminClient: AddSourceGateway {
    func sourceOffers() async throws -> [SourceOffer] {
        try await list("/admin/source-descriptors")
    }

    func listedSources() async throws -> [ListedSource] {
        try await list("/admin/sources")
    }

    func hostDevices() async throws -> [HostDevice] {
        try await list("/admin/devices")
    }

    func runningSourceIds(deviceId: String) async throws -> Set<String> {
        struct Snapshot: Decodable {
            struct Entry: Decodable { let enabled: Bool? }
            let configured: [String: Entry]?
        }
        let snapshot: Snapshot = try await read("GET", "/admin/sources/snapshot?deviceId=\(queryEncode(deviceId))")
        return Set((snapshot.configured ?? [:]).filter { $0.value.enabled == true }.keys)
    }

    func objection(toParam name: String, value: String, offerId: String, deviceId: String) async throws -> String? {
        struct Body: Encodable { let deviceId, descriptorId, paramName, value: String }
        struct Verdict: Decodable {
            let valid: Bool
            let error: String?
        }
        let verdict: Verdict = try await read(
            "POST",
            "/admin/sources/validate-param",
            Body(deviceId: deviceId, descriptorId: offerId, paramName: name, value: value)
        )
        return verdict.valid ? nil : (verdict.error ?? AddSourceCopy.paramInvalid)
    }

    func discoverAccounts(offerId: String, deviceId: String) async throws -> [String] {
        struct Body: Encodable { let descriptorId, deviceId: String }
        struct Found: Decodable { let accounts: [String]? }
        let found: Found = try await read(
            "POST",
            "/admin/sources/discover",
            Body(descriptorId: offerId, deviceId: deviceId)
        )
        return found.accounts ?? []
    }

    func resolveAccount(offerId: String, deviceId: String, params: [String: String]) async throws -> String {
        struct Body: Encodable {
            let deviceId, descriptorId: String
            let params: [String: String]
        }
        struct Resolved: Decodable { let accountId: String }
        let resolved: Resolved = try await read(
            "POST",
            "/admin/sources/resolve-account",
            Body(deviceId: deviceId, descriptorId: offerId, params: params)
        )
        return resolved.accountId
    }

    func credentialsEntries(deviceId: String) async throws -> [SourceCredentialsEntry] {
        try await list("/admin/credentials?deviceId=\(queryEncode(deviceId))")
    }

    func saveCredentials(fileKey: String, deviceId: String, fields: [String: String]) async throws {
        struct Body: Encodable {
            let deviceId: String
            let fields: [String: String]
        }
        try await send("POST", "/admin/credentials/\(percentEncode(fileKey))", Body(deviceId: deviceId, fields: fields))
    }

    func gatewayOrigin() async -> String {
        struct Reply: Decodable {
            struct Config: Decodable {
                struct Gateway: Decodable { let publicBaseUrl: String? }
                let gateway: Gateway?
            }

            let config: Config?
        }
        let configured = await (try? read("GET", "/admin/config") as Reply)?.config?.gateway?.publicBaseUrl
        let address = configured?.nilIfEmpty ?? baseURL.absoluteString
        return address.hasSuffix("/") ? String(address.dropLast()) : address
    }

    func startSignIn(_ request: SignInRequest) async throws -> String {
        struct Started: Decodable { let flowId: String }
        let started: Started = try await read("POST", "/admin/auth-flows", request)
        return started.flowId
    }

    func signIn(flowId: String) async throws -> SignInRecord {
        try await read("GET", flowPath(flowId))
    }

    func sendSignInCode(flowId: String, code: String, scope: String?) async throws {
        struct Body: Encodable {
            let code: String
            let scope: String?
        }
        try await send("POST", flowPath(flowId, "/code"), Body(code: code, scope: scope))
    }

    func answerSignIn(flowId: String, challengeId: String, answer: [String: String]) async throws {
        struct Body: Encodable {
            let challengeId: String
            let answer: [String: String]
        }
        try await send("POST", flowPath(flowId, "/answer"), Body(challengeId: challengeId, answer: answer))
    }

    func sendWidgetResult(flowId: String, token: String, metadata: JSONValue) async throws {
        struct Body: Encodable {
            let token: String
            let metadata: JSONValue
        }
        try await send("POST", flowPath(flowId, "/widget-result"), Body(token: token, metadata: metadata))
    }

    func cancelSignIn(flowId: String, reason: SignInCancelReason?) async throws {
        try await send("POST", flowPath(flowId, "/cancel"), reason.map { ["reason": $0.rawValue] } ?? [:])
    }

    func finishSigningInAgain(deviceId: String, providerType: String, accountId: String) async throws {
        struct Body: Encodable { let deviceId, providerType, accountId: String }
        try await send(
            "POST",
            "/admin/sources/reauth-finalize",
            Body(deviceId: deviceId, providerType: providerType, accountId: accountId)
        )
    }

    func addSource(_ request: AddSourceRequest) async throws -> [String] {
        struct Added: Decodable { let sourceIds: [String]? }
        let added: Added = try await read("POST", "/admin/sources/add", request)
        return added.sourceIds ?? []
    }

    func joinSource(sourceId: String, deviceId: String, params: [String: String]) async throws {
        struct Body: Encodable {
            let deviceId: String
            let memberConfig: [String: [String: String]]?
        }
        try await send(
            "POST",
            "/admin/sources/\(percentEncode(sourceId))/members",
            Body(deviceId: deviceId, memberConfig: params.isEmpty ? nil : ["params": params])
        )
    }

    func changeMemberParams(sourceId: String, deviceId: String, params: [String: String]) async throws {
        struct Body: Encodable { let configOverride: [String: [String: String]] }
        try await send(
            "PATCH",
            "/admin/sources/\(percentEncode(sourceId))/members/\(percentEncode(deviceId))",
            Body(configOverride: params.isEmpty ? [:] : ["params": params])
        )
    }

    func changeMode(sourceId: String, mode: String) async throws {
        try await send("PATCH", "/admin/sources/\(percentEncode(sourceId))", ["multiDeviceMode": mode])
    }

    func resumeSource(sourceId: String) async throws {
        try await send("PATCH", "/admin/sources/\(percentEncode(sourceId))", ["enabled": true])
    }

    // MARK: - Requests

    private func flowPath(_ flowId: String, _ suffix: String = "") -> String {
        "/admin/auth-flows/\(percentEncode(flowId))\(suffix)"
    }

    private func queryEncode(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? value
    }

    private func list<T: Decodable>(_ path: String) async throws -> [T] {
        let listing: ItemListing<T> = try await read("GET", path)
        return listing.items.items
    }

    private func read<T: Decodable>(_ method: String, _ path: String) async throws -> T {
        try await decodeOrThrow(T.self, from: dispatch(method: method, path: path, body: nil).0)
    }

    private func read<T: Decodable>(_ method: String, _ path: String, _ body: some Encodable) async throws -> T {
        try await decodeOrThrow(T.self, from: dispatch(method: method, path: path, body: encoder.encode(body)).0)
    }

    private func send(_ method: String, _ path: String, _ body: some Encodable) async throws {
        _ = try await dispatch(method: method, path: path, body: encoder.encode(body))
    }
}

private struct ItemListing<Item: Decodable>: Decodable {
    let items: ReadableList<Item>
}

/// The words for a request that failed.
enum AddSourceFailure {
    static func message(for error: Error) -> String {
        if let refusal = StepUpRefusal(error) { return refusal.message }
        if let gateway = error as? GatewayClient.Error {
            switch gateway {
            case .forbidden: return AddSourceCopy.scopeMissing
            case .serverError: return gateway.gatewaySentence ?? gateway.gatewayMessage ?? AddSourceCopy.errorFallback
            default: return AddSourceCopy.errorFallback
            }
        }
        if error is URLError { return AddSourceCopy.unreachable }
        return (error as? LocalizedError)?.errorDescription ?? AddSourceCopy.errorFallback
    }

    /// Whether the same request may well succeed a moment later.
    static func isPassing(_ error: Error) -> Bool {
        if let gateway = error as? GatewayClient.Error, case .serverError(let status, _) = gateway { return status >= 500 }
        return error is URLError
    }
}

extension String {
    fileprivate var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}

// swiftlint:enable nesting
