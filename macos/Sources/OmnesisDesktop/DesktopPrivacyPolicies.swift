// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

@MainActor @Observable
final class DesktopPrivacyPoliciesModel {
    var policies: [PrivacyPolicyFamilySummary] = []
    var loaded = false
    var failure: String?

    init(policies: [PrivacyPolicyFamilySummary] = [], loaded: Bool = false) {
        self.policies = policies
        self.loaded = loaded
    }

    var current: [PrivacyPolicyFamilySummary] {
        policies.filter { $0.archivedAt == nil }.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    func load(context: DesktopAPIContext) async {
        do {
            policies = try await context.perform { try await DesktopApprovalCenter.privacy($0).listPolicyFamilies() }
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            if policies.isEmpty { failure = DesktopPlainFailure.message(error, fallback: "Your privacy policies could not be loaded.") }
        }
        loaded = true
    }
}

/// The privacy policies reviewed answers are checked against.
struct DesktopPrivacyPoliciesView: View {
    @Environment(DesktopStore.self) private var store
    @State private var model: DesktopPrivacyPoliciesModel
    @State private var opened: PrivacyPolicyFamilySummary?

    @MainActor init(model: DesktopPrivacyPoliciesModel? = nil) {
        _model = State(initialValue: model ?? DesktopPrivacyPoliciesModel())
    }

    var body: some View {
        DesktopPage(title: "Privacy policies", subtitle: "Before an answer leaves, Omnesis checks it against the policy its assistant uses.",
                    width: DesktopDesignTokens.Layout.readingWidth) {
            if let failure = model.failure {
                DesktopInlineFailure(message: failure)
            } else if !model.loaded {
                DesktopLoadingRows(count: 2)
            } else if model.current.isEmpty {
                DesktopEmptyState(symbol: "hand.raised", title: "No privacy policies yet",
                                  message: "Assistants that ask for checked answers use a privacy policy. One is created when you connect the first.")
            } else {
                DesktopRowList(items: model.current) { policy in
                    DesktopListRow(
                        title: policy.name,
                        detail: Self.detail(policy),
                        art: DesktopIdentityArt(symbol: "hand.raised.fill"),
                        action: { opened = policy }
                    )
                }
            }
        }
        .desktopPage(item: $opened) { policy in DesktopPrivacyPolicyView(policy: policy).environment(store) }
        .task(id: store.apiContextEpoch) {
            if let context = store.apiContext { await model.load(context: context) }
        }
    }

    static func detail(_ policy: PrivacyPolicyFamilySummary) -> String {
        let users = policy.affectedGrantIds.count
        let use = users == 0 ? "No assistant uses it" : users == 1 ? "Used by 1 assistant" : "Used by \(users) assistants"
        let updated = DesktopFriendlyDate.short(DesktopFriendlyDate.date(milliseconds: policy.updatedAt)).map { "updated \($0)" }
        return [use, updated].compactMap { $0 }.joined(separator: " · ")
    }
}

/// One policy's text, as written.
struct DesktopPrivacyPolicyView: View {
    @Environment(DesktopStore.self) private var store
    let policy: PrivacyPolicyFamilySummary
    @State private var document: PrivacyPolicyDocument?
    @State private var failure: String?

    init(policy: PrivacyPolicyFamilySummary, document: PrivacyPolicyDocument? = nil) {
        self.policy = policy
        _document = State(initialValue: document)
    }

    var body: some View {
        DesktopPage(title: policy.name, subtitle: DesktopPrivacyPoliciesView.detail(policy), width: DesktopDesignTokens.Layout.readingWidth) {
            if let failure {
                DesktopInlineFailure(message: failure)
            } else if let document {
                DesktopAnswerText(text: document.policy).font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("privacy-policy-text")
            } else {
                DesktopLoadingRows(count: 3)
            }
        }
        .task(id: store.apiContextEpoch) {
            guard document == nil, let context = store.apiContext else { return }
            do {
                document = try await context.perform { try await DesktopApprovalCenter.privacy($0).getPolicyFamily(id: policy.id) }
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { return }
                failure = DesktopPlainFailure.message(error, fallback: "This policy could not be opened.")
            }
        }
    }
}
