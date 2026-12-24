// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What one provider has for a capability. A tap uses a model.
@available(iOS 17.0, *)
struct ModelProviderPage: View {
    let cap: CapabilityMeta
    let overview: ModelsOverview
    let system: SystemInfo?
    let backend: ModelManagement.PickerBackend
    let busy: Bool
    let outcome: ActionOutcome?
    let onPick: (ModelManagement.PickerOption) -> Void
    let onInstall: (String) -> Void
    let onCancelDownload: (String) -> Void
    let onUninstall: (String) -> Void

    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var search: String
    /// A model id typed by hand: the gateway accepts any that the backend serves, listed here or not.
    @State private var typed = ""
    @State private var removing: CatalogEntry?

    init(
        cap: CapabilityMeta,
        overview: ModelsOverview,
        system: SystemInfo?,
        backend: ModelManagement.PickerBackend,
        busy: Bool,
        outcome: ActionOutcome?,
        initialSearch: String = "",
        onPick: @escaping (ModelManagement.PickerOption) -> Void,
        onInstall: @escaping (String) -> Void,
        onCancelDownload: @escaping (String) -> Void,
        onUninstall: @escaping (String) -> Void
    ) {
        self.cap = cap
        self.overview = overview
        self.system = system
        self.backend = backend
        self.busy = busy
        self.outcome = outcome
        self.onPick = onPick
        self.onInstall = onInstall
        self.onCancelDownload = onCancelDownload
        self.onUninstall = onUninstall
        _search = State(initialValue: initialSearch)
    }

    private var options: [ModelManagement.PickerOption] {
        ModelManagement.pickerOptions(
            capabilityRole: cap.role, overview: overview, forProviderId: backend.providerId, search: search
        )
    }

    /// The models that run on the gateway's computer, there or to download.
    private var local: [ModelManagement.LocalModelRow] {
        guard backend.providerId == "local" else { return [] }
        return ModelManagement.localModelRows(capabilityRole: cap.role, overview: overview, system: system)
            .filter { ModelManagement.fuzzyMatchFields([$0.entry.name, $0.entry.id], query: search) }
    }

    var body: some View {
        Form {
            Section {
                PageHeader(title: "", detail: backend.url.map(ModelManagement.displayHost)) {
                    Text(backend.title)
                        .foregroundStyle(Theme.textPrimary)
                        .confidentialShield(backend.confidential)
                        .font(.title2.weight(.semibold))
                        .accessibilityAddTraits(.isHeader)
                }
            }
            if let outcome { Section { GroupedOutcome(outcome) }.groupedRows() }
            MergeSearchField(text: $search, placeholder: String(localized: "Search models")).groupedPageControls()
            models
            if backend.isHttp { anotherModel }
        }
        .groupedPage()
        .scrollDismissesKeyboard(.interactively)
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            String(localized: "Remove \(removing?.name ?? "")?"),
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible,
            presenting: removing
        ) { entry in
            Button(String(localized: "Remove"), role: .destructive) { onUninstall(entry.id) }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: { _ in
            Text(String(localized: "The model's file is deleted from the gateway's computer. You can install it again at any time."))
        }
    }

    @ViewBuilder
    private var models: some View {
        if !local.isEmpty {
            localGroup(String(localized: "On the gateway's computer"), local.filter { $0.state == .installed })
            localGroup(String(localized: "Available to download"), local.filter { $0.state != .installed })
        } else if options.isEmpty {
            Section {
                GatewaySettingsNote(text: search.isEmpty
                    ? String(localized: "No models for this capability.")
                    : String(localized: "No matching models."))
            }
            .groupedRows()
        } else {
            Section {
                ForEach(options) { option in
                    GroupedChoiceRow(title: option.label, selected: isPicked(option)) { onPick(option) }
                }
                .disabled(busy)
            }
            .groupedRows()
        }
    }

    private func isPicked(_ option: ModelManagement.PickerOption) -> Bool {
        ModelManagement.isPicked(option, capabilityRole: cap.role, overview: overview)
    }

    private var anotherModel: some View {
        Section {
            GroupedField(
                label: String(localized: "Model id"), text: $typed, placeholder: String(localized: "model-id")
            )
            GroupedActionRow(title: String(localized: "Use this model"), action: useTyped)
                .disabled(busy || typedModel.isEmpty)
        } header: {
            GroupHeading(String(localized: "Another model"))
        }
        .groupedRows()
    }

    private var typedModel: String {
        typed.trimmingCharacters(in: .whitespaces)
    }

    private func useTyped() {
        onPick(ModelManagement.PickerOption(
            id: "\(backend.providerId)/\(typedModel)",
            providerId: backend.providerId,
            label: typedModel,
            detail: backend.providerId,
            apply: .assign(value: "\(backend.providerId)/\(typedModel)")
        ))
    }

    // MARK: - Local models

    @ViewBuilder
    private func localGroup(_ title: String, _ rows: [ModelManagement.LocalModelRow]) -> some View {
        if !rows.isEmpty {
            Section {
                ForEach(rows) { row in
                    if row.state == .installed { installedRow(row) } else { downloadRow(row) }
                }
            } header: {
                GroupHeading(title)
            }
            .groupedRows()
        }
    }

    @ViewBuilder
    private func installedRow(_ row: ModelManagement.LocalModelRow) -> some View {
        if let option = ModelManagement.localOption(row.entry, capabilityRole: cap.role) {
            HStack(spacing: Theme.Spacing.sm) {
                GroupedChoiceRow(
                    title: row.entry.name,
                    caption: ModelManagement.localMetaLine(row.entry),
                    note: ModelManagement.fitNote(row),
                    selected: isPicked(option)
                ) { onPick(option) }
                Button { removing = row.entry } label: {
                    Image(systemName: "trash").frame(minWidth: Theme.tapTarget, minHeight: Theme.tapTarget)
                }
                .buttonStyle(.borderless)
                .tint(Theme.danger)
                .accessibilityLabel(String(localized: "Remove \(row.entry.name)"))
                // Its symbol ends where the other rows' text does.
                .padding(.trailing, -Theme.Spacing.md)
            }
            .disabled(busy)
        }
    }

    private func downloadRow(_ row: ModelManagement.LocalModelRow) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            // At large text sizes a button beside the name leaves no room for either.
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: Theme.Spacing.md))
            layout {
                GroupedRow(
                    title: row.entry.name,
                    caption: ModelManagement.localMetaLine(row.entry),
                    note: ModelManagement.fitNote(row)
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                Group {
                    if case .downloading = row.state {
                        Button(String(localized: "Cancel")) { onCancelDownload(row.entry.id) }.tint(Theme.textSecondary)
                    } else {
                        Button(String(localized: "Install")) { onInstall(row.entry.id) }
                    }
                }
                .buttonStyle(.borderless)
                .frame(minHeight: Theme.tapTarget)
                .fixedSize()
                .disabled(busy)
            }
            if case .downloading(let percent) = row.state {
                ProgressView(value: Double(percent), total: 100) {
                    Text(String(localized: "Downloading: \(percent)%")).font(.footnote).foregroundStyle(Theme.textSecondary)
                }
                .tint(Theme.accent)
            }
        }
    }
}

extension ModelManagement {
    /// Uses a downloaded model, by the same activate path as every other catalog model.
    static func localOption(_ entry: CatalogEntry, capabilityRole: String) -> PickerOption? {
        catalogRole(for: capabilityRole).map { role in
            PickerOption(
                id: "local/\(entry.id)",
                providerId: "local",
                label: entry.name,
                detail: "Local · downloaded",
                apply: .activate(catalogId: entry.id, catalogRole: role, capabilityRole: capabilityRole)
            )
        }
    }

    /// "Recommended · 261.3 MB · 137M · Q8_0 · 2 GB RAM"
    static func localMetaLine(_ entry: CatalogEntry) -> String {
        var parts = entry.recommended == true ? [String(localized: "Recommended")] : []
        parts.append(formatBytes(entry.sizeBytes))
        parts += [entry.params, entry.quant].compactMap { $0?.isEmpty == false ? $0 : nil }
        if let ram = entry.minRamGb {
            parts.append(String(localized: "\(ram.formatted(.number.precision(.fractionLength(0 ... 1)))) GB RAM"))
        }
        return parts.joined(separator: " · ")
    }

    static func fitNote(_ row: LocalModelRow) -> String? {
        row.fitWarnings.isEmpty ? nil : row.fitWarnings.map(\.text).joined(separator: "\n")
    }
}
#endif
