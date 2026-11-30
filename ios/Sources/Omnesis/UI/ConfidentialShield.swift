// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The mark beside a provider or model name served by confidential
/// inference. A green shield sized by the surrounding font; tapping it
/// explains the mark in a small bubble (iOS has no hover), and VoiceOver
/// reads the same sentence. The tap is the shield's own: it never reaches a
/// row or card button the shield sits inside.
struct ConfidentialShield: View {
    static let explanation = "Confidential inference: requests are encrypted to a hardware enclave that the gateway "
        + "verifies before sending anything, so the provider can't read your data."

    @State private var showsExplanation = false

    var body: some View {
        Image(systemName: "checkmark.shield.fill")
            .imageScale(.small)
            .foregroundStyle(Theme.success)
            .contentShape(Rectangle())
            .highPriorityGesture(TapGesture().onEnded { showsExplanation = true })
            .popover(isPresented: $showsExplanation, arrowEdge: .top) {
                ConfidentialShieldExplanation()
                    .presentationCompactAdaptation(.popover)
            }
            .accessibilityElement()
            .accessibilityLabel(Self.explanation)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { showsExplanation = true }
    }
}

/// The bubble's content: the shield and the explanation sentence.
struct ConfidentialShieldExplanation: View {
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.sm) {
            Image(systemName: "checkmark.shield.fill")
                .foregroundStyle(Theme.success)
            Text(ConfidentialShield.explanation)
                .foregroundStyle(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.footnote)
        .padding(Theme.Spacing.md)
        .frame(width: 280, alignment: .leading)
    }
}

extension View {
    /// When `isConfidential`, follows this label with a `ConfidentialShield`
    /// aligned on the text baseline. Both take the surrounding font, so a font
    /// applied outside (a fixed one, or `scaledFont`) sizes the name and the
    /// mark together and the mark scales with the name it qualifies.
    func confidentialShield(_ isConfidential: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            self
            if isConfidential {
                ConfidentialShield()
                    .layoutPriority(1)
            }
        }
    }
}

#if DEBUG
#Preview("ConfidentialShield — beside names") {
    VStack(alignment: .leading, spacing: Theme.Spacing.md) {
        Text("Tinfoil")
            .foregroundStyle(Theme.textPrimary)
            .confidentialShield(true)
            .font(.system(size: 15, weight: .semibold))
        Text("Tinfoil · deepseek-v4-1-flash")
            .foregroundStyle(Theme.textSecondary)
            .confidentialShield(true)
            .font(.system(size: 13))
        Text("A very long confidential model name that must truncate before the shield")
            .foregroundStyle(Theme.textSecondary)
            .lineLimit(1)
            .truncationMode(.middle)
            .confidentialShield(true)
            .font(.system(size: 13))
        Text("OpenAI")
            .foregroundStyle(Theme.textPrimary)
            .confidentialShield(false)
            .font(.system(size: 15, weight: .semibold))
        Text("Dynamic Type")
            .foregroundStyle(Theme.textPrimary)
            .confidentialShield(true)
            .font(.title)
    }
    .padding()
    .background(Theme.bgPrimary)
}

#Preview("ConfidentialShield — explanation") {
    ConfidentialShieldExplanation()
        .background(Theme.bgSecondary)
}
#endif
#endif
