// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Shown in place of a conversation the library no longer has.
struct ConversationGoneView: View {
    let onNewConversation: () -> Void

    var body: some View {
        VStack(spacing: Theme.Spacing.md) {
            Image(systemName: "bubble.left.and.exclamationmark.bubble.right")
                .font(.system(size: 42, weight: .regular))
                .foregroundStyle(Theme.textMuted)
                .accessibilityHidden(true)
            Text(String(localized: "This conversation is gone"))
                .scaledFont(size: 17, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .accessibilityAddTraits(.isHeader)
            Text(String(localized: "It is no longer in your library. Start a new conversation to keep asking."))
                .scaledFont(size: 13)
                .foregroundStyle(Theme.textSecondary)
                .padding(.horizontal, Theme.Spacing.lg)
            Button(String(localized: "New conversation"), action: onNewConversation)
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
                .padding(.top, Theme.Spacing.sm)
                .accessibilityIdentifier("agent-gone-new-conversation")
        }
        .multilineTextAlignment(.center)
        .padding(Theme.Spacing.lg)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary)
    }
}

#if DEBUG
#Preview("Conversation gone") { ConversationGoneView {}.omnesisColorScheme() }
#endif
#endif
