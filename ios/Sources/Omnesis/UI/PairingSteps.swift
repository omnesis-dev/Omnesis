// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One thing to do with a pairing code on the device it is for.
struct PairingStep: Equatable, Hashable {
    let words: String
    /// Something to copy exactly: a command, or the address to open.
    let copy: String
    var note: String?
}

/// The flag that makes a command check it reached this gateway, where the gateway serves a certificate of its own;
/// empty elsewhere.
func pairingTrustFlag(_ pin: PairingCertificatePin?) -> String {
    pin.map { " --trust-fingerprint \($0.fingerprint)" } ?? ""
}

/// The request that redeems a code without the Omnesis command. Where the gateway serves a certificate of its own, curl
/// is held to its public key instead of an authority; without knowing that key there is no safe command, so nil.
func pairingCurlCommand(origin: String, body: String, pin: PairingCertificatePin?) -> String? {
    var trust = ""
    if let pin {
        guard let key = pin.publicKey else { return nil }
        trust = " --insecure --pinnedpubkey '\(key)'"
    }
    return """
    curl\(trust) -X POST \(origin)/devices/pair \\
      -H 'Content-Type: application/json' \\
      -d '\(body)'
    """
}

/// What the fingerprint in a command is for, or nil where the command carries none.
func pairingPinNote(_ pin: PairingCertificatePin?) -> String? {
    pin == nil ? nil : DeviceCareCopy.pairPin("`--trust-fingerprint`")
}

/// How a device that scans nothing redeems its code at `gatewayURL`.
func pairingSteps(kind: String, gatewayURL: String, pairingCode: String, pin: PairingCertificatePin? = nil) -> [PairingStep] {
    var url = gatewayURL
    while url.hasSuffix("/") {
        url.removeLast()
    }
    switch kind {
    case "collector":
        return [
            .init(
                words: DeviceCareCopy.pairCollectorFresh,
                copy: "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url \(url)"
                    + pairingTrustFlag(pin)
            ),
            .init(
                words: DeviceCareCopy.pairCollectorCli,
                copy: "omnesis pair \(pairingCode) --gateway-url \(url) --save ~/.config/omnesis/collector-token"
                    + pairingTrustFlag(pin),
                note: pairingPinNote(pin)
            ),
        ]
    case "portal":
        return [.init(words: DeviceCareCopy.pairPortal, copy: "\(url)/portal/", note: DeviceCareCopy.pairPortalNote)]
    case "browser":
        return [.init(words: DeviceCareCopy.pairBrowser, copy: url, note: DeviceCareCopy.pairBrowserNote)]
    default:
        let curl = pairingCurlCommand(origin: url, body: #"{"pairingCode":"\#(pairingCode)"}"#, pin: pin)
        return [
            .init(
                words: DeviceCareCopy.pairCli,
                copy: "omnesis pair \(pairingCode) --gateway-url \(url)" + pairingTrustFlag(pin),
                note: pairingPinNote(pin)
            ),
        ] + (curl.map { [.init(words: DeviceCareCopy.pairCliNoCli, copy: $0)] } ?? [])
    }
}

/// How long a pairing code still works, in minutes and seconds.
func pairingTimeLeft(until expiresAt: Int64, nowMillis: Int64) -> String? {
    let seconds = (expiresAt - nowMillis) / 1000
    guard seconds > 0 else { return nil }
    return "\(seconds / 60):" + String(format: "%02d", seconds % 60)
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// What to do on the other device: a sentence, what it needs copied, and what happens next.
@available(iOS 17.0, *)
struct PairingStepGroup<Copies: View>: View {
    let words: String
    var note: String?
    @ViewBuilder let copies: () -> Copies

    var body: some View {
        Section {
            Text(withCode(words))
                .foregroundStyle(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            copies()
        } footer: {
            if let note { Text(withCode(note)) }
        }
        .groupedRows()
    }
}

@available(iOS 17.0, *)
struct PairingStepsView: View {
    let pending: PendingPairing
    let kind: String
    let gatewayURL: String
    var pin: PairingCertificatePin?

    var body: some View {
        if kind == "browser", let verdict = pending.browserCertificate {
            BrowserCertificateNotice(verdict: verdict)
        }
        ForEach(pairingSteps(kind: kind, gatewayURL: gatewayURL, pairingCode: pending.pairingCode, pin: pin), id: \.self) { step in
            PairingStepGroup(words: step.words, note: step.note) { AgentCopyBox(value: step.copy) }
        }
        .accessibilityIdentifier("pair.steps")
    }
}

/// Said above the steps: the extension can neither pin a certificate nor click
/// through a warning, so one the browser refuses means it can never connect.
@available(iOS 17.0, *)
private struct BrowserCertificateNotice: View {
    let verdict: BrowserCertificateVerdict

    private var blocked: Bool {
        verdict.status == "untrusted"
    }

    var body: some View {
        if verdict.title != nil || verdict.message != nil {
            Section {
                VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                    if let title = verdict.title {
                        Text(title).font(.body.weight(.medium)).foregroundStyle(blocked ? Theme.danger : Theme.textPrimary)
                    }
                    if let message = verdict.message { Text(withCode(message)) }
                    if let remedy = verdict.remedy { Text(withCode("\(DeviceCareCopy.pairCertificateFix) \(remedy)")) }
                }
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                if let docs = verdict.docsUrl.flatMap(URL.init(string:)) {
                    Link(DeviceCareCopy.pairCertificateLink, destination: docs)
                }
            } footer: {
                if blocked { Text(DeviceCareCopy.pairCertificateAside) }
            }
            .groupedRows()
        }
    }
}
#endif
