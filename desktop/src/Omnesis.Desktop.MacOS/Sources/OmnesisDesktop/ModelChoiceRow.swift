// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// One model of a kind of work's page. A private model says whether it is on the library's computer, and one that is
/// there and unused can be deleted.
struct DesktopModelChoiceRow: View {
    let choice: DesktopModelChoice
    let role: String
    /// Under "Recently used", where rows of several services stand together.
    let shortcut: Bool
    let selected: Bool
    let applying: String?
    let model: DesktopAISettingsModel
    let choose: () -> Void
    let delete: () -> Void

    private var notes: [String] {
        [
            shortcut ? choice.provider : nil,
            choice.typical ? nil : "Not typically used for this",
            choice.download.map { $0 > 0 ? "\(DesktopLocalModelSetup.bytes($0)) to download" : "Not downloaded yet" },
            deletable ? "Downloaded" : nil,
        ].compactMap(\.self)
    }

    private var deletable: Bool {
        choice.apply.catalogId != nil && choice.onHost && choice.download == nil && !selected
    }

    var body: some View {
        HStack(spacing: 0) {
            Button { if !selected { choose() } } label: { label }
                .buttonStyle(.plain)
                .disabled(applying != nil)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier((shortcut ? "model-recent-" : "model-choice-") + role + "-" + choice.id)
            if deletable, !shortcut {
                Menu {
                    Button("Delete Download…", role: .destructive, action: delete)
                } label: { DesktopMoreIcon().font(.system(size: 14)) }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .disabled(applying != nil)
                    .padding(.trailing, DesktopDesignTokens.Space.medium)
                    .accessibilityLabel("More actions for \(choice.model)")
                    .accessibilityIdentifier("model-actions-" + choice.id)
            }
        }
    }

    private var label: some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            if shortcut {
                DesktopProviderMark(
                    brandId: choice.brandId, symbol: choice.onHost ? "desktopcomputer" : "sparkles", size: 22, context: model.context
                )
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(choice.model.isEmpty ? choice.title : choice.model)
                    .font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                ForEach(notes, id: \.self) { note in
                    Text(note).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                }
            }
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            if shortcut, choice.confidential { DesktopPrivateMark() }
            if !shortcut, choice.recommended {
                Text("Recommended").font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.accent)
            }
            if applying == choice.id { DesktopActivityIndicator().controlSize(.small) }
            else if selected {
                Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).foregroundStyle(DesktopTheme.accent)
                    .accessibilityLabel("In use")
            } else {
                Image(systemName: choice.download == nil ? "chevron.right" : "arrow.down.circle")
                    .font(.system(size: choice.download == nil ? 11 : 14, weight: .semibold)).foregroundStyle(DesktopTheme.decorative)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
        .contentShape(Rectangle())
    }
}

/// The name of a model, typed by the person because its server doesn’t list any.
struct DesktopModelNameField: View {
    let role: String
    let applying: Bool
    let use: (String) -> Void
    @State private var name = ""

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack(alignment: .bottom, spacing: DesktopDesignTokens.Space.small) {
                DesktopLabeledField(label: "Model name", text: $name, placeholder: "", identifier: "model-typed-" + role)
                    .onSubmit { if !blank { use(name) } }
                Button("Use") { use(name) }
                    .buttonStyle(DesktopButtonStyle())
                    .disabled(blank || applying)
                    .accessibilityIdentifier("model-typed-use-" + role)
            }
            Text("This server doesn’t list its models. Type the name it gives the one to use.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var blank: Bool {
        name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}
