// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The corner of the boxes in a step, matching the groups of a grouped page.
enum AddSourceShape {
    static let corner: CGFloat = 26
}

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
        .padding(Theme.Spacing.lg)
        .background(tone.color.opacity(0.1), in: RoundedRectangle(cornerRadius: AddSourceShape.corner))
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

/// Rows on the raised surface, with hairlines between them that start and end where the text does.
struct AddSourceGroup<Data: RandomAccessCollection, ID: Hashable, Row: View>: View {
    var title: String?
    let rows: Data
    let id: KeyPath<Data.Element, ID>
    @ViewBuilder let row: (Data.Element) -> Row

    init(_ rows: Data, id: KeyPath<Data.Element, ID>, title: String? = nil, @ViewBuilder row: @escaping (Data.Element) -> Row) {
        self.rows = rows
        self.id = id
        self.title = title
        self.row = row
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if let title {
                Text(title)
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, Theme.Spacing.lg)
                    .accessibilityAddTraits(.isHeader)
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.offset) { index, element in
                    if index > 0 { Divider().overlay(Theme.border).padding(.horizontal, Theme.Spacing.lg) }
                    row(element)
                        .padding(.horizontal, Theme.Spacing.lg)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, minHeight: Theme.tapTarget, alignment: .leading)
                        .id(element[keyPath: id])
                }
            }
            .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: AddSourceShape.corner))
        }
    }
}

extension AddSourceGroup where Data.Element: Identifiable, ID == Data.Element.ID {
    init(_ rows: Data, title: String? = nil, @ViewBuilder row: @escaping (Data.Element) -> Row) {
        self.init(rows, id: \.id, title: title, row: row)
    }
}

/// One option to go on with, in a group.
struct AddSourceOptionRow: View {
    let title: String
    var systemImage: String? = "desktopcomputer"
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.md) {
                GroupedRow(title: title, symbol: systemImage)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.textMuted)
                    .accessibilityHidden(true)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// A line that folds the rarer part of a step under it.
struct AddSourceFold<Content: View>: View {
    let title: String
    @Binding var isOpen: Bool
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            Button { withAnimation(.snappy(duration: 0.2)) { isOpen.toggle() } } label: {
                HStack {
                    Text(title).foregroundStyle(Theme.accent).multilineTextAlignment(.leading)
                    Spacer(minLength: Theme.Spacing.sm)
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.textMuted)
                        .rotationEffect(.degrees(isOpen ? 180 : 0))
                        .accessibilityHidden(true)
                }
                .frame(minHeight: Theme.tapTarget)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(isOpen ? String(localized: "Expanded") : String(localized: "Collapsed"))
            if isOpen { content() }
        }
    }
}

/// One value a source asks for, in a form or in a sign-in.
struct SourceFormFieldRow: View {
    let field: SourceFormField
    @Binding var value: String
    var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if field.options.isEmpty {
                AddSourceTextInput(
                    label: field.required ? "\(field.label) *" : field.label,
                    placeholder: field.placeholder ?? "",
                    isSecret: field.type == "secret",
                    text: $value
                )
            } else {
                optionMenu
            }
            if let problem { AddSourceProblem(text: problem) }
            if let hint = field.hint {
                MarkdownView(text: hint, bodySize: 13, bodyColor: Theme.textSecondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var optionMenu: some View {
        LabeledContent {
            Picker(field.label, selection: $value) {
                if !field.options.contains(where: { $0.value == value }) {
                    Text(field.placeholder ?? AddSourceCopy.chooseOne).tag(value)
                }
                ForEach(field.options, id: \.self) { Text($0.label).tag($0.value) }
            }
            .pickerStyle(.menu)
            .labelsHidden()
            .tint(Theme.textSecondary)
        } label: {
            Text(field.required ? "\(field.label) *" : field.label).foregroundStyle(Theme.textPrimary)
        }
    }
}

/// Something typed exactly, such as a code, a path or a key, under its name.
struct AddSourceTextInput: View {
    let label: String
    let placeholder: String
    var isSecret = false
    @Binding var text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.footnote)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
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
            .frame(minHeight: 28)
            .accessibilityLabel(label)
        }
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
