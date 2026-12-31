// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// The "Omnesis settings" section of a source's page: each setting the gateway offers for the source,
/// where its value comes from and what changing it does. Edits stay drafts until Save; only Save and
/// resync reads the source again. `saved` runs after a save that stored something.
struct DesktopSourceSettingsEditorView: View {
    @Bindable var editor: DesktopSourceSettingsEditor
    var disabled = false
    var saved: () async -> Void = {}

    var body: some View {
        let grouped = editor.group
        if let group = grouped.group {
            DesktopSection(title: group.title) {
                SourceFieldGroup {
                    hint(DesktopSourceSettingsEditor.sectionHint)
                    if let note = editor.note { hint(note).accessibilityIdentifier("source-settings-omnesis-note") }
                    let problems = editor.problems
                    ForEach(group.fields) { field in
                        DesktopSourceSettingRow(
                            field: field,
                            current: group.values[field.name],
                            scope: group.scope,
                            draft: editor.drafts[group.scope]?[field.name],
                            problem: problems[group.scope]?[field.name],
                            disabled: disabled || editor.saving
                        ) { editor.edit(group.scope, field.name, $0) }
                    }
                    // An advanced setting with an unsaved edit stays in view, so the toggle that would hide it waits.
                    if grouped.hidden > 0 || editor.showAdvanced,
                       !(editor.view.map { SourceSettingsEditing.advancedDrafted(editor.drafts, settings: $0) } ?? false) {
                        let title = editor.showAdvanced ? SourceSettingsCopy.hideAdvanced : SourceSettingsCopy.showAdvanced(grouped.hidden)
                        Button(title.asButtonTitle) { editor.showAdvanced.toggle() }
                        .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("source-settings-advanced")
                    }
                    if let banner = editor.banner { bannerView(banner) }
                    if editor.hasDrafts { actions }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("source-settings-omnesis")
        } else if let error = editor.loadError {
            DesktopSection(title: "Omnesis settings") {
                Label(SourceSettingsCopy.loadFailed(error), systemImage: "exclamationmark.triangle")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.danger)
                    .accessibilityIdentifier("source-settings-omnesis-error")
                Button("Try Again") { Task { await editor.load() } }
                    .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("source-settings-omnesis-retry")
            }
        }
    }

    private var actions: some View {
        let labels = editor.resyncLabels
        return VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if !labels.isEmpty { hint(SourceSettingsCopy.saveResyncHint(labels)) }
            HStack(spacing: DesktopDesignTokens.Space.small) {
                Button(SourceSettingsCopy.discard.asButtonTitle) { editor.discard() }
                    .accessibilityIdentifier("source-settings-omnesis-discard")
                Spacer()
                if editor.saving { DesktopActivityIndicator().controlSize(.small).accessibilityLabel(SourceSettingsCopy.saving) }
                if !labels.isEmpty {
                    Button(SourceSettingsCopy.saveAndResync.asButtonTitle) { save(resync: true) }
                        .disabled(!editor.canSave).accessibilityIdentifier("source-settings-omnesis-save-resync")
                }
                Button(SourceSettingsCopy.save.asButtonTitle) { save(resync: false) }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(!editor.canSave).accessibilityIdentifier("source-settings-omnesis-save")
            }
        }
        .disabled(disabled || editor.saving)
    }

    private func save(resync: Bool) {
        Task { if await editor.save(resync: resync) { await saved() } }
    }

    private func hint(_ text: String) -> some View {
        Text(text).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func bannerView(_ banner: DesktopSourceSettingsEditor.Banner) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
            switch banner {
            case .info(let text, let notice):
                Label(text, systemImage: "checkmark.circle").foregroundStyle(DesktopTheme.secondary)
                if let notice {
                    Label(notice, systemImage: "info.circle").foregroundStyle(DesktopTheme.secondary)
                        .accessibilityIdentifier("source-settings-omnesis-notice")
                }
            case .error(let text):
                Label(text, systemImage: "exclamationmark.triangle").foregroundStyle(DesktopTheme.danger)
            }
        }
        .font(DesktopDesignTokens.Typography.secondary)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("source-settings-omnesis-banner")
    }
}

/// One setting: its input by kind, its help, where its value comes from and what changing it does, and a
/// way back to the inherited value when it has one of its own. `draft` is the unsaved edit; `problem`,
/// what is wrong with it.
struct DesktopSourceSettingRow: View {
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
                Toggle(field.label, isOn: toggleBinding).toggleStyle(.switch).disabled(disabled)
                    .font(DesktopDesignTokens.Typography.secondary.weight(.medium))
            } else {
                Text(field.label).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                if Editing.isEditable(field) {
                    input
                } else {
                    Text(SourceSettingsCopy.readOnlyValue(current)).font(DesktopDesignTokens.Typography.body)
                        .textSelection(.enabled)
                }
            }
            if let size = Editing.byteSizeHint(field, input: shown) {
                Text(size).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }
            if let problem {
                Label(problem, systemImage: "exclamationmark.circle").font(DesktopDesignTokens.Typography.metadata)
                    .foregroundStyle(DesktopTheme.danger).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("source-setting-problem-\(field.name)")
            }
            if let help = field.help, !help.isEmpty {
                Text(help).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            meta
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("source-setting-\(field.name)")
    }

    @ViewBuilder private var input: some View {
        if Editing.isThreeWay(field) {
            Picker(field.label, selection: choiceBinding) {
                Text(SourceSettingsCopy.unsetChoice(inherited: Editing.inheritedChoice(current, scope: scope))).tag(Bool?.none)
                Text(SourceSettingsCopy.on).tag(Bool?.some(true))
                Text(SourceSettingsCopy.off).tag(Bool?.some(false))
            }
            .pickerStyle(.segmented).labelsHidden().fixedSize().disabled(disabled)
        } else {
            switch field.kind {
            case "select":
                Picker(field.label, selection: textBinding) {
                    if !field.required { Text(SourceSettingsCopy.none).tag("") }
                    ForEach(field.options, id: \.value) { option in Text(option.label).tag(option.value) }
                }
                .labelsHidden().fixedSize().disabled(disabled)
            case "list":
                TextEditor(text: textBinding).font(.system(size: 13, design: .monospaced))
                    .frame(minHeight: 64).desktopTextArea(invalid: problem != nil)
                    .accessibilityLabel(field.label).disabled(disabled)
                    .accessibilityIdentifier("source-setting-input-\(field.name)")
            case "secret":
                SecureField(placeholder, text: textBinding).desktopField(invalid: problem != nil)
                    .accessibilityLabel(field.label).disabled(disabled)
                    .accessibilityIdentifier("source-setting-input-\(field.name)")
            default:
                TextField(placeholder, text: textBinding).desktopField(invalid: problem != nil, short: field.takesShortValue)
                    .accessibilityLabel(field.label).disabled(disabled)
                    .accessibilityIdentifier("source-setting-input-\(field.name)")
            }
        }
    }

    /// Where the value comes from, what changing it does, and Undo or Use inherited value.
    private var meta: some View {
        HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.small) {
            Text(verbatim: "\(SourceSettingsCopy.status(draft: draft, current: current)) · \(SourceSettingsCopy.change(field))")
                .font(DesktopDesignTokens.Typography.caption)
                .foregroundStyle(draft == nil ? DesktopTheme.tertiary : DesktopTheme.accent)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("source-setting-status-\(field.name)")
            if Editing.isEditable(field) {
                if draft != nil {
                    Button(SourceSettingsCopy.undo.asButtonTitle) { onDraft(nil) }.desktopTextLink().disabled(disabled)
                        .font(DesktopDesignTokens.Typography.caption)
                } else if Editing.canReset(field, current: current, scope: scope) {
                    Button(SourceSettingsCopy.reset.asButtonTitle) { onDraft(.unset) }.desktopTextLink().disabled(disabled)
                        .font(DesktopDesignTokens.Typography.caption)
                        .accessibilityIdentifier("source-setting-reset-\(field.name)")
                }
            }
        }
    }

    // MARK: - Bindings

    private var shown: SettingInput {
        Editing.shownInput(field, current: current, scope: scope, draft: draft)
    }

    private var placeholder: String {
        // The sentence for a value nobody set is longer than a short field; the line below says where the value comes from.
        if field.takesShortValue, field.placeholder == nil { return "Not set" }
        return SourceSettingsCopy.placeholder(field, current: current, saved: Editing.savedInput(field, current: current, scope: scope))
    }

    private func set(_ input: SettingInput) {
        onDraft(Editing.draft(after: input, field: field, current: current, scope: scope, existing: draft))
    }

    private var textBinding: Binding<String> {
        Binding(get: { if case .text(let text) = shown { text } else { "" } }, set: { set(.text($0)) })
    }

    private var toggleBinding: Binding<Bool> {
        Binding(get: { if case .toggle(let on) = shown { on } else { false } }, set: { set(.toggle($0)) })
    }

    private var choiceBinding: Binding<Bool?> {
        Binding(get: { if case .choice(let on) = shown { on } else { nil } }, set: { set(.choice($0)) })
    }
}
