// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What a failed action on the people graph says: the gateway's own reason first.
@available(iOS 17.0, *)
@MainActor
func peopleActionError(_ error: Error) -> String {
    let gatewayError = error as? GatewayClient.Error
    if case .notFound = gatewayError {
        return String(localized: "This gateway can’t do this yet. Update Omnesis on your gateway and try again.")
    }
    return gatewayError?.gatewaySentence ?? gatewayError?.gatewayMessage ?? GatewayErrorView.classify(error).title
}

/// "Is this you?" above the People list, for an address from an account the
/// owner connected, while no person is marked as them.
@available(iOS 17.0, *)
struct SelfCandidateBanner: View {
    let model: SelfCandidateModel
    var onAccept: () -> Void = {}

    private var tint: Color {
        model.savedEmail == nil ? Theme.accent : Theme.success
    }

    var body: some View {
        if let email = model.savedEmail ?? model.candidate?.email {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                Text(message(email))
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                if let error = model.error {
                    Text(peopleActionError(error))
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.danger)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: Theme.Spacing.md) {
                    Spacer(minLength: 0)
                    Button(model.savedEmail == nil ? String(localized: "Not me") : String(localized: "Dismiss"), action: model.dismiss)
                        .foregroundStyle(Theme.textSecondary)
                        .frame(minHeight: Theme.tapTarget)
                        .accessibilityIdentifier("people.self.dismiss")
                    if model.savedEmail == nil {
                        Button(model.saving ? String(localized: "Saving…") : String(localized: "Yes, that’s me"), action: onAccept)
                            .buttonStyle(.borderedProminent)
                            .tint(Theme.accent)
                            .frame(minHeight: Theme.tapTarget)
                            .accessibilityIdentifier("people.self.accept")
                    }
                }
                .scaledFont(size: 13, weight: .semibold)
                .disabled(model.saving)
            }
            .padding([.horizontal, .top], Theme.Spacing.md)
            .padding(.bottom, Theme.Spacing.xs)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tint.opacity(0.10))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.large).stroke(tint.opacity(0.35), lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
        }
    }

    private func message(_ email: String) -> String {
        model.savedEmail == nil
            ? String(localized: "Is \(email) you? Then Omnesis can tell which messages are yours, and searching for from:me finds them.")
            : String(localized: "Saved. \(email) is you.")
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Self candidate") {
    SelfCandidateBanner(model: SelfCandidateModel(candidate: SelfCandidate(email: "maya.reeves@example.com")))
        .padding()
        .background(Theme.bgPrimary)
}
#endif
#endif
