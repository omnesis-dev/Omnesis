// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The words of a paired device: its build, its health, its trust in the
/// gateway, and how it is notified.
enum DeviceCareCopy {
    static var updateMenu: String {
        String(localized: "Update device")
    }

    static func updateAll(_ count: Int) -> String {
        String(localized: "Update all (\(count))")
    }

    static var updateConfirm: String {
        String(localized: "Update")
    }

    static var updateAllConfirm: String {
        String(localized: "Update all")
    }

    static func updateTitle(name: String, target: String) -> String {
        String(format: String(localized: "Update \"%1$@\" to %2$@?"), name, target)
    }

    static func updateManyTitle(count: Int, target: String) -> String {
        String(format: String(localized: "Update %1$lld devices to %2$@?"), count, target)
    }

    static func updateBody(_ cmd: String) -> String {
        String(localized: """
        Each runs its own \(cmd) on its own host and restarts. Devices this gateway does not command \
        are left alone.
        """)
    }

    static var updateUnknown: String {
        String(localized: "unknown")
    }

    static var updateOffline: String {
        String(localized: "(offline — sent on reconnect)")
    }

    static func updateAsked(_ names: String) -> String {
        String(localized: "Update sent to \(names). The version of each device changes once it has restarted.")
    }

    static func statePending(_ version: String) -> String {
        String(localized: "Update to \(version) is waiting for the device.")
    }

    static func stateUpdating(_ version: String) -> String {
        String(localized: "Updating to \(version)…")
    }

    static var stateRestart: String {
        String(localized: "Restart it on its own machine to finish updating.")
    }

    static var stateUnsupported: String {
        String(localized: "Update it on its own machine.")
    }

    static var stateFailed: String {
        String(localized: "Update failed.")
    }

    static var versionUnsupported: String {
        String(localized: "Too old for this gateway. Update it before it can sync again.")
    }

    static var updateAvailable: String {
        String(localized: "Update available")
    }

    /// Why a device is behind the gateway: a phone waits for its store, a computer for its owner.
    static func behind(_ device: DeviceRecord) -> String {
        device.isPhone
            ? String(localized: "Older than the gateway. An app update can take a while to reach the store.")
            : String(localized: "Older than the gateway.")
    }

    static var healthHeading: String {
        String(localized: "Health")
    }

    static var healthRunAll: String {
        String(localized: "Run health checks")
    }

    static var healthRunAgain: String {
        String(localized: "Run again")
    }

    static var healthRetry: String {
        String(localized: "Retry")
    }

    static var healthNotChecked: String {
        String(localized: "Not checked.")
    }

    static var healthPendingOnline: String {
        String(localized: "Waiting for the device to begin.")
    }

    static var healthPendingOffline: String {
        String(localized: "It will run when the device reconnects.")
    }

    static var healthRunning: String {
        String(localized: "Running health checks…")
    }

    static var healthFailed: String {
        String(localized: "Health checks failed.")
    }

    static var healthNa: String {
        String(localized: "Health checks are not applicable to this device.")
    }

    static func healthCompleted(_ time: String) -> String {
        String(localized: "Completed \(time)")
    }

    static var healthUnavailable: String {
        String(localized: "The completed report is unavailable.")
    }

    static var healthNoneAvailable: String {
        String(localized: "No device health checks are available.")
    }

    static var healthHealthy: String {
        String(localized: "Everything looks healthy")
    }

    static func healthProblems(errors: Int, warnings: Int) -> String {
        String(format: String(localized: "Failures: %1$lld. Warnings: %2$lld."), errors, warnings)
    }

    static func healthOthers(_ count: Int) -> String {
        String(localized: "Other checks (\(count))")
    }

    static var healthAsked: String {
        String(localized: "Health checks asked for. Open a device to see its report.")
    }

    static var needsRepair: String {
        String(localized: "Needs re-pairing")
    }

    static var needsReauth: String {
        String(localized: "Needs re-authorization")
    }

    static var certChanged: String {
        String(localized: "Certificate changed")
    }

    static var pinnedCert: String {
        String(localized: "Pinned certificate")
    }

    static var repairHint: String {
        String(localized: """
        This device still hosts sources. Repair it to bring it back with its identity, sources and \
        position intact.
        """)
    }

    static func tlsStranded(_ date: String) -> String {
        String(localized: """
        Paired before the gateway replaced its certificate on \(date) and silent since, so it may still \
        trust the old one.
        """)
    }

    static func tlsPinned(_ date: String) -> String {
        String(localized: """
        Trusts only the certificate the gateway serves now, so it loses its connection when the gateway \
        renews it on \(date).
        """)
    }

    static var notifications: String {
        String(localized: "Notifications")
    }

    static var transport: String {
        String(localized: "Transport")
    }

    static var transportApns: String {
        String(localized: "Direct APNs")
    }

    static var transportFcm: String {
        String(localized: "Direct FCM")
    }

    static var transportRelay: String {
        String(localized: "Relay")
    }

    static var transportSocket: String {
        String(localized: "Live device connection")
    }

    static var transportNone: String {
        String(localized: "Not configured")
    }

    static var relayAllowed: String {
        String(localized: "Relay allowed")
    }

    static func relayApproved(_ time: String) -> String {
        String(localized: "approved \(time)")
    }

    static var relayWaiting: String {
        String(localized: "Relay approval is waiting on this phone.")
    }

    static var withdraw: String {
        String(localized: "Withdraw")
    }

    static func withdrawTitle(_ name: String) -> String {
        String(localized: "Withdraw relay access for \"\(name)\"?")
    }

    static var withdrawBody: String {
        String(localized: """
        Notifications through the relay stop immediately. The phone can ask you to allow them again \
        later.
        """)
    }

    static func withdrawn(_ name: String) -> String {
        String(localized: "Relay access withdrawn for \(name).")
    }

    static func revokeTitle(_ name: String) -> String {
        String(localized: "Revoke device \"\(name)\"?")
    }

    static var revokeBody: String {
        String(localized: """
        Its device tokens are invalidated and any live connection is closed. Its sources and their data \
        stay put; pairing the same device again reclaims its identity.
        """)
    }

    static var revokeStopsOne: String {
        String(localized: "This also stops the connection signed in from this agent installation:")
    }

    static var revokeStopsMany: String {
        String(localized: "This also stops the connections signed in from this agent installation:")
    }

    static var revokeOthers: String {
        String(localized: "Connections signed in from other installations are not affected.")
    }

    static var revokeIncomplete: String {
        String(localized: """
        This gateway cannot report every connection signed in from this agent. Update it before relying \
        on this confirmation.
        """)
    }

    static var revokeChanged: String {
        String(localized: "What this device can reach changed. Review it and confirm again.")
    }

    static func revokeStillTrusts(label: String, error: String) -> String {
        let format = String(localized: """
        The device was revoked, but this gateway still trusts its %1$@. %2$@
        """)
        return String(format: format, label, error)
    }

    static func stopTrusting(_ label: String) -> String {
        String(localized: "Also stop trusting the \(label) it signed in with")
    }

    static func stopTrustingHint(_ label: String) -> String {
        String(localized: """
        New devices that sign in with this \(label) will wait for your approval. Other devices that \
        joined with it stay paired.
        """)
    }

    static func managed(_ by: String) -> String {
        String(localized: "Managed by \(by) — change it there.")
    }

    static var managedDesktop: String {
        String(localized: "Managed by the Omnesis app on this Mac — change it there.")
    }

    static var signInPasskey: String {
        String(localized: "passkey")
    }

    static var signInApple: String {
        String(localized: "Apple Account")
    }

    static var signInGoogle: String {
        String(localized: "Google account")
    }

    static var pairBrowser: String {
        String(localized: "In the Omnesis browser extension, open Options and enter this gateway address and the pairing code:")
    }

    static var pairBrowserNote: String {
        String(localized: "The extension saves its own sign-in. To install it, open Sources and choose Add source.")
    }

    static var pairCollectorFresh: String {
        String(localized: "On a computer without Omnesis, this installs it and starts collecting there. Enter the code when it asks:")
    }

    static func pairCollectorFingerprint(_ flag: String) -> String {
        String(localized: """
        To check the gateway instead of trusting it on sight, add \(flag) with its certificate fingerprint. \
        The gateway printed the whole line when it was installed.
        """)
    }

    static var pairCollectorCli: String {
        String(localized: "On a computer that already has Omnesis, run this instead:")
    }

    static var pairPortal: String {
        String(localized: "Open the portal on the new device and paste the pairing code into its sign-in page:")
    }

    static var pairPortalNote: String {
        String(localized: "The browser then stays signed in.")
    }

    static var pairCli: String {
        String(localized: "On the new device, run:")
    }

    static var pairCliNoCli: String {
        String(localized: "No Omnesis command on that device? Use this one, and keep the token it returns:")
    }

    static var pairCertificateFix: String {
        String(localized: "Fix:")
    }

    static var pairCertificateLink: String {
        String(localized: "Set up a certificate the extension can use")
    }

    static var pairCertificateAside: String {
        String(localized: "The code above is still valid, for a browser that already trusts this certificate.")
    }
}
