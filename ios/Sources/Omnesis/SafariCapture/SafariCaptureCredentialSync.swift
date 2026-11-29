// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import OSLog

/// Keeps the Safari extension's credential in step with the app's pairing:
/// one is minted for a pairing, rewritten when only the pairing's direct
/// addresses change, and never kept for a pairing that has ended.
@MainActor
final class SafariCaptureCredentialSync {
    /// Whether the gateway behind a pairing supports phone web capture.
    typealias GatewaySupport = @Sendable (Pairing) async throws -> Bool

    private let store: PairingStore
    private let request: SafariCaptureCredentialProvisioner.Request
    private let gatewaySupports: GatewaySupport
    private var current: Pairing?
    private var minting: Pairing?
    /// Counts explicit removals, so a mint that was under way during one
    /// knows its pairing ended even if another has begun since.
    private var removals = 0
    /// Why the last attempt could not issue the credential, when the gateway
    /// is too old for it or asked for a passkey step-up. Cleared by the next
    /// success and by unpairing.
    private(set) var block: SafariCaptureBlock?

    init(
        store: PairingStore,
        request: @escaping SafariCaptureCredentialProvisioner.Request,
        gatewaySupports: @escaping GatewaySupport
    ) {
        self.store = store
        self.request = request
        self.gatewaySupports = gatewaySupports
    }

    /// Called whenever the app has read its pairing. No pairing here is not
    /// an unpairing: a Keychain that could not be read reports none too, and
    /// removing the credential on that would make Safari drop its queue.
    /// Returns the provisioning it started, which also covers any follow-up
    /// for a pairing that changed while it ran.
    @discardableResult
    func configure(pairing: Pairing?) -> Task<Void, Never>? {
        current = pairing
        // One provisioning at a time for a pairing's authority: a second mint
        // would leave an extra token on the device that nothing holds. A
        // pairing whose direct addresses alone changed is written once the
        // running one finishes.
        guard let pairing else { return nil }
        if let minting, minting.sameAuthority(as: pairing) { return nil }
        minting = pairing
        let startedAt = removals
        let provisioner = SafariCaptureCredentialProvisioner(pairing: pairing, store: store, request: request)
        return Task { [self] in
            do {
                guard try await gatewaySupports(pairing) else {
                    if isCurrent(pairing, since: startedAt) { block = .gatewayUpdateNeeded }
                    if minting == pairing { minting = nil }
                    return
                }
                try await provisioner.ensure { [self] in await isCurrent(pairing, since: startedAt) }
                if isCurrent(pairing, since: startedAt) { block = nil }
            } catch {
                // See #1377 — the app cannot run the passkey step-up yet, so the refusal is shown.
                if isCurrent(pairing, since: startedAt) { block = Self.stepUpRefusal(error).map { .stepUp($0) } }
                AppLog.make(category: "safari-capture").debug(
                    "Safari capture credential deferred: \(String(describing: error))"
                )
            }
            if minting == pairing { minting = nil }
            await settle(after: pairing, since: startedAt)
        }
    }

    /// The phone was unpaired, or is about to be paired again.
    func clear() {
        current = nil
        block = nil
        removals += 1
        SafariCaptureCredentials.clear(keychain: store)
    }

    /// Whether the gateway at `pairing` advertises phone web capture on its
    /// public `/health`.
    static func gatewaySupportsPhoneWebCapture(
        _ pairing: Pairing,
        request: SafariCaptureCredentialProvisioner.Request
    ) async throws
        -> Bool {
        guard let url = URL(string: "/health", relativeTo: pairing.url)?.absoluteURL else { return false }
        var health = URLRequest(url: url)
        health.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await request(health)
        guard let http = response as? HTTPURLResponse, (200 ... 299).contains(http.statusCode) else {
            throw SafariCaptureCredentialError.invalidResponse
        }
        struct Health: Decodable { let capabilities: GatewayCapabilities? }
        return (try? JSONDecoder().decode(Health.self, from: data))?.capabilities?.supportsPhoneWebCapture ?? false
    }

    /// The step-up the gateway asked for, when `error` is that refusal.
    static func stepUpRefusal(_ error: Error) -> StepUpRefusal? {
        guard case .serverError(let status, let body) = error as? SafariCaptureCredentialError else { return nil }
        return StepUpRefusal(GatewayClient.Error.serverError(status: status, body: body))
    }

    /// Whether `pairing` still holds the authority in force: the same device,
    /// generation, address and trust, whatever its direct addresses.
    private func isCurrent(_ pairing: Pairing, since startedAt: Int) -> Bool {
        removals == startedAt && current?.sameAuthority(as: pairing) == true
    }

    /// The pairing can end or change in the instant between the last check
    /// and the write. Whatever is stored must belong to the pairing in force,
    /// with its latest direct addresses.
    private func settle(after pairing: Pairing, since startedAt: Int) async {
        if isCurrent(pairing, since: startedAt) {
            if let current, current != pairing { await configure(pairing: current)?.value }
            return
        }
        guard let stored = try? SafariCaptureCredentials.stored(keychain: store) else { return }
        guard let current else {
            if removals != startedAt { SafariCaptureCredentials.clear(keychain: store) }
            return
        }
        if SafariCaptureStatus.resolve(pairing: current, stored: stored, rejected: false) != .ready {
            SafariCaptureCredentials.clear(keychain: store)
            if minting == nil { await configure(pairing: current)?.value }
        }
    }
}
