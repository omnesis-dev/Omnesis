// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A source's one-time history import: its own form, then the import as it
/// runs.
@available(iOS 17.0, *)
struct HistoryImportSheet: View {
    @Environment(\.dismiss) private var dismiss

    let spec: HistoryImportSpec
    /// The computer that runs the source, where the form's paths are.
    let device: String
    let phase: HistoryImportPhase
    let onStart: ([String: String]) -> Void
    let onCancelImport: () -> Void
    @State private var values: [String: String]

    init(
        spec: HistoryImportSpec,
        device: String,
        phase: HistoryImportPhase,
        values: [String: String] = [:],
        onStart: @escaping ([String: String]) -> Void,
        onCancelImport: @escaping () -> Void
    ) {
        self.spec = spec
        self.device = device
        self.phase = phase
        self.onStart = onStart
        self.onCancelImport = onCancelImport
        _values = State(initialValue: values)
    }

    var body: some View {
        GroupedQuestionSheet(
            title: spec.label,
            cancelTitle: phase == .form ? SourceAdminCopy.cancel : SourceAdminCopy.close,
            confirm: confirm
        ) {
            switch phase {
            case .form: form
            case .running(let progress, let cancelling): running(progress, cancelling: cancelling)
            case .done(let summary): done(summary)
            case .failed(let reason): ended(reason, symbol: "exclamationmark.circle.fill", color: Theme.danger)
            case .cancelled: ended(SourceAdminCopy.importCancelled, symbol: "minus.circle", color: Theme.textSecondary)
            }
        }
    }

    private var confirm: GroupedQuestionConfirm? {
        guard phase == .form else { return nil }
        return GroupedQuestionConfirm(title: SourceAdminCopy.importStart, enabled: spec.isComplete(values)) {
            onStart(spec.submission(values))
        }
    }

    @ViewBuilder
    private var form: some View {
        if let description = spec.description, !description.isEmpty {
            Text(description)
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
                .pageHeaderRow()
        }
        let fields = spec.visibleFields(values)
        ForEach(fields) { field in
            Section {
                input(field)
            } header: {
                if field.type != "select" { Text(label(field)) }
            } footer: {
                VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                    if let help = field.help, !help.isEmpty { Text(help) }
                    if field.id == fields.last(where: { $0.type != "select" && $0.type != "secret" })?.id {
                        Text(SourceAdminCopy.importPathNote(device))
                    }
                }
            }
            .textCase(nil)
            .groupedRows()
        }
    }

    private func label(_ field: HistoryImportSpec.Field) -> String {
        field.required == true ? field.label : "\(field.label) \(SourceAdminCopy.importOptional)"
    }

    @ViewBuilder
    private func input(_ field: HistoryImportSpec.Field) -> some View {
        let value = Binding(get: { values[field.key] ?? "" }, set: { values[field.key] = $0 })
        switch field.type {
        case "select":
            Picker(label(field), selection: value) {
                Text(SourceAdminCopy.importChoose).tag("")
                ForEach(field.options ?? [], id: \.value) { option in
                    Text(option.label).tag(option.value)
                }
            }
            .pickerStyle(.menu)
            .tint(Theme.textSecondary)
        case "secret":
            SecureField(field.label, text: value).typedExactly()
        default:
            TextField(field.label, text: value, axis: .vertical).typedExactly()
        }
    }

    @ViewBuilder
    private func running(_ progress: HistoryImportProgress?, cancelling: Bool) -> some View {
        Section {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                Text(progress?.phase.map { "\($0)…" } ?? SourceAdminCopy.importStarting).font(.headline)
                ProgressView(value: progress?.fraction)
                    .progressViewStyle(.linear)
                    .accessibilityLabel(SourceAdminCopy.importProgress)
                Text(counts(progress)).font(.subheadline).monospacedDigit().foregroundStyle(Theme.textSecondary)
                if let detail = progress?.detail, !detail.isEmpty {
                    Text(detail).font(.subheadline).foregroundStyle(Theme.textSecondary)
                }
            }
            .padding(.vertical, Theme.Spacing.xs)
        } footer: {
            Text(SourceAdminCopy.importRunsOn(device))
        }
        .groupedRows()
        Section {
            GroupedActionRow(title: SourceAdminCopy.importCancel, destructive: true, running: cancelling, action: onCancelImport)
        }
        .groupedRows()
    }

    private func counts(_ progress: HistoryImportProgress?) -> String {
        guard let processed = progress?.processed else { return SourceAdminCopy.importWorking }
        guard let total = progress?.total, total > 0 else { return SourceAdminCopy.importProcessed(processed) }
        return "\(processed.formatted()) / \(total.formatted())"
    }

    @ViewBuilder
    private func done(_ summary: HistoryImportSummary) -> some View {
        ended(SourceAdminCopy.importComplete, symbol: "checkmark.circle.fill", color: Theme.success)
        Section {
            Text(SourceAdminCopy.importImported(summary.imported))
            Text(SourceAdminCopy.importMerged(summary.merged))
            Text(SourceAdminCopy.importSkipped(summary.skipped))
        }
        .groupedRows()
    }

    private func ended(_ text: String, symbol: String, color: Color) -> some View {
        Section {
            Label { Text(text).font(.headline) } icon: { Image(systemName: symbol).foregroundStyle(color) }
        }
        .groupedRows()
    }
}

extension View {
    /// For something typed exactly, such as a path.
    fileprivate func typedExactly() -> some View {
        textInputAutocapitalization(.never).autocorrectionDisabled()
    }
}

#if DEBUG
@available(iOS 17.0, *)
extension HistoryImportSheet {
    static func preview(_ phase: HistoryImportPhase, values: [String: String] = [:]) -> HistoryImportSheet? {
        SourceAdminPreviewData.descriptor.historyImport.map {
            HistoryImportSheet(
                spec: $0, device: "studio-mac", phase: phase, values: values, onStart: { _ in }, onCancelImport: {}
            )
        }
    }
}

@available(iOS 17.0, *)
#Preview("Import — form") {
    HistoryImportSheet.preview(.form)
}

@available(iOS 17.0, *)
#Preview("Import — running") {
    HistoryImportSheet.preview(.running(
        HistoryImportProgress(phase: "Reading messages", processed: 1240, total: 5200), cancelling: false
    ))
}
#endif
#endif
