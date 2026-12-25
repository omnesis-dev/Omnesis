// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the gateway checked about a confidential backend's enclave before sending it anything. Shows nothing until it
/// was read, and nothing for a gateway that keeps no proof to show.
@available(iOS 17.0, *)
struct EnclaveProofSection: View {
    let resource: GatewaySettingsResource<BackendAttestation>
    let verify: () -> Void
    @State private var evidenceOpen: Bool

    init(resource: GatewaySettingsResource<BackendAttestation>, evidenceOpen: Bool = false, verify: @escaping () -> Void = {}) {
        self.resource = resource
        self.verify = verify
        _evidenceOpen = State(initialValue: evidenceOpen)
    }

    var body: some View {
        if let value = resource.value {
            Section {
                proof(value)
            } footer: {
                Text(String(localized:
                    """
                    Requests to this backend are encrypted to an enclave the gateway verified first: its hardware \
                    attestation is checked and the code it runs is matched to a signed, public release. The provider \
                    cannot read prompts, documents, images or audio.
                    """))
            }
            .groupedRows()
        } else if let error = resource.loadError, !missing(error) {
            Section { problem(error) }.groupedRows()
        }
    }

    /// A gateway that keeps no proof to show.
    private func missing(_ error: Error) -> Bool {
        if case .notFound? = error as? GatewayClient.Error { true } else { false }
    }

    private func problem(_ error: Error) -> some View {
        GroupedOutcome(text: GatewayErrorView.classify(error).detail(for: "make that change"), failed: true)
    }

    @ViewBuilder
    private func proof(_ value: BackendAttestation) -> some View {
        let tint = value.state == "verified" ? Theme.success : value.state == "failed" ? Theme.danger : Theme.warning
        GroupedRow(
            title: title(value),
            caption: value.state == "verified" ? nil : value.error,
            symbol: value.state == "verified" ? "checkmark.shield.fill" : "exclamationmark.shield",
            titleColor: tint,
            symbolColor: tint
        )
        .hairlineFromEdge()
        GroupedDisclosure(title: String(localized: "Evidence and checks"), isExpanded: $evidenceOpen) { evidence(value) }
        GroupedActionRow(title: String(localized: "Verify again"), running: resource.busy != nil, action: verify)
            .joinedBelow(resource.failure != nil)
        if let failure = resource.failure { problem(failure).joinedAbove() }
        if value.state != "pending", let evidence = value.evidence {
            ShareLink(item: evidence) { Text(String(localized: "Share evidence")).foregroundStyle(Theme.accent) }
        }
    }

    /// Each check, and what it was made against.
    private func evidence(_ value: BackendAttestation) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            ForEach((value.steps ?? [:]).sorted { $0.key < $1.key }, id: \.key) { name, step in
                LeadingRow(symbolOnTop: true) {
                    Image(systemName: symbol(step)).foregroundStyle(step.status == "failed" ? Theme.danger : Theme.success)
                } content: {
                    Text([stepTitle(name), step.error].compactMap(\.self).joined(separator: " — ")).foregroundStyle(Theme.textPrimary)
                }
                .font(.footnote)
            }
            Spacer().frame(height: Theme.Spacing.xs)
            fact("Enclave", value.enclaveHost)
            fact("Code release", [value.configRepo, value.releaseTag].compactMap(\.self).joined(separator: " "))
            fact("Release digest", value.releaseDigest)
            fact("Measured code", value.enclaveFingerprint)
            fact("Verified", gatewayTime(value.verifiedAt))
            fact("Verifier", [value.verifier?.name, value.verifier?.version].compactMap(\.self).joined(separator: " "))
        }
        .hairlineFromEdge()
    }

    @ViewBuilder
    private func fact(_ name: LocalizedStringKey, _ value: String?) -> some View {
        if let value, !value.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.footnote).foregroundStyle(Theme.textSecondary)
                Text(value).font(.caption.monospaced()).foregroundStyle(Theme.textPrimary).textSelection(.enabled)
            }
        }
    }

    private func title(_ value: BackendAttestation) -> String {
        switch value.state {
        case "verified": String(localized: "Verified enclave")
        case "failed": String(localized: "Enclave not verified — nothing is sent")
        default: String(localized: "Enclave not verified yet")
        }
    }

    private func stepTitle(_ name: String) -> String {
        switch name {
        case "envelope": String(localized: "The attestation document answers this gateway's fresh challenge")
        case "provenance": String(localized: "Checked the release's signature and provenance")
        case "quote": String(localized: "Checked the hardware's attestation report")
        case "policy": String(localized: "The running code matches the release, and the enclave's keys are the attested ones")
        default: name
        }
    }

    private func symbol(_ step: BackendAttestation.Step) -> String {
        switch step.status {
        case "success": "checkmark"
        case "failed": "xmark"
        default: "circle.dotted"
        }
    }
}

extension BackendAttestation {
    /// The provider's own document, as text the owner can keep.
    var evidence: String? {
        guard let report else { return nil }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return (try? encoder.encode(report)).flatMap { String(data: $0, encoding: .utf8) }
    }
}
#endif
