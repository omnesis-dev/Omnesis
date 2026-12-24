// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Invented devices in the states that need looking after.
enum DeviceCarePreviewData {
    private static let hour: Int64 = 3_600_000

    static func device(_ id: String, name: String, kind: String = "collector", online: Bool = true) -> DeviceRecord {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        var device = DeviceRecord(
            id: id,
            name: name,
            kind: kind,
            pairedAt: now - 72 * hour,
            lastSeenAt: now - 2 * hour,
            capabilities: nil,
            online: online
        )
        device.version = "0.9.2"
        return device
    }

    /// A browser's code on a gateway whose certificate the extension refuses.
    static var browserPairing: PendingPairing {
        PendingPairing(
            pairingCode: "FICTION-2486",
            expiresAt: Int64(Date().timeIntervalSince1970 * 1000) + 540_000,
            browserCertificate: BrowserCertificateVerdict(
                status: "untrusted",
                title: "The Chrome extension cannot connect to this gateway",
                message: "The gateway serves a self-signed certificate, and the extension cannot click through "
                    + "a certificate warning the way a browser tab can.",
                remedy: "Run `omnesis tls provision` on the gateway host, then pair again.",
                docsUrl: "https://omnesis.dev/docs/setup#browser-extension"
            )
        )
    }

    static var behind: DeviceRecord {
        var device = device("dev-studio", name: "studio-mac")
        device.versionState = "behind"
        device.updateDisposition = DeviceUpdateDisposition(kind: "update")
        return device
    }

    static var updating: DeviceRecord {
        var device = device("dev-loft", name: "loft-nuc")
        device.updateState = "dispatched"
        device.desiredVersion = "0.10.0"
        return device
    }

    static var tooOld: DeviceRecord {
        var device = device("dev-old", name: "old-laptop")
        device.version = "0.5.0"
        device.versionState = "unsupported"
        return device
    }

    static var failed: DeviceRecord {
        var device = device("dev-studio", name: "studio-mac", online: false)
        device.updateState = "failed"
        device.updateDetail = "No space left on the disk."
        device.desiredVersion = "0.10.0"
        return device
    }

    static var phone: DeviceRecord {
        var device = device("dev-phone", name: "Maya's Phone", kind: "ios", online: false)
        device.pushTransport = "relay"
        device.relayConsent = DeviceRelayConsent(appId: "org.example.app", grantedAt: Double(device.pairedAt))
        device.tlsTrust = DeviceTlsTrust(
            status: "pinned-renews", renewsAt: "2026-06-11T00:00:00Z", remedy: "Repair it with `omnesis devices repair`."
        )
        return device
    }

    static var agent: DeviceRecord {
        var device = device("dev-agent", name: "northstar", kind: "agent")
        device.revocationImpact = DeviceRevocationImpact(
            fingerprint: String(repeating: "a", count: 64),
            corpusCredentials: [.init(principalName: "Northstar Agent", credentialLabel: "Laptop")]
        )
        return device
    }

    static var signIn: TrustedSignIn? {
        var enrollment = DeviceEnrollmentInfo(method: "automatic", signIn: "passkey")
        enrollment.signInId = "s1"
        return TrustedSignIn(enrollment)
    }

    static let report = DoctorReport(ok: false, summary: .init(errors: 1, warnings: 1), checks: [
        DoctorCheck(id: "node", section: "Runtime", status: .pass, message: "Node 24.22.1"),
        DoctorCheck(
            id: "disk",
            section: "Runtime",
            status: .warn,
            message: "4 GB free on the data disk",
            hint: "Free some space before the next sync."
        ),
        DoctorCheck(
            id: "access",
            section: "Permissions",
            status: .fail,
            message: "Full Disk Access is off",
            hint: "Turn it on, then run `omnesis doctor`."
        ),
        DoctorCheck(id: "keyring", section: "Permissions", status: .notApplicable, message: "No keyring on this device"),
    ])
}

@available(iOS 17.0, *)
#Preview("Device card — health report") {
    ScrollView {
        DeviceCard(
            device: DeviceCarePreviewData.behind,
            tokens: [],
            care: DeviceCardCare(
                health: DeviceDoctorEntry(deviceId: "dev-studio", state: .complete, report: DeviceCarePreviewData.report),
                canUpdate: true
            ),
            startExpanded: true
        )
        .padding(Theme.Spacing.lg)
    }
    .background(Theme.bgPrimary.ignoresSafeArea())
}

@available(iOS 17.0, *)
#Preview("Revoke an agent that signed in") {
    RevokeDeviceSheet(device: DeviceCarePreviewData.agent, signIn: DeviceCarePreviewData.signIn, onRevoke: { _ in })
}
#endif
