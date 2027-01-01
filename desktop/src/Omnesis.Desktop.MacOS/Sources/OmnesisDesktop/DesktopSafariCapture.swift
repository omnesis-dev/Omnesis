// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import CryptoKit
import DesktopCore
import Foundation
import Omnesis
import os
import SafariCaptureLink
import SafariServices

/// Whether Safari runs Omnesis's extension, as Safari reports it.
enum DesktopSafariExtensionState: Equatable {
    case unknown, off, on
    /// This copy of Omnesis cannot offer Safari capture (an unsigned build, or no Safari).
    case unavailable
}

/// Whether this Mac's Safari capture agent holds a credential it can send captures with.
enum DesktopSafariCredentialState: Equatable, Sendable {
    case unknown
    /// This Mac is still getting its own place in the library, or the credential is being made.
    case preparing
    case ready
    /// The library asks for the owner's passkey before it makes the credential.
    case needsPasskey
    /// The person turned Omnesis off in Login Items, so the capture agent may not run.
    case needsApproval
    /// The capture agent cannot be reached, or this build has none.
    case unavailable
}

/// Where the person is in turning Safari capture on, and what the app says about it. Turning it on
/// is optional: skipping it, or never starting, is never shown as something that needs the person.
struct DesktopSafariCaptureProgress: Equatable {
    enum Step: Int, CaseIterable {
        case openSettings, enable, allowWebsites
    }

    var extensionState: DesktopSafariExtensionState = .unknown
    var openedSettings = false
    /// Safari sent a page through the extension: proof it may read at least that website.
    var pageSeen = false
    /// The extension reported that Safari lets it read every website it asks for.
    var websitesAllowed = false
    var skipped = false
    var credential: DesktopSafariCredentialState = .unknown

    /// Whether Safari lets Omnesis read websites: from the extension's own report, or, when Safari
    /// has not woken the extension to report it, from a page that already arrived.
    var allowedOnWebsites: Bool {
        websitesAllowed || pageSeen
    }

    /// The step the person is on; nil once Safari lets Omnesis read websites.
    var current: Step? {
        if extensionState == .on { return allowedOnWebsites ? nil : .allowWebsites }
        return openedSettings ? .enable : .openSettings
    }

    func isDone(_ step: Step) -> Bool {
        guard let current else { return true }
        return step.rawValue < current.rawValue
    }

    var isOn: Bool {
        extensionState == .on && allowedOnWebsites
    }

    var available: Bool {
        extensionState != .unavailable
    }

    /// One plain line under the row's name.
    var detail: String {
        switch (extensionState, isOn) {
        case (.unavailable, _): "This copy of Omnesis can’t add an extension to Safari."
        case (_, true): "Pages you read in Safari are saved."
        case (.on, false): "Allow Omnesis on websites in Safari to finish."
        default: skipped ? "Optional. Turn it on any time." : "Keep the pages you read in Safari."
        }
    }
}

/// Why turning Safari capture on did not finish, in words the guide shows under the button.
enum DesktopSafariCaptureFailure: LocalizedError, Equatable {
    case noLibrary
    case agentUnavailable
    case passkeyStillNeeded
    case stillPreparing

    init?(_ state: DesktopSafariCredentialState) {
        switch state {
        case .unavailable: self = .agentUnavailable
        case .needsPasskey: self = .passkeyStillNeeded
        case .preparing: self = .stillPreparing
        case .unknown, .ready, .needsApproval: return nil
        }
    }

    var errorDescription: String? {
        switch self {
        case .noLibrary: "Omnesis isn’t connected to your library right now."
        case .agentUnavailable: "Omnesis’s Safari helper still isn’t running."
        case .passkeyStillNeeded: "Your library still needs your passkey."
        case .stillPreparing: "Your library couldn’t give Safari access yet. Try again in a minute."
        }
    }
}

/// Safari capture from the app's side: whether Safari runs the extension, whether it has sent a
/// page, and the capture-only credential the Safari capture agent sends with. The app makes that
/// credential for this Mac's own device whenever it has a library connection, in every mode, and
/// hands it to the service, which keeps it; the extension never sees it. The library on this Mac is
/// pinned to its exact certificate, and the connection carries that certificate, so when the library
/// renews it the connection changes and the app has the service pin the new one, with no new token
/// and nothing for the person to do.
@MainActor
@Observable
final class DesktopSafariCapture {
    static let extensionIdentifier = "dev.omnesis.desktop.safari-extension"
    static let skippedKey = "safariCaptureSkipped"
    /// How often the guide checks while it is on screen, while the person works in Safari.
    static let pollInterval: Duration = .seconds(2)

    private(set) var progress = DesktopSafariCaptureProgress()
    private var provisioning: Task<Void, Never>?
    /// When the credential was last asked for, so a library that cannot make one yet is asked again
    /// once a minute rather than on every check.
    private var lastAttempt: ContinuousClock.Instant?
    static let retryInterval: Duration = .seconds(60)
    private var api: DesktopAPI?
    private let defaults: UserDefaults
    private let log = Logger(subsystem: "dev.omnesis.desktop", category: "safari-capture")

    private let agent: DesktopSafariCaptureAgent

    init(defaults: UserDefaults = .standard, agent: DesktopSafariCaptureAgent = .live) {
        self.defaults = defaults
        self.agent = agent
        progress.skipped = defaults.bool(forKey: Self.skippedKey)
    }

    /// A rendered state, for previews and render tests.
    init(preview: DesktopSafariCaptureProgress) {
        defaults = UserDefaults(suiteName: "dev.omnesis.desktop.preview") ?? .standard
        agent = .live
        progress = preview
        previewing = true
    }

    private var previewing = false
    /// Off in a store that runs no background runtime (tests): the state is then never read from
    /// Safari or the capture agent, the agent is not registered, and no credential is made.
    var isLive = true

    // MARK: - Person's choices

    func skip() {
        progress.skipped = true
        defaults.set(true, forKey: Self.skippedKey)
    }

    /// Opens Safari's Extensions settings with Omnesis selected: the one thing the person must do.
    func openSafariSettings() {
        progress.openedSettings = true
        progress.skipped = false
        defaults.set(false, forKey: Self.skippedKey)
        guard !previewing else { return }
        SFSafariApplication.showPreferencesForExtension(withIdentifier: Self.extensionIdentifier) { [log] error in
            if let error { log.error("Safari settings did not open: \(String(describing: error), privacy: .public)") }
        }
    }

    // MARK: - Observation

    /// Keeps the state current while a view showing it is on screen: at once, every two seconds, and
    /// whenever Omnesis comes back to the front.
    func observe() async {
        guard !previewing, isLive else { return }
        await refresh()
        let activation = NotificationCenter.default.notifications(named: NSApplication.didBecomeActiveNotification)
        await withTaskGroup(of: Void.self) { group in
            group.addTask { @MainActor [weak self] in
                for await _ in activation {
                    await self?.refresh()
                }
            }
            group.addTask { @MainActor [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: Self.pollInterval)
                    await self?.refresh()
                }
            }
            await group.next()
            group.cancelAll()
        }
    }

    func refresh() async {
        guard !previewing, isLive else { return }
        progress.extensionState = await Self.extensionState()
        let agent = agent
        if let blocked = await Task.detached(priority: .utility, operation: { agent.blocked }).value {
            progress.credential = blocked
            return
        }
        if progress.credential == .needsApproval { progress.credential = .unknown }
        if let status = await Self.serviceStatus() {
            progress.pageSeen = status.pageSeen
            progress.websitesAllowed = status.websitesAllowed
            // The service lost or refused what it held (removed, or the library revoked it).
            if progress.credential == .unavailable || (progress.credential == .ready && !status.usable) {
                progress.credential = .unknown
            }
        } else {
            progress.credential = .unavailable
        }
        guard let api, provisioning == nil, progress.credential != .ready, progress.credential != .needsPasskey,
              lastAttempt.map({ ContinuousClock.now - $0 >= Self.retryInterval }) ?? true else { return }
        follow(api)
    }

    private static func extensionState() async -> DesktopSafariExtensionState {
        await withCheckedContinuation { continuation in
            SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionIdentifier) { state, error in
                if error != nil || state == nil {
                    continuation.resume(returning: .unavailable)
                } else {
                    continuation.resume(returning: state?.isEnabled == true ? .on : .off)
                }
            }
        }
    }

    // MARK: - Credential

    /// Called whenever the app's library connection changes. No connection is not a disconnection:
    /// the service keeps what it holds, so pages already queued in Safari still have their owner.
    func follow(_ api: DesktopAPI?) {
        self.api = api
        guard let api, !previewing, isLive else { return }
        provisioning?.cancel()
        lastAttempt = ContinuousClock.now
        let agent = agent
        provisioning = Task { [weak self] in
            let blocked = await Task.detached(priority: .utility, operation: { agent.blocked }).value
            let outcome: DesktopSafariCredentialState = if let blocked { blocked } else { await Self.provision(api, confirm: nil) }
            guard !Task.isCancelled, let self else { return }
            provisioning = nil
            if self.api === api { progress.credential = outcome }
        }
    }

    /// Makes the credential after the person confirmed with their passkey on the library's page.
    /// Throws when the credential still could not be made, so the button that asked can say so.
    func confirmWithPasskey() async throws {
        guard !previewing else { return }
        guard let api else { throw DesktopSafariCaptureFailure.noLibrary }
        let outcome = await Self.provision(api, confirm: DesktopStepUpBrowser.confirm)
        progress.credential = outcome
        if let failure = DesktopSafariCaptureFailure(outcome) { throw failure }
    }

    /// Tries again to start the capture agent and give it a credential, after either failed.
    /// Throws when it still cannot, so the button that asked can say so.
    func retry() async throws {
        guard !previewing, isLive else { return }
        lastAttempt = nil
        progress.credential = .unknown
        await refresh()
        await provisioning?.value
        if let failure = DesktopSafariCaptureFailure(progress.credential) { throw failure }
    }

    /// Omnesis is being removed from this Mac: the capture agent drops its credential and what it
    /// remembers, then is unregistered, so Safari keeps nothing it could send and nothing to send it to.
    func forget() {
        provisioning?.cancel()
        provisioning = nil
        api = nil
        progress.credential = .unknown
        guard !previewing, isLive else { return }
        let agent = agent
        Task.detached(priority: .utility) {
            _ = try? Self.ask(.forget)
            try? agent.unregister()
        }
    }

    nonisolated static func provision(_ api: DesktopAPI, confirm: GatewayStepUp.Confirm?) async -> DesktopSafariCredentialState {
        guard let deviceId = api.connection.deviceId else { return .preparing }
        let status: [String: Any]
        do {
            status = try await askInBackground(.status)
        } catch {
            return .unavailable
        }
        let plan = DesktopSafariCredentialPlan(connection: api.connection, deviceId: deviceId)
        switch plan.step(from: status["credential"] as? [String: Any]) {
        case .current:
            return .ready
        case .repin:
            // The library renewed its certificate: the service keeps its token and pins the new one.
            if let moved = try? await askInBackground(.repin, fields: plan.repinFields),
               let held = moved["credential"] as? [String: Any], plan.isCurrent(held) { return .ready }
        case .mint:
            break
        }
        do {
            let token = try await mint(api, deviceId: deviceId, confirm: confirm)
            guard let credential = plan.credential(token: token) else { return .unavailable }
            let data = try JSONEncoder().encode(credential)
            guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { return .unavailable }
            let stored = try await askInBackground(.store, fields: ["credential": object])
            return stored["ok"] as? Bool == true ? .ready : .unavailable
        } catch DesktopAPIError.refusal(428, _, _) {
            return .needsPasskey
        } catch {
            if StepUpRefusal(error) == .required { return .needsPasskey }
            Logger(subsystem: "dev.omnesis.desktop", category: "safari-capture")
                .error("Safari capture credential was not made: \(String(describing: error), privacy: .public)")
            return .preparing
        }
    }

    private nonisolated static func mint(_ api: DesktopAPI, deviceId: String, confirm: GatewayStepUp.Confirm?) async throws -> String {
        struct Minted: Decodable {
            let deviceId: String
            let scopes: [String]
            let token: String
        }
        let body: [String: Any] = ["deviceId": deviceId, "scopes": [SafariCaptureCredentials.scope], "name": "safari"]
        let minted: Minted
        if let confirm {
            guard let url = URL(string: "admin/tokens", relativeTo: api.connection.url)?.absoluteURL else { throw URLError(.badURL) }
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("Bearer \(api.connection.token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            let (data, response) = try await DesktopStepUpSession(base: api.transport, confirm: confirm).data(for: request)
            guard let http = response as? HTTPURLResponse, (200 ..< 300).contains(http.statusCode) else {
                throw URLError(.badServerResponse)
            }
            minted = try JSONDecoder().decode(Minted.self, from: data)
        } else {
            minted = try await api.request("POST", "admin/tokens", body: body)
        }
        guard minted.deviceId == deviceId, minted.scopes == [SafariCaptureCredentials.scope], !minted.token.isEmpty else {
            throw URLError(.badServerResponse)
        }
        return minted.token
    }

    nonisolated static func ask(_ operation: SafariCaptureLink.Operation, fields: [String: Any] = [:]) throws -> [String: Any] {
        try SafariCaptureLink.decode(exchange(SafariCaptureLink.request(operation, fields: fields)))
    }

    /// The same question, with the blocking exchange kept off the caller's thread.
    private nonisolated static func askInBackground(
        _ operation: SafariCaptureLink.Operation,
        fields: [String: Any] = [:]
    ) async throws -> [String: Any] {
        let request = try SafariCaptureLink.request(operation, fields: fields)
        let reply = try await Task.detached(priority: .utility) { try exchange(request) }.value
        return try SafariCaptureLink.decode(reply)
    }

    /// The credential goes only over a connection whose other end is signed as the capture agent.
    private nonisolated static func exchange(_ request: Data) throws -> Data {
        try SafariCaptureClient.live().exchange(request, timeout: .seconds(5))
    }

    private nonisolated static func serviceStatus() async -> (pageSeen: Bool, websitesAllowed: Bool, usable: Bool)? {
        guard let status = try? await askInBackground(.status),
              status["ok"] as? Bool == true else { return nil }
        let held = status["credential"] as? [String: Any]
        return (
            status["pageSeen"] as? Bool == true,
            status["websitesAllowed"] as? Bool == true,
            held != nil && held?["rejected"] as? Bool == false
        )
    }
}

/// The credential this Mac's connection calls for: its own device, the library address the
/// Safari capture agent can reach on its own, and that library's certificate identity.
struct DesktopSafariCredentialPlan: Equatable {
    let deviceId: String
    /// Changes when this Mac is connected again, so a new connection gets a new credential.
    let generation: String
    let url: String
    let tlsMode: PairingTlsMode
    let fingerprint: String?
    let spkiFingerprint: String?
    let directCandidates: [GatewayDirectCandidate]?

    init(connection: DesktopConnection, deviceId: String) {
        self.deviceId = deviceId
        generation = SHA256.hash(data: Data(connection.token.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
        if let capture = connection.capture {
            // A library on another computer, reached at its own address as a phone reaches it.
            url = capture.url.absoluteString
            if let spki = capture.spkiFingerprint {
                tlsMode = .pinnedKeyStrict
                fingerprint = nil
                spkiFingerprint = spki
                directCandidates = capture.directCandidates?.map { GatewayDirectCandidate(address: $0.address, port: $0.port) } ?? []
            } else {
                tlsMode = .pinnedLeaf
                fingerprint = capture.fingerprint
                spkiFingerprint = nil
                directCandidates = nil
            }
        } else {
            // The library on this Mac, at its own address, pinned to its own certificate.
            url = connection.url.absoluteString
            tlsMode = .pinnedLeaf
            fingerprint = connection.certificatePEM.flatMap(Self.fingerprint(pem:))
            spkiFingerprint = nil
            directCandidates = nil
        }
    }

    func credential(token: String) -> SafariCaptureCredentials.StoredCredential? {
        let credential = SafariCaptureCredentials.StoredCredential(
            url: url,
            token: token,
            deviceId: deviceId,
            generation: generation,
            tlsMode: tlsMode.rawValue,
            fingerprint: fingerprint,
            spkiFingerprint: spkiFingerprint,
            directCandidates: directCandidates
        )
        return credential.baseURL == nil ? nil : credential
    }

    /// What the app does about the credential the service reports holding.
    enum Step: Equatable {
        /// It is this one, and the library has not refused it.
        case current
        /// It is this one but for the certificate pin: this Mac's library renewed its certificate.
        case repin
        /// There is none, or it belongs to another connection, address or device, or was refused.
        case mint
    }

    func step(from held: [String: Any]?) -> Step {
        guard let held else { return .mint }
        if isCurrent(held) { return .current }
        let renewed = tlsMode == .pinnedLeaf && spkiFingerprint == nil && fingerprint != nil &&
            held["deviceId"] as? String == deviceId && held["generation"] as? String == generation &&
            held["url"] as? String == url && held["tlsMode"] as? String == tlsMode.rawValue &&
            held["spkiFingerprint"] == nil && held["rejected"] as? Bool == false
        return renewed ? .repin : .mint
    }

    /// The `repin` request: the credential it applies to and the certificate it now pins.
    var repinFields: [String: Any] {
        ["deviceId": deviceId, "generation": generation, "url": url, "fingerprint": fingerprint ?? ""]
    }

    /// Whether the credential the service reports is this one, and the library has not refused it.
    func isCurrent(_ held: [String: Any]) -> Bool {
        held["deviceId"] as? String == deviceId && held["generation"] as? String == generation &&
            held["url"] as? String == url && held["tlsMode"] as? String == tlsMode.rawValue &&
            held["fingerprint"] as? String == fingerprint && held["spkiFingerprint"] as? String == spkiFingerprint &&
            held["rejected"] as? Bool == false
    }

    static func fingerprint(pem: String) -> String? {
        let base64 = pem.replacingOccurrences(of: "-----BEGIN CERTIFICATE-----", with: "")
            .replacingOccurrences(of: "-----END CERTIFICATE-----", with: "")
            .components(separatedBy: .whitespacesAndNewlines).joined()
        guard let der = Data(base64Encoded: base64) else { return nil }
        return SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
    }
}
