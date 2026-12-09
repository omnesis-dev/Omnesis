// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// One setting of a source's settings: its input by kind, its help, where its
/// value comes from and what changing it does, and a way back to the
/// inherited value when it has one of its own. `draft` is the unsaved edit;
/// `problem`, what is wrong with it.
@available(iOS 17.0, *)
struct SourceSettingFieldRow: View {
    let field: SourceSettingField
    let current: SourceSettingValue?
    let scope: SettingScope
    let draft: SettingDraft?
    var problem: String?
    let disabled: Bool
    let onDraft: (SettingDraft?) -> Void

    private typealias Editing = SourceSettingsEditing

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if field.kind == "boolean", !Editing.isThreeWay(field), Editing.isEditable(field) {
                Toggle(isOn: toggleBinding) { label }
                    .tint(Theme.accent)
                    .disabled(disabled)
            } else {
                label
                if Editing.isEditable(field) {
                    input
                } else {
                    Text(SourceSettingsCopy.readOnlyValue(current))
                        .scaledFont(size: 14)
                        .foregroundStyle(Theme.textPrimary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if let size = Editing.byteSizeHint(field, input: shown) {
                Text(size)
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
            }
            if let problem {
                Label(problem, systemImage: "exclamationmark.circle.fill")
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let help = field.help, !help.isEmpty {
                Text(help)
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            meta
        }
        .padding(.vertical, Theme.Spacing.sm)
        .accessibilityElement(children: .contain)
    }

    private var label: some View {
        Text(field.label)
            .scaledFont(size: 13, weight: .semibold)
            .foregroundStyle(Theme.textPrimary)
    }

    @ViewBuilder
    private var input: some View {
        if Editing.isThreeWay(field) {
            Picker(field.label, selection: choiceBinding) {
                Text(SourceSettingsCopy.unsetChoice(inherited: Editing.inheritedChoice(current, scope: scope)))
                    .tag(Bool?.none)
                Text(SourceSettingsCopy.on).tag(Bool?.some(true))
                Text(SourceSettingsCopy.off).tag(Bool?.some(false))
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .disabled(disabled)
        } else {
            switch field.kind {
            case "select": selectInput
            case "list": listInput
            default: textInput
            }
        }
    }

    private var selectInput: some View {
        Picker(field.label, selection: textBinding) {
            if !field.required { Text(SourceSettingsCopy.none).tag("") }
            ForEach(field.options, id: \.value) { option in
                Text(option.label).tag(option.value)
            }
        }
        .pickerStyle(.menu)
        .labelsHidden()
        .tint(Theme.accent)
        .disabled(disabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
        .background(Theme.bgSecondary)
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    private var listInput: some View {
        ZStack(alignment: .topLeading) {
            TextEditor(text: textBinding)
                .scaledFont(size: 14, design: .monospaced)
                .foregroundStyle(Theme.textPrimary)
                .scrollContentBackground(.hidden)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .frame(minHeight: 72)
                .disabled(disabled)
                .accessibilityLabel(field.label)
            if case .text("") = shown {
                Text(placeholder)
                    .scaledFont(size: 14)
                    .foregroundStyle(Theme.textMuted)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 8)
                    .allowsHitTesting(false)
            }
        }
        .padding(4)
        .background(Theme.bgSecondary)
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    private var textInput: some View {
        Group {
            if field.kind == "secret" {
                SecureField(placeholder, text: textBinding)
            } else {
                TextField(placeholder, text: textBinding)
                    .keyboardType(field.kind == "number" ? .numbersAndPunctuation : .default)
            }
        }
        .scaledFont(size: 14)
        .foregroundStyle(Theme.textPrimary)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .disabled(disabled)
        .accessibilityLabel(field.label)
        .padding(Theme.Spacing.sm)
        .background(Theme.bgSecondary)
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    /// Where the value comes from, what changing it does, and Undo or Use inherited value.
    private var meta: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: "\(SourceSettingsCopy.status(draft: draft, current: current)) · \(SourceSettingsCopy.change(field))")
                .scaledFont(size: 11)
                .foregroundStyle(draft == nil ? Theme.textMuted : Theme.accent)
                .fixedSize(horizontal: false, vertical: true)
            if Editing.isEditable(field) {
                if draft != nil {
                    metaButton(SourceSettingsCopy.undo) { onDraft(nil) }
                } else if Editing.canReset(field, current: current, scope: scope) {
                    metaButton(SourceSettingsCopy.reset) { onDraft(.unset) }
                }
            }
        }
    }

    private func metaButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .scaledFont(size: 12, weight: .medium)
            .foregroundStyle(Theme.accent)
            .buttonStyle(.plain)
            .disabled(disabled)
    }

    // MARK: - Bindings

    private var shown: SettingInput {
        Editing.shownInput(field, current: current, scope: scope, draft: draft)
    }

    private var placeholder: String {
        SourceSettingsCopy.placeholder(field, current: current, saved: Editing.savedInput(field, current: current, scope: scope))
    }

    private func set(_ input: SettingInput) {
        onDraft(Editing.draft(after: input, field: field, current: current, scope: scope, existing: draft))
    }

    private var textBinding: Binding<String> {
        Binding(
            get: { if case .text(let text) = shown { text } else { "" } },
            set: { set(.text($0)) }
        )
    }

    private var toggleBinding: Binding<Bool> {
        Binding(
            get: { if case .toggle(let on) = shown { on } else { false } },
            set: { set(.toggle($0)) }
        )
    }

    private var choiceBinding: Binding<Bool?> {
        Binding(
            get: { if case .choice(let on) = shown { on } else { nil } },
            set: { set(.choice($0)) }
        )
    }
}

#if DEBUG
@available(iOS 17.0, *)
private struct SourceSettingFieldRowPreview: View {
    let name: String
    var draft: SettingDraft?
    var problem: String?

    var body: some View {
        let settings = PreviewMocks.sourceSettings
        if let field = settings.fields.first(where: { $0.name == name }) {
            SourceSettingFieldRow(
                field: field,
                current: settings.shared[name],
                scope: .shared,
                draft: draft,
                problem: problem,
                disabled: false
            ) { _ in }
                .padding()
                .background(Theme.bgPrimary)
        }
    }
}

@available(iOS 17.0, *)
#Preview("Setting — inherited switch") {
    SourceSettingFieldRowPreview(name: "followLinks")
}

@available(iOS 17.0, *)
#Preview("Setting — byte count") {
    SourceSettingFieldRowPreview(name: "attachmentMaxSizeBytes")
}

@available(iOS 17.0, *)
#Preview("Setting — invalid value") {
    SourceSettingFieldRowPreview(
        name: "attachmentMaxSizeBytes",
        draft: .edit(.text("0")),
        problem: SourceSettingsCopy.problemMin("Largest attachment to read (bytes)", 1)
    )
}
#endif
#endif
