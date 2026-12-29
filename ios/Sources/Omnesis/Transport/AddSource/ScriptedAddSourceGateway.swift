// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG
import Foundation

/// A gateway that plays back a fixed catalogue and a list of sign-in records,
/// for previews and tests. It keeps what was asked of it.
final class ScriptedAddSourceGateway: AddSourceGateway, @unchecked Sendable {
    var catalogue: SourceCatalogue
    var running: Set<String> = []
    var objections: [String: String] = [:]
    var accounts: [String] = []
    var resolvedAccount = "local"
    var credentials: [SourceCredentialsEntry] = []
    /// The records a sign-in goes through; the last one stays.
    var records: [Result<SignInRecord, Error>] = []
    /// Failures by call name, thrown instead of answering.
    var failures: [String: Error] = [:]
    /// Runs inside `startSignIn`, before the flow id is handed back.
    var whileStarting: (@MainActor () -> Void)?
    /// Runs inside `signIn`, while the gateway is still answering.
    var whileReading: (@MainActor () -> Void)?
    /// Runs inside `sendSignInCode`, while the code is on its way.
    var whileSending: (@MainActor () async -> Void)?
    private(set) var calls: [String] = []
    private(set) var signInRequests: [SignInRequest] = []
    private(set) var added: [AddSourceRequest] = []

    init(catalogue: SourceCatalogue = SourceCatalogue()) {
        self.catalogue = catalogue
    }

    private func call(_ name: String, _ detail: String = "") throws {
        calls.append(detail.isEmpty ? name : "\(name) \(detail)")
        if let failure = failures[name] { throw failure }
    }

    private static func text(_ values: [String: String]) -> String {
        values.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ",")
    }

    @MainActor
    func sourceOffers() async throws -> [SourceOffer] {
        try call("offers")
        return catalogue.offers
    }

    @MainActor
    func listedSources() async throws -> [ListedSource] {
        try call("sources")
        return catalogue.sources
    }

    @MainActor
    func hostDevices() async throws -> [HostDevice] {
        try call("devices")
        return catalogue.devices
    }

    @MainActor
    func runningSourceIds(deviceId: String) async throws -> Set<String> {
        try call("running", deviceId)
        return running
    }

    @MainActor
    func objection(toParam name: String, value: String, offerId: String, deviceId: String) async throws -> String? {
        try call("check", "\(name)=\(value)")
        return objections[name]
    }

    @MainActor
    func discoverAccounts(offerId: String, deviceId: String) async throws -> [String] {
        try call("discover", offerId)
        return accounts
    }

    @MainActor
    func resolveAccount(offerId: String, deviceId: String, params: [String: String]) async throws -> String {
        try call("resolve", Self.text(params))
        return resolvedAccount
    }

    @MainActor
    func credentialsEntries(deviceId: String) async throws -> [SourceCredentialsEntry] {
        try call("credentials")
        return credentials
    }

    @MainActor
    func saveCredentials(fileKey: String, deviceId: String, fields: [String: String]) async throws {
        try call("save", "\(fileKey) \(Self.text(fields))")
    }

    func gatewayOrigin() async -> String {
        "https://gateway.example.org"
    }

    @MainActor
    func startSignIn(_ request: SignInRequest) async throws -> String {
        signInRequests.append(request)
        try call("start")
        whileStarting?()
        return "flow-\(signInRequests.count)"
    }

    @MainActor
    func signIn(flowId: String) async throws -> SignInRecord {
        try call("read")
        whileReading?()
        let record = records.count > 1 ? records.removeFirst() : records.first
        return try record?.get() ?? SignInRecord(state: "starting")
    }

    @MainActor
    func sendSignInCode(flowId: String, code: String, scope: String?) async throws {
        try call("code", [code, scope].compactMap { $0 }.joined(separator: " "))
        await whileSending?()
    }

    @MainActor
    func answerSignIn(flowId: String, challengeId: String, answer: [String: String]) async throws {
        try call("answer", "\(challengeId) \(Self.text(answer))")
    }

    @MainActor
    func sendWidgetResult(flowId: String, token: String, metadata: JSONValue) async throws {
        try call("widget", token)
    }

    @MainActor
    func cancelSignIn(flowId: String, reason: SignInCancelReason?) async throws {
        try call("cancel", reason.map { "\(flowId) \($0.rawValue)" } ?? flowId)
    }

    @MainActor
    func finishSigningInAgain(deviceId: String, providerType: String, accountId: String) async throws {
        try call("finish", "\(deviceId) \(providerType) \(accountId)")
    }

    @MainActor
    func addSource(_ request: AddSourceRequest) async throws -> [String] {
        added.append(request)
        try call("add", request.accountIds.joined(separator: ","))
        return request.accountIds.map { "\(request.descriptorId):\($0)" }
    }

    @MainActor
    func joinSource(sourceId: String, deviceId: String, params: [String: String]) async throws {
        try call("join", "\(sourceId) \(deviceId) \(Self.text(params))".trimmed)
    }

    @MainActor
    func changeMemberParams(sourceId: String, deviceId: String, params: [String: String]) async throws {
        try call("member", "\(sourceId) \(deviceId) \(Self.text(params))".trimmed)
    }

    @MainActor
    func changeMode(sourceId: String, mode: String) async throws {
        try call("mode", "\(sourceId) \(mode)")
    }

    @MainActor
    func resumeSource(sourceId: String) async throws {
        try call("resume", sourceId)
    }
}
#endif
