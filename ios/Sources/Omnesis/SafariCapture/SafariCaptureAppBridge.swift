// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import Foundation

/// App-side lifecycle of the Safari extension's credential: minted for the
/// current pairing, removed when the phone is unpaired. A build with no
/// Safari extension has no shared Keychain group and does nothing here.
@MainActor
public enum SafariCaptureAppBridge {
    private static var cachedSync: SafariCaptureCredentialSync?

    /// Called whenever the app has read its pairing; see
    /// `SafariCaptureCredentialSync.configure(pairing:)`.
    public static func configure(pairing: Pairing?) {
        sync()?.configure(pairing: pairing)
    }

    /// The phone was unpaired, or is about to be paired again.
    public static func clear() {
        sync()?.clear()
    }

    /// The step-up the gateway asked for before issuing the credential, if any.
    static var refusal: StepUpRefusal? {
        cachedSync?.refusal
    }

    private static func sync() -> SafariCaptureCredentialSync? {
        if let cachedSync { return cachedSync }
        guard let keychain = SafariCaptureCredentials.sharedKeychain() else { return nil }
        let sync = SafariCaptureCredentialSync(store: keychain) { request in
            try await OmnesisURLSession.shared.data(for: request)
        }
        cachedSync = sync
        return sync
    }
}
#endif
