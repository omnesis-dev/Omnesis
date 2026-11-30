// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import OSLog

/// Keeps the Safari extension's credential in step with the app's pairing:
/// one is minted for a pairing, rewritten when only the pairing's direct
/// addresses change, and never kept for a pairing that has ended.
@MainActor
final class SafariCaptureCredentialSync {
    /// What the gateway behind a pairing serves, from its public `/health`.
    typealias GatewaySupport = @Sendable (Pairing) async throws -> GatewayCapabilities

    private let store: PairingStore
    private let request: SafariCaptureCredentialProvisioner.Request
    private let gatewaySupports: GatewaySupport
    /// Shows the gateway's step-up page; nil where the app can't show one.
    private let confirm: GatewayStepUp.Confirm?
    private var current: Pairing?
    private var minting: Pairing?
    /// Counts explicit removals, so a mint that was under way during one
    /// knows its pairing ended even if another has begun since.
    private var removals = 0
    /// Why the last attempt could not issue the credential, when the gateway
    /// is too old for it or asked for a passkey step-up. Cleared by the next
    /// success and by unpairing. A background attempt never shows the
    /// gateway's page: it leaves `.confirmWithPasskey` for the person to start.
    private(set) var block: SafariCaptureBlock?

    init(
        store: PairingStore,
        request: @escaping SafariCaptureCredentialProvisioner.Request,
        gatewaySupports: @escaping GatewaySupport,
        confirm: GatewayStepUp.Confirm? = nil
    ) {
        self.store = store
        self.request = request
        self.gatewaySupports = gatewaySupports
        self.confirm = confirm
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
            var capabilities = GatewayCapabilities()
            do {
                capabilities = try await gatewaySupports(pairing)
                guard capabilities.supportsPhoneWebCapture else {
                    if isCurrent(pairing, since: startedAt) { block = .gatewayUpdateNeeded }
                    if minting == pairing { minting = nil }
                    return
                }
                try await provisioner.ensure { [self] in await isCurrent(pairing, since: startedAt) }
                if isCurrent(pairing, since: startedAt) { block = nil }
            } catch {
                if isCurrent(pairing, since: startedAt) {
                    block = Self.block(for: Self.stepUpRefusal(error), canConfirm: canConfirm(on: capabilities))
                }
                AppLog.make(category: "safari-capture").debug(
                    "Safari capture credential deferred: \(String(describing: error))"
                )
            }
            if minting == pairing { minting = nil }
            await settle(after: pairing, since: startedAt)
        }
    }

    /// Runs the passkey step-up the gateway asked for, on its page in the sign-in browser, and
    /// mints the credential with it. Only while `block` is `.confirmWithPasskey`, and only when the
    /// person asked: it shows the gateway's page.
    func confirmWithPasskey() async -> SafariCaptureConfirmation {
        guard block == .confirmWithPasskey, let pairing = current, minting == nil, let confirm else {
            return .failed
        }
        minting = pairing
        let startedAt = removals
        let stepUp = GatewayStepUp(request: request, confirm: confirm)
        let provisioner = SafariCaptureCredentialProvisioner(pairing: pairing, store: store) { try await stepUp.send($0) }
        let outcome: SafariCaptureConfirmation
        var next: SafariCaptureBlock? = .confirmWithPasskey
        do {
            try await provisioner.ensure { [self] in await isCurrent(pairing, since: startedAt) }
            outcome = .confirmed
            next = nil
        } catch GatewayStepUpError.cancelled {
            outcome = .cancelled
        } catch GatewayStepUpError.notConfirmed {
            outcome = .notConfirmed
        } catch GatewayStepUpError.unavailable {
            outcome = .unavailable
            next = .stepUp(.unavailable)
        } catch {
            // A second refusal after a confirmed step-up, or a lock that came on just then.
            let refusal = Self.stepUpRefusal(error)
            outcome = refusal == .unavailable ? .unavailable : refusal == .required ? .notConfirmed : .failed
            if refusal == .unavailable { next = .stepUp(.unavailable) }
            AppLog.make(category: "safari-capture").debug(
                "Safari capture step-up did not finish: \(String(describing: error))"
            )
        }
        if isCurrent(pairing, since: startedAt) { block = next }
        if minting == pairing { minting = nil }
        await settle(after: pairing, since: startedAt)
        return outcome
    }

    /// The phone was unpaired, or is about to be paired again.
    func clear() {
        current = nil
        block = nil
        removals += 1
        SafariCaptureCredentials.clear(keychain: store)
    }

    /// What the gateway at `pairing` advertises on its public `/health`:
    /// phone web capture, and whether this app can step up there.
    static func gatewayCapabilities(
        _ pairing: Pairing,
        request: SafariCaptureCredentialProvisioner.Request
    ) async throws
        -> GatewayCapabilities {
        guard let url = URL(string: "/health", relativeTo: pairing.url)?.absoluteURL else { return GatewayCapabilities() }
        var health = URLRequest(url: url)
        health.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await request(health)
        guard let http = response as? HTTPURLResponse, (200 ... 299).contains(http.statusCode) else {
            throw SafariCaptureCredentialError.invalidResponse
        }
        struct Health: Decodable { let capabilities: GatewayCapabilities? }
        return (try? JSONDecoder().decode(Health.self, from: data))?.capabilities ?? GatewayCapabilities()
    }

    /// The block a refusal leaves: a step-up this app can run here waits for the person to
    /// start it; any other is shown as it is.
    static func block(for refusal: StepUpRefusal?, canConfirm: Bool) -> SafariCaptureBlock? {
        guard let refusal else { return nil }
        return refusal == .required && canConfirm ? .confirmWithPasskey : .stepUp(refusal)
    }

    /// Whether the person can be offered the gateway's step-up page from here.
    private func canConfirm(on capabilities: GatewayCapabilities) -> Bool {
        confirm != nil && capabilities.supportsAppStepUp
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
