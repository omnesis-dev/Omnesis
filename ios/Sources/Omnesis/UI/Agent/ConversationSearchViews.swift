// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

@available(iOS 17.0, *)
struct ConversationSearchField: View {
    @Binding var text: String

    var body: some View {
        HStack(spacing: Theme.Spacing.sm) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 13))
                .foregroundStyle(Theme.textMuted)
                .accessibilityHidden(true)
            TextField(String(localized: "Search conversations"), text: $text)
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
                .textFieldStyle(.plain)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .accessibilityIdentifier("conversations.search")
            if !text.isEmpty {
                Button { text = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(Theme.textMuted)
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Clear search"))
            }
        }
        .padding(.leading, 10)
        .padding(.trailing, Theme.Spacing.xs)
        .frame(minHeight: 40)
        .background(Theme.bgTertiary)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1))
        .padding(.horizontal, Theme.Spacing.md)
        .padding(.bottom, Theme.Spacing.sm)
    }
}

/// What stands in for the results while there are none.
@available(iOS 17.0, *)
struct ConversationSearchStatus: View {
    let model: ConversationSearchModel

    private var text: String {
        if let error = model.error { return GatewayErrorView.classify(error).title }
        return model.searching ? String(localized: "Searching…") : String(localized: "No conversations match.")
    }

    var body: some View {
        Text(text)
            .scaledFont(size: 13)
            .foregroundStyle(model.error == nil ? Theme.textSecondary : Theme.warning)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.Spacing.md)
            .padding(.vertical, Theme.Spacing.sm)
    }
}
#endif
