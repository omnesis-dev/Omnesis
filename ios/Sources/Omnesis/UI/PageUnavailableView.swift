// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Why a page has nothing to show, where asking the gateway again would not change it.
enum PageUnavailable: Equatable, CaseIterable {
    case personGone, documentGone, ownerOnly

    /// Nil when reading the person failed for a reason that another try may get past.
    init?(readingPerson error: Error) {
        guard case .notFound? = error as? GatewayClient.Error else { return nil }
        self = .personGone
    }

    /// Nil when reading who can read a document failed for a reason that another try may get past.
    init?(readingDocumentAccess error: Error) {
        switch error as? GatewayClient.Error {
        case .notFound?: self = .documentGone
        case .forbidden?: self = .ownerOnly
        default: return nil
        }
    }

    var symbol: String {
        switch self {
        case .personGone: "person.crop.circle.badge.questionmark"
        case .documentGone: "doc.questionmark"
        case .ownerOnly: "lock.shield"
        }
    }

    var title: String {
        switch self {
        case .personGone: String(localized: "This person is no longer in your library")
        case .documentGone: String(localized: "This document is no longer in your library")
        case .ownerOnly: String(localized: "Only the library owner can check this")
        }
    }

    var detail: String {
        switch self {
        case .personGone: String(localized: "They may have been removed or merged. Look for them again in People.")
        case .documentGone: String(localized: "It may have been deleted, or its source removed.")
        case .ownerOnly: String(localized: "Open this document on the computer that keeps your library to see who can read it.")
        }
    }
}

/// Shown in place of a page that has nothing to show, with the way back.
@available(iOS 17.0, *)
struct PageUnavailableView: View {
    let reason: PageUnavailable
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: Theme.Spacing.md) {
            Image(systemName: reason.symbol)
                .font(.system(size: 42, weight: .regular))
                .foregroundStyle(Theme.textMuted)
                .accessibilityHidden(true)
            Text(reason.title)
                .scaledFont(size: 17, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .accessibilityAddTraits(.isHeader)
            Text(reason.detail)
                .scaledFont(size: 13)
                .foregroundStyle(Theme.textSecondary)
                .padding(.horizontal, Theme.Spacing.lg)
            Button(String(localized: "Back")) { dismiss() }
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
                .padding(.top, Theme.Spacing.sm)
                .accessibilityIdentifier("page-unavailable-back")
        }
        .multilineTextAlignment(.center)
        .padding(Theme.Spacing.lg)
        .frame(maxWidth: .infinity, minHeight: GatewayErrorView.minScrollHeight)
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Person gone") { PageUnavailableView(reason: .personGone).omnesisColorScheme() }
#endif
#endif
