// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Whether the owner chooses the address a code is redeemed at. An integration
/// is set up by whoever wrote it, so its code comes without one.
func pairingChoosesAddress(_ kind: String) -> Bool {
    kind != "integration"
}

/// One thing to do with a pairing code on the device it is for.
struct PairingStep: Equatable, Hashable {
    let words: String
    /// Something to copy exactly: a command, or the address to open.
    let copy: String
    var note: String?
}

/// How a device that scans nothing redeems its code at `gatewayURL`.
func pairingSteps(kind: String, gatewayURL: String, pairingCode: String) -> [PairingStep] {
    var url = gatewayURL
    while url.hasSuffix("/") {
        url.removeLast()
    }
    switch kind {
    case "collector":
        return [
            .init(
                words: DeviceCareCopy.pairCollectorFresh,
                copy: "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url \(url)",
                note: DeviceCareCopy.pairCollectorFingerprint("`--trust-fingerprint`")
            ),
            .init(
                words: DeviceCareCopy.pairCollectorCli,
                copy: "omnesis pair \(pairingCode) --gateway-url \(url) --save ~/.config/omnesis/collector-token"
            ),
        ]
    case "portal":
        return [.init(words: DeviceCareCopy.pairPortal, copy: "\(url)/portal/", note: DeviceCareCopy.pairPortalNote)]
    case "browser":
        return [.init(words: DeviceCareCopy.pairBrowser, copy: url, note: DeviceCareCopy.pairBrowserNote)]
    default:
        return [
            .init(words: DeviceCareCopy.pairCli, copy: "omnesis pair \(pairingCode) --gateway-url \(url)"),
            .init(
                words: DeviceCareCopy.pairCliNoCli,
                copy: """
                curl -X POST \(url)/devices/pair \\
                  -H 'Content-Type: application/json' \\
                  -d '{"pairingCode":"\(pairingCode)"}'
                """
            ),
        ]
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

    var body: some View {
        if kind == "browser", let verdict = pending.browserCertificate {
            BrowserCertificateNotice(verdict: verdict)
        }
        ForEach(pairingSteps(kind: kind, gatewayURL: gatewayURL, pairingCode: pending.pairingCode), id: \.self) { step in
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
