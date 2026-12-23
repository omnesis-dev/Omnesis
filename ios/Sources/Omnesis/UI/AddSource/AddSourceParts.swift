// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A short message in a tinted box, with an optional title above it.
struct AddSourceNote: View {
    enum Tone {
        case info, success, warning, danger

        var color: Color {
            switch self {
            case .info: Theme.accent
            case .success: Theme.success
            case .warning: Theme.warning
            case .danger: Theme.danger
            }
        }

        var symbol: String {
            switch self {
            case .info: "info.circle.fill"
            case .success: "checkmark.circle.fill"
            case .warning: "exclamationmark.triangle.fill"
            case .danger: "exclamationmark.circle.fill"
            }
        }
    }

    let tone: Tone
    var title: String?
    var text: String?
    var details: [String] = []

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.sm) {
            Image(systemName: tone.symbol)
                .foregroundStyle(tone.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                if let title {
                    Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                }
                if let text {
                    Text(text)
                        .font(.subheadline)
                        .foregroundStyle(title == nil ? Theme.textPrimary : Theme.textSecondary)
                }
                ForEach(details, id: \.self) { detail in
                    Text(detail).font(.footnote).foregroundStyle(Theme.textSecondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Theme.Spacing.md)
        .background(tone.color.opacity(0.1), in: RoundedRectangle(cornerRadius: Theme.Radius.large))
        .accessibilityElement(children: .combine)
    }
}

/// Something is being done, and what.
struct AddSourceWorking: View {
    let text: String

    var body: some View {
        HStack(spacing: Theme.Spacing.md) {
            ProgressView()
            Text(text)
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// Explains a choice above its options.
struct AddSourceLead: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One option to go on with.
struct AddSourceOptionRow: View {
    let title: String
    var systemImage = "desktopcomputer"
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.md) {
                Image(systemName: systemImage)
                    .foregroundStyle(Theme.accent)
                    .frame(width: 24)
                    .accessibilityHidden(true)
                Text(title)
                    .font(.body)
                    .foregroundStyle(Theme.textPrimary)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: Theme.Spacing.sm)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.textMuted)
                    .accessibilityHidden(true)
            }
            .padding(Theme.Spacing.md)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.large))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// One value a source asks for, in a form or in a sign-in.
struct SourceFormFieldRow: View {
    let field: SourceFormField
    @Binding var value: String
    var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(field.required ? "\(field.label) *" : field.label)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.textPrimary)
            if field.options.isEmpty {
                AddSourceTextInput(
                    label: field.label, placeholder: field.placeholder ?? "", isSecret: field.type == "secret", text: $value
                )
            } else {
                optionMenu
            }
            if let problem { AddSourceProblem(text: problem) }
            if let hint = field.hint {
                MarkdownView(text: hint, bodySize: 13)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var optionMenu: some View {
        Menu {
            Picker(field.label, selection: $value) {
                ForEach(field.options, id: \.self) { Text($0.label).tag($0.value) }
            }
        } label: {
            HStack {
                let chosen = field.options.first { $0.value == value }
                Text(chosen?.label ?? field.placeholder ?? AddSourceCopy.chooseOne)
                    .foregroundStyle(chosen == nil ? Theme.textMuted : Theme.textPrimary)
                Spacer()
                Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(Theme.textMuted)
            }
            .font(.body)
            .padding(Theme.Spacing.md)
            .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.medium))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1))
        }
        .accessibilityLabel(field.label)
    }
}

/// A text box for something typed exactly: a code, a path, a key.
struct AddSourceTextInput: View {
    let label: String
    let placeholder: String
    var isSecret = false
    @Binding var text: String

    var body: some View {
        Group {
            if isSecret {
                SecureField(placeholder, text: $text)
            } else {
                TextField(placeholder, text: $text)
            }
        }
        .font(.body)
        .foregroundStyle(Theme.textPrimary)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .padding(Theme.Spacing.md)
        .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.medium))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1))
        .accessibilityLabel(label)
    }
}

/// What is wrong with the value above it.
struct AddSourceProblem: View {
    let text: String

    var body: some View {
        Label(text, systemImage: "exclamationmark.circle.fill")
            .font(.footnote)
            .foregroundStyle(Theme.danger)
            .fixedSize(horizontal: false, vertical: true)
    }
}
#endif
