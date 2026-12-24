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
            control
            if let size = Editing.byteSizeHint(field, input: shown) { caption(size) }
            if let problem {
                Label(problem, systemImage: "exclamationmark.circle.fill")
                    .font(.footnote)
                    .foregroundStyle(Theme.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let help = field.help, !help.isEmpty { caption(help) }
            if let meta { caption(meta, color: draft == nil ? Theme.textSecondary : Theme.accent) }
            if Editing.isEditable(field) {
                if draft != nil {
                    metaButton(SourceSettingsCopy.undo) { onDraft(nil) }
                } else if Editing.canReset(field, current: current, scope: scope) {
                    metaButton(SourceSettingsCopy.reset) { onDraft(.unset) }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .hairlineFromEdge()
    }

    private func caption(_ text: String, color: Color = Theme.textSecondary) -> some View {
        Text(text).font(.footnote).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
    }

    /// The setting's name over a value typed in full, in the quieter of the two.
    private var fieldName: some View {
        Text(field.label).font(.footnote).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private var control: some View {
        if !Editing.isEditable(field) {
            fieldName
            Text(SourceSettingsCopy.readOnlyValue(current)).foregroundStyle(Theme.textPrimary).textSelection(.enabled)
        } else if Editing.isThreeWay(field) {
            menu {
                Picker(field.label, selection: choiceBinding) {
                    Text(SourceSettingsCopy.unsetChoice(inherited: Editing.inheritedChoice(current, scope: scope)))
                        .tag(Bool?.none)
                    Text(SourceSettingsCopy.on).tag(Bool?.some(true))
                    Text(SourceSettingsCopy.off).tag(Bool?.some(false))
                }
            }
        } else {
            switch field.kind {
            case "boolean":
                Toggle(field.label, isOn: toggleBinding).tint(Theme.accent).disabled(disabled)
            case "select":
                menu {
                    Picker(field.label, selection: textBinding) {
                        if !field.required { Text(SourceSettingsCopy.none).tag("") }
                        ForEach(field.options, id: \.value) { Text($0.label).tag($0.value) }
                    }
                }
            default: textInput
            }
        }
    }

    /// The setting's name with its choices behind the value, in a form or outside one.
    private func menu(@ViewBuilder _ picker: () -> some View) -> some View {
        LabeledContent {
            picker().pickerStyle(.menu).labelsHidden().tint(Theme.textSecondary)
        } label: {
            Text(field.label).foregroundStyle(Theme.textPrimary)
        }
        .disabled(disabled)
    }

    @ViewBuilder
    private var textInput: some View {
        fieldName
        Group {
            switch field.kind {
            case "secret": SecureField(placeholder, text: textBinding)
            // One item a line, so Return starts the next one.
            case "list": TextField(placeholder, text: textBinding, axis: .vertical).lineLimit(2 ... 8)
            case "number": TextField(placeholder, text: textBinding).keyboardType(.numbersAndPunctuation)
            default: TextField(placeholder, text: textBinding)
            }
        }
        .foregroundStyle(Theme.textPrimary)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .disabled(disabled)
        .accessibilityLabel(field.label)
    }

    /// Said only where it tells the owner something: a value that comes from elsewhere, one that cannot be changed
    /// here, and what an unsaved edit will do.
    private var meta: String? {
        if draft != nil {
            return "\(SourceSettingsCopy.status(draft: draft, current: current)) · \(SourceSettingsCopy.change(field))"
        }
        if !Editing.isEditable(field) { return SourceSettingsCopy.change(field) }
        let inherited = ["type", "all-sources", "retention"].contains(current?.origin ?? "default")
        return inherited ? SourceSettingsCopy.status(draft: nil, current: current) : nil
    }

    private func metaButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .font(.subheadline)
            .foregroundStyle(Theme.accent)
            // Reaches the size of a tap target without making the row taller, so its space above and below stays the same.
            .contentShape(Rectangle().inset(by: -12))
            .buttonStyle(.borderless)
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
