// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// The credential rows of a device's page (`DevicePage.swift`): one
// token per row with its scopes, and the wrapped scope-chip strip they share.

// MARK: - One token row

@available(iOS 17.0, *)
struct TokenRow: View {
    let token: TokenRecord
    /// Revoke this token. `nil` hides the affordance (read-only / busy).
    var onRevoke: (() -> Void)?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.md) {
            VStack(alignment: .leading, spacing: 5) {
                Text(token.name.flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "Unnamed token"))
                if !token.scopes.isEmpty { ScopeChipRow(scopes: token.scopes) }
                Text(times).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let onRevoke {
                Button("Revoke", role: .destructive, action: onRevoke)
                    .buttonStyle(.borderless)
                    .frame(minWidth: Theme.tapTarget, minHeight: Theme.tapTarget)
            }
        }
    }

    private var times: String {
        let created = String(localized: "Created \(formatUnixMillisAgo(token.createdAt))")
        let used = token.lastUsedAt.map { String(localized: "used \(formatUnixMillisAgo($0))") } ?? String(localized: "never used")
        return "\(created), \(used)"
    }
}

/// Wrapped row of scope chips. Scope strings are the gateway's canonical
/// vocabulary (`read`, `admin`, `write:*`, `write:<type>`, …) — rendered
/// verbatim so the labels match the portal's `ScopeChip`.
@available(iOS 17.0, *)
struct ScopeChipRow: View {
    let scopes: [String]

    var body: some View {
        FlowLayout(spacing: 5) {
            ForEach(scopes, id: \.self) { scope in
                Text(scope)
                    .scaledFont(size: 10, weight: .medium, design: .monospaced)
                    .foregroundStyle(ScopeChipRow.isAdmin(scope) ? Theme.accentHover : Theme.textSecondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(ScopeChipRow.isAdmin(scope) ? Theme.accent.opacity(0.15) : Theme.bgSecondary)
                    .overlay(
                        RoundedRectangle(cornerRadius: Theme.Radius.small)
                            .stroke(Theme.border, lineWidth: 1)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.small))
            }
        }
    }

    /// `admin` gets the accent tint — it's the
    /// elevated scopes, matching the portal's emphasis.
    private static func isAdmin(_ scope: String) -> Bool {
        scope == "admin" || scope.hasPrefix("admin:")
    }
}
#endif
