// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import OSLog

/// Keeps the Safari extension's credential in step with the app's pairing:
/// one is minted for a pairing, rewritten when only the pairing's direct
/// addresses change, and never kept for a pairing that has ended.
@MainActor
final class SafariCaptureCredentialSync {
    private let store: PairingStore
    private let request: SafariCaptureCredentialProvisioner.Request
    private var current: Pairing?
    private var minting: Pairing?
    /// Counts explicit removals, so a mint that was under way during one
    /// knows its pairing ended even if another has begun since.
    private var removals = 0
    /// Why the last attempt to issue the credential was refused, when the
    /// gateway asked for a passkey step-up. Cleared by the next success and
    /// by unpairing.
    private(set) var refusal: StepUpRefusal?

    init(store: PairingStore, request: @escaping SafariCaptureCredentialProvisioner.Request) {
        self.store = store
        self.request = request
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
                try await provisioner.ensure { [self] in await isCurrent(pairing, since: startedAt) }
                if isCurrent(pairing, since: startedAt) { refusal = nil }
            } catch {
                // See #1377 — the app cannot run the passkey step-up yet, so the refusal is shown.
                if isCurrent(pairing, since: startedAt) { refusal = Self.stepUpRefusal(error) }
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
        refusal = nil
        removals += 1
        SafariCaptureCredentials.clear(keychain: store)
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
