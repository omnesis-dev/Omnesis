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
                Text(privacyPolicyDisplayName(model.name))
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.horizontal, Theme.Spacing.lg)
                if model.draftIsStale { PrivacyPolicyStaleDraftNote() }
                TextEditor(text: Binding(get: { model.editedText }, set: { model.edit($0) }))
                    .scaledFont(size: 14, design: .monospaced)
                    .foregroundStyle(Theme.textPrimary)
                    .scrollContentBackground(.hidden)
                    // The text view keeps 5 points to itself on either side.
                    .padding(.horizontal, Theme.Spacing.lg - 5)
                    .padding(.vertical, Theme.Spacing.sm)
                    .groupedCard()
                    .accessibilityLabel(String(localized: "Policy (Markdown)"))
                    .accessibilityIdentifier("policy.editor")
                footer.padding(.horizontal, Theme.Spacing.lg)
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
                .foregroundStyle(Theme.danger)
                .frame(minHeight: Theme.tapTarget)
        }
    }
}

/// Says a draft was started on text that has since changed, so the review is against the newer text.
@available(iOS 17.0, *)
struct PrivacyPolicyStaleDraftNote: View {
    var body: some View {
        GatewaySettingsNote(
            text: String(localized: """
            This policy changed after you started editing. Your draft is kept; review it against the latest version.
            """),
            symbol: "exclamationmark.triangle.fill",
            tint: Theme.warning
        )
    }
}

/// The last step before a policy changes: what changes, the access it reaches, and every changed line one tap away.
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
        Form {
            Section { PageHeader(title: privacyPolicyDisplayName(model.name)) }
            if model.draftIsStale { Section { PrivacyPolicyStaleDraftNote() }.groupedRows() }
            if let notice = model.notice, notice.failed { Section { AccessProblemRow(text: notice.text) }.groupedRows() }
            PrivacyPolicyChangesSection(before: model.document?.policy ?? "", after: model.editedText)
            affected
        }
        .groupedPage()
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
    @ViewBuilder
    private var affected: some View {
        if let overview = model.overview {
            PrivacyPolicyAffectedAccessView(access: PrivacyPolicyAffectedAccess(overview: overview, familyId: model.familyId))
        } else {
            Section(String(localized: "Affected access")) {
                if model.loadingAccess {
                    GatewaySettingsWaitingRow(text: String(localized: "Checking current access…"))
                } else {
                    AccessProblemRow(text: String(localized: "Current access could not be loaded, so this cannot be saved yet."))
                    Button(String(localized: "Try again")) { Task { await loadAccess() } }
                }
            }
            .groupedRows()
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
        Section {
            if access.isEmpty {
                Text(String(localized: "No access levels or connections currently use this policy.")).foregroundStyle(Theme.textSecondary)
            }
            ForEach(access.levels) { level in
                GroupedRow(
                    title: level.name,
                    caption: level.users.isEmpty
                        ? String(localized: "Access level · No connections")
                        : String(localized: "Access level · \(level.users.formatted(.list(type: .and)))")
                )
            }
            ForEach(access.connections) { GroupedRow(title: $0.name, caption: String(localized: "Connection")) }
        } header: {
            Text(String(localized: "Affected access"))
        } footer: {
            if !access.isEmpty { Text(String(localized: "Saving changes their privacy review immediately.")) }
        }
        .groupedRows()
    }
}

/// What two texts of a policy say differently, rule by rule, with every changed line one tap away.
@available(iOS 17.0, *)
struct PrivacyPolicyChangesSection: View {
    let before: String
    let after: String

    var body: some View {
        let changes = PrivacyPolicyChanges(before: before, after: after)
        Section(String(localized: "Changes")) {
            ForEach(changes.rules) { rule($0) }
            if let wording = changes.wording { GroupedRow(title: String(localized: "Wording"), caption: wording) }
            NavigationLink {
                PrivacyPolicyLinesView(before: before, after: after)
            } label: {
                GroupedRow(title: String(localized: "Line by line"))
            }
        }
        .groupedRows()
    }

    private func rule(_ rule: PrivacyPolicyChanges.Rule) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.md) {
            Image(systemName: rule.kind.symbol)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(rule.kind.tint)
                .frame(width: 20)
                .accessibilityLabel(rule.kind.spoken)
            GroupedRow(title: rule.name, caption: rule.detail)
        }
        .accessibilityElement(children: .combine)
    }
}

@available(iOS 17.0, *)
extension PrivacyPolicyChanges.Kind {
    fileprivate var symbol: String {
        switch self {
        case .added: "plus"
        case .removed: "minus"
        case .changed: "arrow.right"
        }
    }

    fileprivate var tint: Color {
        switch self {
        case .added: Theme.success
        case .removed: Theme.danger
        case .changed: Theme.accent
        }
    }

    fileprivate var spoken: String {
        switch self {
        case .added: String(localized: "Added")
        case .removed: String(localized: "Removed")
        case .changed: String(localized: "Changed")
        }
    }
}

/// Every changed line between two texts of a policy.
@available(iOS 17.0, *)
struct PrivacyPolicyLinesView: View {
    let before: String
    let after: String

    var body: some View {
        Form { Section { PrivacyPolicyDiffView(before: before, after: after) }.groupedRows() }
            .groupedPage()
            .navigationTitle(String(localized: "Line by line"))
            .navigationBarTitleDisplayMode(.inline)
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

#Preview("Policy review — line by line") {
    NavigationStack {
        PrivacyPolicyLinesView(before: PreviewMocks.privacyPolicyEarlierText, after: PreviewMocks.privacyPolicyFamily.policy)
    }
    .omnesisColorScheme()
}

#Preview("Policy review — the policy changed meanwhile") {
    NavigationStack { PrivacyPolicyReviewView(previewModel: PreviewMocks.privacyPolicyModelWithDraft(stale: true)) }
        .environment(AppStore.preview())
        .omnesisColorScheme()
}
#endif

#endif
