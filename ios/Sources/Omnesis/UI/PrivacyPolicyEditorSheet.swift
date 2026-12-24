// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Edits one policy's Markdown, then shows what changes and for whom before anything is saved.
/// Closing keeps the draft; only discarding it or saving it ends it.
@available(iOS 17.0, *)
struct PrivacyPolicyEditorSheet: View {
    let model: PrivacyPolicyModel

    @Environment(\.dismiss) private var dismiss
    @State private var reviewing = false
    @State private var confirmingDiscard = false

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                if model.draftIsStale { PrivacyPolicyStaleDraftBanner() }
                TextEditor(text: Binding(get: { model.editedText }, set: { model.edit($0) }))
                    .scaledFont(size: 14, design: .monospaced)
                    .foregroundStyle(Theme.textPrimary)
                    .scrollContentBackground(.hidden)
                    .padding(Theme.Spacing.sm)
                    .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.medium))
                    .overlay {
                        RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1)
                    }
                    .accessibilityLabel(String(localized: "Policy (Markdown)"))
                    .accessibilityIdentifier("policy.editor")
                footer
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, Theme.Spacing.sm)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle(String(localized: "Edit policy"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "Close")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "Review")) { reviewing = true }
                        .disabled(!model.canSave)
                }
            }
            .navigationDestination(isPresented: $reviewing) {
                PrivacyPolicyReviewView(model: model) { dismiss() }
            }
            .alert(String(localized: "Discard your changes?"), isPresented: $confirmingDiscard) {
                Button(String(localized: "Keep editing"), role: .cancel) {}
                Button(String(localized: "Discard changes"), role: .destructive) {
                    model.discardDraft()
                    dismiss()
                }
            } message: {
                Text(String(localized: "The policy goes back to its saved text."))
            }
        }
    }

    @ViewBuilder
    private var footer: some View {
        if model.editedText.utf16.count > PrivacyPolicyLimits.text {
            Text(String(localized: "A policy can hold \(PrivacyPolicyLimits.text.formatted()) characters. Shorten it to save."))
                .scaledFont(size: 13)
                .foregroundStyle(Theme.warning)
                .fixedSize(horizontal: false, vertical: true)
        }
        if model.isDirty {
            Button(String(localized: "Discard changes"), role: .destructive) { confirmingDiscard = true }
                .scaledFont(size: 14)
                .foregroundStyle(Theme.danger)
        }
    }
}

/// Says a draft was started on text that has since changed, so the review is against the newer text.
@available(iOS 17.0, *)
struct PrivacyPolicyStaleDraftBanner: View {
    var body: some View {
        PrivacyBanner(text: String(
            localized: "This policy changed after you started editing. Your draft is kept; review it against the latest version."
        ))
    }
}

/// The last step before a policy changes: every changed line, and the access the change reaches.
@available(iOS 17.0, *)
struct PrivacyPolicyReviewView: View {
    let model: PrivacyPolicyModel
    let onSaved: () -> Void

    @Environment(AppStore.self) private var store
    private let isPreview: Bool

    init(model: PrivacyPolicyModel, onSaved: @escaping () -> Void) {
        self.model = model
        self.onSaved = onSaved
        isPreview = false
    }

    #if DEBUG
    init(previewModel: PrivacyPolicyModel) {
        model = previewModel
        onSaved = {}
        isPreview = true
    }
    #endif

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                if model.draftIsStale { PrivacyPolicyStaleDraftBanner() }
                if let notice = model.notice, notice.failed { PrivacyBanner(text: notice.text, tone: .error) }
                affected
                FlatSection(String(localized: "Changes")) {
                    PrivacyPolicyDiffView(before: model.document?.policy ?? "", after: model.editedText)
                }
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.bottom, Theme.Spacing.xl)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(String(localized: "Review changes"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if model.busy {
                    ProgressView()
                } else {
                    Button(String(localized: "Save")) { Task { await save() } }
                        .disabled(!model.canSave || model.overview == nil)
                }
            }
        }
        .task {
            guard !isPreview else { return }
            await loadAccess()
        }
    }

    /// Saving waits until the owner can see who it reaches.
    private var affected: some View {
        FlatSection(String(localized: "Affected access")) {
            if let overview = model.overview {
                PrivacyPolicyAffectedAccessView(
                    access: PrivacyPolicyAffectedAccess(overview: overview, familyId: model.familyId)
                )
            } else if model.loadingAccess {
                Text(String(localized: "Checking current access…"))
                    .scaledFont(size: 14)
                    .foregroundStyle(Theme.textSecondary)
            } else {
                VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                    Text(String(localized: "Current access could not be loaded, so this cannot be saved yet."))
                        .scaledFont(size: 14)
                        .foregroundStyle(Theme.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                    Button(String(localized: "Try again")) { Task { await loadAccess() } }
                        .scaledFont(size: 14, weight: .semibold)
                        .foregroundStyle(Theme.accent)
                }
            }
        }
    }

    private func loadAccess() async {
        await model.loadAccess(store.privacy, access: store.access)
    }

    private func save() async {
        if await model.save(store.privacy) == .saved { onSaved() }
    }
}

/// The levels and connections a policy reviews answers for.
@available(iOS 17.0, *)
struct PrivacyPolicyAffectedAccessView: View {
    let access: PrivacyPolicyAffectedAccess

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if access.isEmpty {
                line(String(localized: "No access levels or connections currently use this policy."))
            } else {
                line(String(localized: "Saving this version immediately changes privacy review for:"))
                ForEach(access.levels) { level in
                    row(
                        level.name,
                        detail: level.users.isEmpty
                            ? String(localized: "Access level · No connections")
                            : String(localized: "Access level · \(level.users.formatted(.list(type: .and)))")
                    )
                }
                ForEach(access.connections) { connection in
                    row(connection.name, detail: String(localized: "Connection"))
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func line(_ text: String) -> some View {
        Text(text)
            .scaledFont(size: 14)
            .foregroundStyle(Theme.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func row(_ name: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(name)
                .scaledFont(size: 14, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
            Text(detail)
                .scaledFont(size: 13)
                .foregroundStyle(Theme.textSecondary)
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

#if DEBUG
#Preview("Policy editor — a draft") {
    PrivacyPolicyEditorSheet(model: PreviewMocks.privacyPolicyModelWithDraft())
        .environment(AppStore.preview())
        .omnesisColorScheme()
}

#Preview("Policy editor — the policy changed meanwhile") {
    PrivacyPolicyEditorSheet(model: PreviewMocks.privacyPolicyModelWithDraft(stale: true))
        .environment(AppStore.preview())
        .omnesisColorScheme()
}

#Preview("Policy review") {
    NavigationStack { PrivacyPolicyReviewView(previewModel: PreviewMocks.privacyPolicyModelWithDraft()) }
        .environment(AppStore.preview())
        .omnesisColorScheme()
}

#Preview("Policy review — the policy changed meanwhile") {
    NavigationStack { PrivacyPolicyReviewView(previewModel: PreviewMocks.privacyPolicyModelWithDraft(stale: true)) }
        .environment(AppStore.preview())
        .omnesisColorScheme()
}
#endif

#endif
