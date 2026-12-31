// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

struct DesktopUpdateNotice: View {
    let version: String
    let respond: (Bool) -> Void

    var body: some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            Image(systemName: "arrow.down.circle")
                .font(.title2).foregroundStyle(DesktopTheme.accent).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text("Update available").font(DesktopDesignTokens.Typography.body.weight(.semibold))
                Text("Omnesis \(version)").font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
            Button("Review Update") { respond(true) }
                .buttonStyle(DesktopButtonStyle(primary: true))
                .accessibilityIdentifier("available-update-action")
            Button { respond(false) } label: { Image(systemName: "xmark") }
                .buttonStyle(DesktopButtonStyle(iconOnly: true))
                .accessibilityLabel("Dismiss this version")
                .accessibilityIdentifier("available-update-dismiss")
                .help("Dismiss this version")
        }
        .fixedSize()
        .padding(DesktopDesignTokens.Space.regular)
        .foregroundStyle(DesktopTheme.ink)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        .shadow(color: .black.opacity(0.16), radius: 10, y: 3)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("available-update")
    }
}
