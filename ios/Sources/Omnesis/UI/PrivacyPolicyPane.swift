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
        Form {
            Section { PageHeader(title: privacyPolicyDisplayName(model.name)) }
            if editing == .needsUpdate { PrivacyPolicyUpdateNote() }
            if let notice = model.notice {
                Section {
                    GatewaySettingsNote(
                        text: notice.text,
                        symbol: notice.failed ? "exclamationmark.triangle.fill" : "checkmark.circle.fill",
                        tint: notice.failed ? Theme.danger : Theme.success
                    )
                }
                .groupedRows()
            }
            if editing == .allowed, model.isDirty { draftNotice }
            if let loadError = model.loadError, model.document != nil {
                PrivacyRefreshFailureSection(error: loadError)
            }
            content
        }
        .groupedPage()
        .refreshable { await onRetry() }
    }

    private var draftNotice: some View {
        Section {
            Text(String(localized: "You have changes to this policy that are not saved.")).foregroundStyle(Theme.textPrimary)
            Button(String(localized: "Continue editing"), action: onContinueDraft)
        }
        .groupedRows()
    }

    @ViewBuilder
    private var content: some View {
        if let policy = model.document {
            Section {
                PrivacyPolicyText(text: PrivacyPolicyText.underTitle(policy.policy, title: privacyPolicyDisplayName(model.name)))
            } header: {
                if let version = policy.familyVersion {
                    Text(String(localized: "Version \(version)"))
                }
            }
            .groupedRows()
        } else if let loadError = model.loadError {
            GatewayErrorView(
                context: "load the privacy policy",
                error: loadError,
                onRetry: { Task { await onRetry() } }
            )
            .listRowBackground(Color.clear)
        } else {
            LoadingSkeleton(style: .detail, label: String(localized: "Loading policy…")).listRowBackground(Color.clear)
        }
    }
}

/// A policy's Markdown, on a row of its own.
@available(iOS 17.0, *)
struct PrivacyPolicyText: View {
    let text: String

    /// `text` without its first heading where that only repeats `title`, which the page already shows above it.
    static func underTitle(_ text: String, title: String) -> String {
        let body = text.drop(while: \.isWhitespace)
        let first = body.prefix { !$0.isNewline }
        guard first.hasPrefix("# ") else { return text }
        let heading = first.dropFirst(2).trimmingCharacters(in: .whitespaces)
        guard heading.caseInsensitiveCompare(title.trimmingCharacters(in: .whitespaces)) == .orderedSame else { return text }
        return String(body.dropFirst(first.count).drop(while: \.isWhitespace))
    }

    var body: some View {
        MarkdownView(text: text, fitsTables: true)
            .padding(.vertical, Theme.Spacing.xs)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Over a list or a text that is still the last one read: why it could not be read again.
@available(iOS 17.0, *)
struct PrivacyRefreshFailureSection: View {
    let error: Error

    var body: some View {
        Section {
            GatewaySettingsNote(
                text: String(localized: "Refresh failed: \(GatewayErrorView.classify(error).title)"),
                symbol: "exclamationmark.triangle.fill",
                tint: Theme.warning
            )
        }
        .groupedRows()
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
                GroupedChevron()
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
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
