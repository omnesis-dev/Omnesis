// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What Settings says about capturing the pages read in Safari.
public enum SafariCaptureStatus: Equatable, Sendable {
    /// This build carries no Safari extension.
    case unavailable
    case unpaired
    /// Paired, and the extension's credential is not stored yet.
    case preparing
    /// Paired, and the credential cannot be issued yet; see `SafariCaptureBlock`.
    case blocked(SafariCaptureBlock)
    case ready

    public static func current(pairing: Pairing?) -> SafariCaptureStatus {
        guard let keychain = SafariCaptureCredentials.sharedKeychain() else { return .unavailable }
        let stored = try? SafariCaptureCredentials.stored(keychain: keychain)
        return resolve(
            pairing: pairing,
            stored: stored,
            rejected: stored.map { SafariCaptureCredentials.isRejected($0, keychain: keychain) } ?? false
        )
    }

    static func resolve(
        pairing: Pairing?,
        stored: SafariCaptureCredentials.StoredCredential?,
        rejected: Bool
    )
        -> SafariCaptureStatus {
        guard let pairing else { return .unpaired }
        guard let stored,
              !rejected,
              stored.baseURL != nil,
              stored.url == pairing.url.absoluteString,
              stored.deviceId == pairing.deviceId,
              stored.generation == pairing.pairingGeneration
        else { return .preparing }
        return .ready
    }

    /// What is and is not read from Safari, in the wording of the phone's other sources.
    public static let ledger = PhoneSetupLedger(
        sent: [
            "The readable text of pages you stay on",
            "Each page's address and title",
            "When you read it and for how long",
            "A picture of the visible page, if page screenshots are on",
        ],
        staysLabel: "Never read",
        stays: [
            "Private Browsing tabs",
            "Sign-in, verification and checkout pages",
            "Sites you exclude, and everything while paused",
        ]
    )
}

/// Why the Safari extension's credential cannot be issued for now.
public enum SafariCaptureBlock: Equatable, Sendable {
    /// The gateway does not advertise phone web capture: it is older than
    /// this app, and would widen the token or let a resync wipe the pages.
    case gatewayUpdateNeeded
    /// The gateway asks for the owner's passkey, and this app can ask for it on the gateway's
    /// page (`GatewayStepUp`) once the person chooses to.
    case confirmWithPasskey
    /// The gateway refused for now: a security lock (`.unavailable`), or a passkey step-up this
    /// app cannot run there because the gateway is too old to offer its page (`.required`).
    case stepUp(StepUpRefusal)
}

/// How a passkey confirmation the person started from Settings → Safari ended.
public enum SafariCaptureConfirmation: Equatable, Sendable {
    /// Confirmed: the extension has its credential.
    case confirmed
    /// The person closed the gateway's page. Nothing changed.
    case cancelled
    /// The page returned without a confirmation the gateway kept for this iPhone.
    case notConfirmed
    /// A security lock came on; the block now says so.
    case unavailable
    /// The gateway could not be reached, or answered something else.
    case failed
}
