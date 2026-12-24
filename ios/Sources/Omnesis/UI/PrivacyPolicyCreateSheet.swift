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
        GroupedSheet(
            title: String(localized: "New policy"),
            confirm: .init(
                title: String(localized: "Create"), enabled: PrivacyPolicyLimits.acceptsName(name) && templateId != nil
            ) { Task { await create() } },
            busy: busy
        ) {
            Section {
                TextField(String(localized: "Name"), text: $name).joinedBelow(failure != nil)
                AccessProblemRow(text: failure).joinedAbove()
            } header: {
                Text(String(localized: "Name"))
            }
            .groupedRows()
            Section {
                choices
            } header: {
                Text(String(localized: "Starting text"))
            } footer: {
                Text(String(localized: "You can change the text before any access level uses it."))
            }
            .groupedRows()
        }
        .task {
            guard !isPreview else { return }
            await loadTemplates()
        }
    }

    @ViewBuilder
    private var choices: some View {
        if let templates {
            ForEach(templates) { template in
                GroupedChoice(selected: template.id == templateId) { templateId = template.id } label: {
                    GroupedRow(title: template.name, caption: template.description.nilIfBlank)
                }
            }
        } else if templatesFailed {
            AccessProblemRow(text: String(localized: "The starting texts could not be loaded."))
            Button(String(localized: "Try again")) { Task { await loadTemplates() } }
        } else {
            GatewaySettingsWaitingRow(text: String(localized: "Loading templates…"))
        }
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
