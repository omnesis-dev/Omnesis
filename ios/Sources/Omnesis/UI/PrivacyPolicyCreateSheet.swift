// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Names a new policy and picks the gateway text it starts from.
@available(iOS 17.0, *)
struct PrivacyPolicyCreateSheet: View {
    let onCreated: (PrivacyPolicyDocument, String) -> Void

    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var templates: [PrivacyPolicyTemplate]?
    @State private var templateId: String?
    @State private var templatesFailed = false
    @State private var busy = false
    @State private var failure: String?
    private let isPreview: Bool

    init(onCreated: @escaping (PrivacyPolicyDocument, String) -> Void) {
        self.onCreated = onCreated
        isPreview = false
    }

    #if DEBUG
    init(previewName: String, previewTemplates: [PrivacyPolicyTemplate]?, failure: String? = nil) {
        onCreated = { _, _ in }
        _name = State(initialValue: previewName)
        _templates = State(initialValue: previewTemplates)
        _templateId = State(initialValue: previewTemplates?.first { $0.isDefault }?.id)
        _templatesFailed = State(initialValue: previewTemplates == nil)
        _failure = State(initialValue: failure)
        isPreview = true
    }
    #endif

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    if let failure { PrivacyBanner(text: failure, tone: .error) }
                    FlatSection(String(localized: "Name")) {
                        TextField(String(localized: "Name"), text: $name)
                            .scaledFont(size: 16)
                            .padding(Theme.Spacing.md)
                            .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.medium))
                            .overlay {
                                RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1)
                            }
                            .disabled(busy)
                    }
                    FlatSection(String(localized: "Starting template")) { choices }
                    Text(String(localized: "You can change the text before any access level uses it."))
                        .scaledFont(size: 13)
                        .foregroundStyle(Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, Theme.Spacing.lg)
                .padding(.bottom, Theme.Spacing.xl)
            }
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle(String(localized: "New policy"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "Cancel")) { dismiss() }.disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if busy {
                        ProgressView()
                    } else {
                        Button(String(localized: "Create")) { Task { await create() } }
                            .disabled(!PrivacyPolicyLimits.acceptsName(name) || templateId == nil)
                    }
                }
            }
            .interactiveDismissDisabled(busy)
            .task {
                guard !isPreview else { return }
                await loadTemplates()
            }
        }
    }

    @ViewBuilder
    private var choices: some View {
        if let templates {
            VStack(spacing: 0) {
                ForEach(templates) { template in
                    Button { templateId = template.id } label: { choice(template) }
                        .buttonStyle(.plain)
                        .disabled(busy)
                    Divider().overlay(Theme.borderLight)
                }
            }
        } else if templatesFailed {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                Text(String(localized: "The starting templates could not be loaded."))
                    .scaledFont(size: 14)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                Button(String(localized: "Try again")) { Task { await loadTemplates() } }
                    .scaledFont(size: 14, weight: .semibold)
                    .foregroundStyle(Theme.accent)
            }
        } else {
            LoadingSkeleton(style: .list, label: String(localized: "Loading templates…"))
        }
    }

    private func choice(_ template: PrivacyPolicyTemplate) -> some View {
        let selected = template.id == templateId
        return HStack(alignment: .top, spacing: Theme.Spacing.md) {
            Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(selected ? Theme.accent : Theme.textMuted)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(template.name)
                    .scaledFont(size: 15, weight: .semibold)
                    .foregroundStyle(Theme.textPrimary)
                if !template.description.isEmpty {
                    Text(template.description)
                        .scaledFont(size: 13)
                        .foregroundStyle(Theme.textSecondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.vertical, Theme.Spacing.md)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func loadTemplates() async {
        templatesFailed = false
        guard let fresh = try? await store.privacy?.listPolicyTemplates() else {
            templatesFailed = true
            return
        }
        templates = fresh
        templateId = templateId ?? (fresh.first { $0.isDefault } ?? fresh.first)?.id
    }

    private func create() async {
        guard let client = store.privacy, let templateId, !busy else { return }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        busy = true
        failure = nil
        defer { busy = false }
        do {
            try await onCreated(client.createPolicyFamily(name: trimmed, templateId: templateId), trimmed)
        } catch {
            failure = privacyPolicyFailureMessage(error)
        }
    }
}

#if DEBUG
#Preview("New policy") {
    PrivacyPolicyCreateSheet(previewName: "Travel desk", previewTemplates: PreviewMocks.privacyPolicyTemplates)
        .environment(AppStore.preview())
        .omnesisColorScheme()
}

#Preview("New policy — templates failed") {
    PrivacyPolicyCreateSheet(previewName: "", previewTemplates: nil)
        .environment(AppStore.preview())
        .omnesisColorScheme()
}
#endif

#endif
