// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Whether the owner chooses the address a code is redeemed at. An integration
/// is set up by whoever wrote it, so its code comes without one.
func pairingChoosesAddress(_ kind: String) -> Bool {
    kind != "integration"
}

/// One line of what to do with a pairing code on the device it is for.
enum PairingStep: Equatable, Hashable {
    case say(String)
    /// Something to copy exactly: a command, or the address to open.
    case copy(String)
    case note(String)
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
            .say(DeviceCareCopy.pairCollectorFresh),
            .copy("curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url \(url)"),
            .note(DeviceCareCopy.pairCollectorFingerprint("`--trust-fingerprint`")),
            .say(DeviceCareCopy.pairCollectorCli),
            .copy("omnesis pair \(pairingCode) --gateway-url \(url) --save ~/.config/omnesis/collector-token"),
        ]
    case "portal":
        return [.say(DeviceCareCopy.pairPortal), .copy("\(url)/portal/"), .note(DeviceCareCopy.pairPortalNote)]
    case "browser":
        return [.say(DeviceCareCopy.pairBrowser), .copy(url), .note(DeviceCareCopy.pairBrowserNote)]
    default:
        return [
            .say(DeviceCareCopy.pairCli),
            .copy("omnesis pair \(pairingCode) --gateway-url \(url)"),
            .say(DeviceCareCopy.pairCliNoCli),
            .copy(
                """
                curl -X POST \(url)/devices/pair \\
                  -H 'Content-Type: application/json' \\
                  -d '{"pairingCode":"\(pairingCode)"}'
                """
            ),
        ]
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

@available(iOS 17.0, *)
struct PairingStepsView: View {
    let pending: PendingPairing
    let kind: String
    let gatewayURL: String

    @State private var copied: PairingStep?

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if kind == "browser", let verdict = pending.browserCertificate {
                BrowserCertificateNotice(verdict: verdict)
            }
            ForEach(pairingSteps(kind: kind, gatewayURL: gatewayURL, pairingCode: pending.pairingCode), id: \.self) { step in
                switch step {
                case .say(let text): words(text, Theme.textPrimary)
                case .note(let text): words(text, Theme.textSecondary)
                case .copy(let text): copyable(text, step)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("pair.steps")
    }

    private func words(_ text: String, _ color: Color) -> some View {
        Text(withCode(text))
            .font(.footnote)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func copyable(_ text: String, _ step: PairingStep) -> some View {
        HStack(alignment: .top, spacing: Theme.Spacing.sm) {
            Text(verbatim: text)
                .scaledFont(size: 12, design: .monospaced)
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                UIPasteboard.general.string = text
                copied = step
            } label: {
                Image(systemName: copied == step ? "checkmark" : "doc.on.doc")
                    .scaledFont(size: 12, weight: .medium)
                    .foregroundStyle(Theme.accent)
                    .padding(Theme.Spacing.xs)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(DeviceCareCopy.pairCopyCommand)
        }
        .padding(Theme.Spacing.sm)
        .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.small))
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
            VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                if let title = verdict.title {
                    Text(title).font(.footnote.weight(.semibold)).foregroundStyle(blocked ? Theme.danger : Theme.textPrimary)
                }
                if let message = verdict.message { Text(withCode(message)) }
                if let remedy = verdict.remedy { Text(withCode("\(DeviceCareCopy.pairCertificateFix) \(remedy)")) }
                if let docs = verdict.docsUrl.flatMap(URL.init(string:)) {
                    Link(DeviceCareCopy.pairCertificateLink, destination: docs).foregroundStyle(Theme.accent)
                }
                if blocked { Text(DeviceCareCopy.pairCertificateAside) }
            }
            .font(.footnote)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .padding(Theme.Spacing.md)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.large, style: .continuous))
        }
    }
}
#endif
