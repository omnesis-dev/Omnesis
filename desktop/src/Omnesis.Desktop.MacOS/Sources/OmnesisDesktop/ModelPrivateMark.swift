// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// Marks a service that answers without being able to read what it receives.
struct DesktopPrivateMark: View {
    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "lock.shield.fill").font(.system(size: 11, weight: .semibold))
            Text("Private").font(DesktopDesignTokens.Typography.caption.weight(.medium)).lineLimit(1)
        }
        .foregroundStyle(DesktopTheme.Words.success)
        .padding(.horizontal, 6).padding(.vertical, 2)
        .background(DesktopTheme.success.opacity(0.12), in: Capsule())
        .fixedSize()
        .accessibilityElement(children: .combine)
    }
}

/// What the mark of a private service stands for.
struct DesktopPrivateExplanation: View {
    static let text =
        "What you send is encrypted for a protected machine that your library checks first, so the provider can’t read it."

    var body: some View {
        (Text("Private. ").font(DesktopDesignTokens.Typography.secondary.weight(.semibold)).foregroundStyle(DesktopTheme.success)
            + Text(Self.text).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary))
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("model-private-explanation")
    }
}
