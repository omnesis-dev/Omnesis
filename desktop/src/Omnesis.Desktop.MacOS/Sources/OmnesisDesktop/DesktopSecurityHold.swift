// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// Shown on pages that connect devices while the library holds every new device for the owner's
/// approval after a security incident (`incidentHold` on the account status).
struct DesktopSecurityHoldBanner: View {
    let hold: DesktopSecurityHold
    let review: () -> Void

    var body: some View {
        DesktopStatusCard(kind: .attention, title: hold.title, message: "A new device joins once you approve it on this Mac.") {
            Button("Review", action: review).buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier("security-hold-review")
        }
        .accessibilityIdentifier("security-hold-banner")
    }
}

/// What happened, what it means for the person's devices, and the one way back to automatic
/// approval. Lifting the hold works only from this Mac: the gateway refuses it through the relay.
struct DesktopSecurityHoldPage: View {
    @Environment(\.dismiss) private var dismiss
    let hold: DesktopSecurityHold
    /// The certificates (or record) the gateway names as the reason, for "Copy details".
    let evidence: [String]
    let context: DesktopAPIContext?
    var resumed: () async -> Void = {}
    @State private var confirming = false
    @State private var working = false
    @State private var failure: String?

    private var details: String {
        (["Omnesis security hold: \(hold == .foreignCertificate ? "certificate not created by this Mac" : "certificate issuer record changed")"]
            + evidence.map { "Evidence: \($0)" }).joined(separator: "\n")
    }

    var body: some View {
        DesktopPage(title: hold.title, width: DesktopDesignTokens.Layout.formWidth) {
            Text(hold.summary).font(DesktopDesignTokens.Typography.body).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("security-hold-summary")
            DesktopRowGroup {
                ForEach(Array(hold.steps.enumerated()), id: \.offset) { index, step in
                    if index > 0 { DesktopRowSeparator() }
                    HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
                        Text("\(index + 1)").font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
                            .frame(width: 22, height: 22).background(DesktopTheme.accent.opacity(0.14), in: Circle())
                            .foregroundStyle(DesktopTheme.accent)
                        Text(step).font(DesktopDesignTokens.Typography.body).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }.padding(DesktopDesignTokens.Space.medium)
                }
            }
            if let failure {
                DesktopStatusCard(kind: .failed, title: failure).accessibilityIdentifier("security-hold-failure")
            }
            HStack(spacing: DesktopDesignTokens.Space.small) {
                DesktopCopyButton(title: "Copy details", value: details)
                Spacer()
                Button {
                    confirming = true
                } label: {
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        if working { DesktopActivityIndicator().controlSize(.small) }
                        Text("Go back to automatic approval")
                    }
                }
                .buttonStyle(DesktopButtonStyle(primary: true)).disabled(working || context == nil)
                .accessibilityIdentifier("security-hold-resume")
            }
        }
        .confirmationDialog("Go back to automatic approval?", isPresented: $confirming) {
            Button("Go Back to Automatic Approval") { resume() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("New devices that sign in with your Omnesis account will join without asking you again. Do this only if you’re sure nothing is wrong.")
        }
    }

    private func resume() {
        guard let context, !working else { return }
        working = true
        failure = nil
        context.run { scope in
            defer { working = false }
            do {
                try await scope.mutate("POST", "admin/cloud-relay/incidents/ack")
                await resumed()
                dismiss()
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { return }
                failure = DesktopPlainFailure.message(error, fallback: "Automatic approval could not be turned back on. Try again.")
            }
        }
    }
}
