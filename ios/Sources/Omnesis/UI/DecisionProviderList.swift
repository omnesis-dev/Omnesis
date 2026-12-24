// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Step one of changing the Decision model: where it runs. Backends already
/// answering decisions come first so one can be reused with another model,
/// then backends whose provider offers decision models too (they reuse the
/// key they have), the built-in TypeSafe, and the providers to add — servers
/// on the operator's machine, hosted APIs, and any other System One server
/// by URL.
@available(iOS 17.0, *)
struct DecisionProviderList: View {
    let overview: ModelsOverview
    var onPick: (DecisionModelSetup.Choice) -> Void = { _ in }

    private var groups: DecisionModelSetup.ProviderGroups {
        DecisionModelSetup.providerGroups(overview)
    }

    var body: some View {
        Form {
            Section {
                Text(String(localized: "Run a decision model on the gateway's computer, or use a hosted one."))
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                    .pageHeaderRow()
            }
            if !groups.existing.isEmpty || !groups.enable.isEmpty {
                section(String(localized: "Your backends")) {
                    ForEach(groups.existing) { existingRow($0) }
                    ForEach(groups.enable) { enableRow($0) }
                }
            }
            if let typesafe = groups.typesafe {
                section(String(localized: "Built in")) { presetRow(typesafe) }
            }
            section(String(localized: "Add a provider")) {
                ForEach(groups.add) { presetRow($0) }
                GroupedOpenRow { onPick(.custom) } label: {
                    GroupedRow(
                        title: String(localized: "Other server"),
                        caption: String(localized: "Any System One server, by URL"),
                        logo: "http"
                    )
                }
            }
        }
        .groupedPage()
        .navigationTitle(String(localized: "Choose a provider"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func section(_ title: String, @ViewBuilder rows: () -> some View) -> some View {
        Section { rows() } header: { GroupHeading(title) }.groupedRows()
    }

    private func existingRow(_ backend: DecisionModelSetup.ExistingBackend) -> some View {
        let current = overview.inference.assignments[DecisionModelSetup.role]
        let inUse = current?.kind == "decision" && current?.backendKey == backend.key
        let provider = backend.preset?.name ?? String(localized: "Custom server")
        return row(
            logo: backend.preset?.brandId ?? "http",
            title: backend.key,
            caption: "\(provider) · \(ModelManagement.displayHost(backend.decision?.url ?? ""))",
            inUse: inUse,
            confidential: backend.status.isConfidential,
            choice: .existing(backend)
        )
    }

    private func enableRow(_ backend: DecisionModelSetup.ExistingBackend) -> some View {
        row(
            logo: backend.preset?.brandId ?? "http",
            title: backend.key,
            caption: DecisionModelSetup.enableSummary(backend),
            confidential: backend.status.isConfidential,
            choice: .enable(backend)
        )
    }

    private func presetRow(_ preset: ProviderPreset) -> some View {
        row(
            logo: preset.brandId,
            title: preset.name,
            caption: preset.decision?.note.map(Self.plainNote) ?? ModelManagement.displayHost(preset.decision?.url ?? ""),
            inUse: preset.isTypeSafe && overview.inference.assignments[DecisionModelSetup.role]?.kind == "typesafe",
            confidential: preset.isConfidential,
            choice: .preset(preset)
        )
    }

    private func row(
        logo: String,
        title: String,
        caption: String,
        inUse: Bool = false,
        confidential: Bool,
        choice: DecisionModelSetup.Choice
    )
        -> some View {
        GroupedOpenRow { onPick(choice) } label: {
            GroupedRow(
                title: title,
                caption: caption,
                value: inUse ? String(localized: "In use") : nil,
                logo: logo,
                shield: confidential ? .title : nil
            )
        }
    }

    /// A preset note without its Markdown code spans.
    static func plainNote(_ note: String) -> String {
        note.replacingOccurrences(of: "`", with: "")
    }
}
#endif
