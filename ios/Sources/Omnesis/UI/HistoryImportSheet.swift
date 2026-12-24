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
        SourceSheet(title: spec.label) {
            if let description = spec.description, !description.isEmpty {
                SourceSheetNote(text: description)
            }
            switch phase {
            case .form: form
            case .running(let progress, let cancelling): running(progress, cancelling: cancelling)
            case .done(let summary): done(summary)
            case .failed(let reason): ended(reason, color: Theme.danger)
            case .cancelled: ended(SourceAdminCopy.importCancelled, color: Theme.textPrimary)
            }
        }
    }

    @ViewBuilder
    private var form: some View {
        ForEach(spec.visibleFields(values)) { field in
            VStack(alignment: .leading, spacing: 6) {
                Text(field.required == true ? field.label : "\(field.label) \(SourceAdminCopy.importOptional)")
                    .scaledFont(size: 14, weight: .medium)
                    .foregroundStyle(Theme.textPrimary)
                input(field)
                if let help = field.help, !help.isEmpty {
                    SourceSheetNote(text: help)
                }
            }
        }
        SourceSheetNote(text: SourceAdminCopy.importPathNote(device))
        SourceSheetActions(
            confirm: SourceAdminCopy.importStart,
            enabled: spec.isComplete(values),
            onCancel: { dismiss() },
            onConfirm: { onStart(spec.submission(values)) }
        )
    }

    @ViewBuilder
    private func input(_ field: HistoryImportSpec.Field) -> some View {
        let value = Binding(get: { values[field.key] ?? "" }, set: { values[field.key] = $0 })
        switch field.type {
        case "select":
            Picker(field.label, selection: value) {
                Text(SourceAdminCopy.importChoose).tag("")
                ForEach(field.options ?? [], id: \.value) { option in
                    Text(option.label).tag(option.value)
                }
            }
            .pickerStyle(.menu)
            .labelsHidden()
            .tint(Theme.accent)
        case "secret":
            SecureField(field.label, text: value).modifier(ImportFieldStyle())
        default:
            TextField(field.label, text: value).modifier(ImportFieldStyle())
        }
    }

    @ViewBuilder
    private func running(_ progress: HistoryImportProgress?, cancelling: Bool) -> some View {
        Text(progress?.phase.map { "\($0)…" } ?? SourceAdminCopy.importStarting)
            .scaledFont(size: 15)
            .foregroundStyle(Theme.textPrimary)
        ProgressView(value: progress?.fraction)
            .progressViewStyle(.linear)
            .tint(Theme.accent)
            .accessibilityLabel(SourceAdminCopy.importProgress)
        Text(counts(progress))
            .scaledFont(size: 13)
            .monospacedDigit()
            .foregroundStyle(Theme.textSecondary)
        if let detail = progress?.detail, !detail.isEmpty {
            SourceSheetNote(text: detail)
        }
        SourceSheetNote(text: SourceAdminCopy.importRunsOn(device))
        HStack {
            Spacer()
            Button(SourceAdminCopy.importCancel, role: .destructive, action: onCancelImport)
                .foregroundStyle(cancelling ? Theme.textMuted : Theme.danger)
                .frame(minHeight: Theme.tapTarget)
                .disabled(cancelling)
        }
    }

    private func counts(_ progress: HistoryImportProgress?) -> String {
        guard let processed = progress?.processed else { return SourceAdminCopy.importWorking }
        guard let total = progress?.total, total > 0 else { return SourceAdminCopy.importProcessed(processed) }
        return "\(processed) / \(total)"
    }

    @ViewBuilder
    private func done(_ summary: HistoryImportSummary) -> some View {
        Text(SourceAdminCopy.importComplete)
            .scaledFont(size: 15, weight: .medium)
            .foregroundStyle(Theme.success)
        ended(
            [
                SourceAdminCopy.importImported(summary.imported),
                SourceAdminCopy.importMerged(summary.merged),
                SourceAdminCopy.importSkipped(summary.skipped),
            ].joined(separator: " · "),
            color: Theme.textPrimary
        )
    }

    @ViewBuilder
    private func ended(_ text: String, color: Color) -> some View {
        Text(text)
            .scaledFont(size: 14)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
        HStack {
            Spacer()
            Button(SourceAdminCopy.close) { dismiss() }
                .foregroundStyle(Theme.accent)
                .frame(minHeight: Theme.tapTarget)
        }
    }
}

/// A field for something typed exactly, such as a path.
@available(iOS 17.0, *)
private struct ImportFieldStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .padding(.horizontal, Theme.Spacing.md)
            .frame(minHeight: Theme.tapTarget)
            .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border))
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
