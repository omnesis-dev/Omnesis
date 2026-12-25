// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Adds a model server: who runs it, then its address and key.
@available(iOS 17.0, *)
struct AddBackendSheet: View {
    /// Whose server it is.
    enum Choice: Hashable {
        case preset(String)
        case custom
    }

    /// Provider presets (from `GET /admin/models`); those with an
    /// OpenAI-compatible API are offered.
    var presets: [ProviderPreset] = []
    /// Nil when the gateway does not offer Codex.
    var codex: CodexBackendStatus?
    var onAdd: (NewHttpBackend) -> Void = { _ in }
    var onConfigureCodex: () -> Void = {}

    @Environment(\.dismiss) private var dismiss
    @State private var path: [Choice]

    init(
        presets: [ProviderPreset] = [],
        codex: CodexBackendStatus? = nil,
        previewChoice: Choice? = nil,
        onAdd: @escaping (NewHttpBackend) -> Void = { _ in },
        onConfigureCodex: @escaping () -> Void = {}
    ) {
        self.presets = presets
        self.codex = codex
        self.onAdd = onAdd
        self.onConfigureCodex = onConfigureCodex
        _path = State(initialValue: previewChoice.map { [$0] } ?? [])
    }

    var body: some View {
        NavigationStack(path: $path) {
            Form {
                Section {
                    Text(String(localized: "Pick a provider to fill in its addresses, or use any OpenAI-compatible server."))
                        .font(.subheadline)
                        .foregroundStyle(Theme.textSecondary)
                        .pageHeaderRow()
                }
                Section { providers } header: { GroupHeading(String(localized: "Choose a provider")) }
                    .groupedRows()
            }
            .groupedPage()
            .navigationTitle(String(localized: "Add backend"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "Cancel")) { dismiss() }
                }
            }
            .navigationDestination(for: Choice.self) { choice in
                AddBackendForm(preset: preset(choice), onAdd: onAdd)
            }
        }
        .tint(Theme.accent)
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder
    private var providers: some View {
        // A provider that serves only decision models is added from the
        // Decision model, which also picks the model.
        ForEach(ModelManagement.addBackendPresets(presets)) { preset in
            NavigationLink(value: Choice.preset(preset.id)) {
                GroupedRow(
                    title: preset.name,
                    caption: preset.decision == nil ? nil : String(localized: "OpenAI-compatible and decision models"),
                    logo: preset.id,
                    shield: preset.isConfidential ? .title : nil
                )
            }
        }
        if let codex {
            GroupedOpenRow {
                dismiss()
                onConfigureCodex()
            } label: {
                GroupedRow(
                    title: "Codex",
                    caption: codex.configured ? String(localized: "Manage OpenAI login") : String(localized: "Log in with OpenAI"),
                    logo: "codex"
                )
            }
        }
        NavigationLink(value: Choice.custom) {
            GroupedRow(
                title: String(localized: "Custom"),
                caption: String(localized: "Any OpenAI-compatible server"),
                logo: "http"
            )
        }
    }

    private func preset(_ choice: Choice) -> ProviderPreset? {
        guard case .preset(let id) = choice else { return nil }
        return presets.first { $0.id == id }
    }
}

@available(iOS 17.0, *)
private struct AddBackendForm: View {
    /// Nil for a server of the owner's own.
    let preset: ProviderPreset?
    let onAdd: (NewHttpBackend) -> Void

    @State private var name: String
    @State private var url: String
    @State private var apiKey = ""
    @State private var apiPathPrefix: String

    init(preset: ProviderPreset?, onAdd: @escaping (NewHttpBackend) -> Void) {
        self.preset = preset
        self.onAdd = onAdd
        _name = State(initialValue: preset?.id ?? "")
        _url = State(initialValue: preset?.defaultUrl ?? "")
        _apiPathPrefix = State(initialValue: preset?.apiPathPrefix ?? "")
    }

    private var nameProblem: String? {
        name.isEmpty ? nil : ModelManagement.validateBackendName(name)
    }

    private var canAdd: Bool {
        !name.trimmingCharacters(in: .whitespaces).isEmpty
            && !url.trimmingCharacters(in: .whitespaces).isEmpty
            && nameProblem == nil
    }

    var body: some View {
        Form {
            Section {
                PageHeader(title: "", detail: ModelManagement.addBackendNote(preset)) {
                    Text(preset?.name ?? String(localized: "Custom"))
                        .foregroundStyle(Theme.textPrimary)
                        .confidentialShield(preset?.isConfidential == true)
                        .font(.title2.weight(.semibold))
                        .accessibilityAddTraits(.isHeader)
                }
            }
            Section { fields }.groupedRows()
        }
        .groupedPage()
        .scrollDismissesKeyboard(.interactively)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(String(localized: "Add")) {
                    onAdd(ModelManagement.newHttpBackend(
                        name: name, url: url, apiKey: apiKey, apiPathPrefix: apiPathPrefix, preset: preset
                    ))
                }
                .disabled(!canAdd)
            }
        }
    }

    @ViewBuilder
    private var fields: some View {
        if preset == nil {
            GroupedField(label: String(localized: "Name"), text: $name, placeholder: "my-vllm", problem: nameProblem)
        } else {
            GroupedRow(title: String(localized: "Name"), value: name)
        }
        GroupedField(label: String(localized: "Base URL"), text: $url, placeholder: "https://api.example.com/v1")
            .keyboardType(.URL)
        GroupedField(
            label: preset == nil ? String(localized: "API key (optional)") : String(localized: "API key"),
            text: $apiKey,
            placeholder: String(localized: "Not set"),
            isSecret: true,
            hint: preset == nil ? String(localized: "Leave blank for a server without a key.") : nil
        )
        GroupedField(label: String(localized: "API path prefix (optional)"), text: $apiPathPrefix, placeholder: "/v1")
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("AddBackendSheet — providers") {
    AddBackendSheet(
        presets: BackendsPreviewData.presets(),
        codex: BackendsPreviewData.populatedOverview().inference.codex
    )
}

@available(iOS 17.0, *)
#Preview("AddBackendSheet — a server of one's own") {
    AddBackendSheet(presets: BackendsPreviewData.presets(), previewChoice: .custom)
}
#endif
#endif
