// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// One policy family's current text — the document a grant, a review or the Settings list points at —
/// with what the owner has written over it and not saved.
@available(iOS 17.0, *)
struct PrivacyPolicyPane: View {
    let model: PrivacyPolicyModel
    let editing: PrivacyPolicyEditability
    let onContinueDraft: () -> Void
    let onRetry: () async -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                if editing == .needsUpdate { PrivacyPolicyUpdateNote() }
                if let notice = model.notice {
                    PrivacyBanner(text: notice.text, tone: notice.failed ? .error : .ok)
                }
                if editing == .allowed, model.isDirty { draftNotice }
                if let loadError = model.loadError, model.document != nil {
                    PrivacyRefreshFailureBanner(error: loadError)
                }
                content
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.bottom, Theme.Spacing.xl)
        }
        .refreshable { await onRetry() }
    }

    private var draftNotice: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(String(localized: "You have changes to this policy that are not saved."))
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Button(String(localized: "Continue editing"), action: onContinueDraft)
                .scaledFont(size: 14, weight: .semibold)
                .foregroundStyle(Theme.accent)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Theme.Spacing.md)
        .background(Theme.bgSecondary)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    @ViewBuilder
    private var content: some View {
        if let policy = model.document {
            FlatSection(
                String(localized: "Privacy policy"),
                trailing: policy.familyVersion.map { String(localized: "Version \($0)") }
            ) {
                PrivacyPolicyText(text: policy.policy)
            }
        } else if let loadError = model.loadError {
            GatewayErrorView(
                context: "load the privacy policy",
                error: loadError,
                onRetry: { Task { await onRetry() } }
            )
            .frame(minHeight: GatewayErrorView.minScrollHeight)
        } else {
            LoadingSkeleton(style: .detail, label: String(localized: "Loading policy…"))
        }
    }
}

/// A policy's Markdown, set on its own surface.
@available(iOS 17.0, *)
struct PrivacyPolicyText: View {
    let text: String

    var body: some View {
        MarkdownView(text: text)
            .padding(Theme.Spacing.md)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .background(Theme.bgSecondary)
            .overlay {
                RoundedRectangle(cornerRadius: Theme.Radius.medium)
                    .stroke(Theme.borderLight, lineWidth: 1)
            }
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }
}

/// The row an exchange or an approval shows for the policy its review was
/// judged against. Pushes that family's text; a record that kept the family's
/// name puts it in the row, so two grants judged under different policies
/// read differently at a glance.
@available(iOS 17.0, *)
struct PrivacyReviewedUnderRow: View {
    let policy: PrivacyReviewedPolicy

    var body: some View {
        NavigationLink(value: PrivacyRoute.policy(familyId: policy.familyId, name: policy.name)) {
            HStack(spacing: Theme.Spacing.sm) {
                Label(privacyReviewedUnderLabel(policy), systemImage: "doc.text")
                    .scaledFont(size: 13, weight: .semibold)
                    .foregroundStyle(Theme.accent)
                Spacer(minLength: Theme.Spacing.sm)
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Theme.textMuted)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// The one-line banner a screen that still shows its last good data puts
/// above that data when a refresh fails: the failure is stated, the data is
/// not replaced by it.
@available(iOS 17.0, *)
struct PrivacyRefreshFailureBanner: View {
    let error: Error

    var body: some View {
        PrivacyBanner(text: "Refresh failed: \(GatewayErrorView.classify(error).title)")
    }
}

#if DEBUG
#Preview("Reviewed-under rows") {
    NavigationStack {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            PrivacyReviewedUnderRow(
                policy: PrivacyReviewedPolicy(familyId: "policy-work-safe", name: "Work safe")
            )
            PrivacyReviewedUnderRow(
                policy: PrivacyReviewedPolicy(familyId: "policy-work-safe", name: nil)
            )
        }
        .padding(Theme.Spacing.lg)
        .background(Theme.bgPrimary)
        .navigationDestination(for: PrivacyRoute.self) { route in
            PrivacyRouteDestination(route: route, onChanged: {})
        }
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}
#endif

#endif
