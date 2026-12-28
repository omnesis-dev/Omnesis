// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Walks through getting a provider's credentials, then takes them.
struct CredentialsWizardView: View {
    let ask: CredentialsAsk
    let isSaving: Bool
    let problem: String?
    let onSubmit: ([String: String]) -> Void
    /// The step shown; one past the last is the form.
    @State private var page: Int
    @State private var values: [String: String]
    @State private var problems: [String: String] = [:]
    @State private var showsWhy = false
    @State private var sawSteps = false
    @Environment(\.openURL) private var openURL

    init(
        ask: CredentialsAsk,
        isSaving: Bool,
        problem: String?,
        startingAt page: Int? = nil,
        onSubmit: @escaping ([String: String]) -> Void
    ) {
        self.ask = ask
        self.isSaving = isSaving
        self.problem = problem
        self.onSubmit = onSubmit
        _page = State(initialValue: page ?? (ask.opensOnFields ? ask.spec.wizard.steps.count : -1))
        _values = State(initialValue: ask.spec.defaults)
    }

    private var steps: [SourceCredentialsSpec.Step] {
        ask.spec.wizard.steps
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
            if page < 0 {
                AddSourceQuestion(text: AddSourceCopy.credsTitle(ask.providerName))
                introduction
            } else if page < steps.count {
                step(steps[page])
            } else {
                form
            }
        }
    }

    @ViewBuilder
    private var introduction: some View {
        MarkdownView(text: ask.spec.wizard.intro, bodySize: 15)
        if let minutes = ask.spec.wizard.estMinutes {
            AddSourceLead(text: AddSourceCopy.credsMinutes(String(minutes)))
        }
        if !steps.isEmpty {
            Button(AddSourceCopy.credsStart) { page = 0 }.buttonStyle(GroupedConfirmButtonStyle())
        }
        AddSourceGroup([true, false].filter { $0 || !ask.spec.wizard.why.isEmpty }, id: \.self) { isCredentials in
            if isCredentials {
                AddSourceOptionRow(title: AddSourceCopy.credsHave, systemImage: nil) { page = steps.count }
            } else {
                AddSourceFold(title: AddSourceCopy.credsWhy, isOpen: $showsWhy) {
                    MarkdownView(text: ask.spec.wizard.why, bodySize: 14)
                }
                .padding(.vertical, -6)
            }
        }
    }

    @ViewBuilder
    private func step(_ step: SourceCredentialsSpec.Step) -> some View {
        Text(AddSourceCopy.credsStep(String(page + 1), String(steps.count)))
            .font(.footnote)
            .foregroundStyle(Theme.textSecondary)
        SignInStepHeading(title: step.title, instructions: nil)
        // The instructions are about this page, so it comes before them.
        if let address = step.url, SignInAddress.isWebPage(address), let url = URL(string: address) {
            Button(AddSourceCopy.credsOpenPage) { openURL(url) }.buttonStyle(GroupedSecondaryButtonStyle())
        }
        if let field = ask.spec.choice(on: step) {
            AddSourceGroup([field]) { field in
                CredentialsChoiceMenu(label: field.label, options: field.options, value: value(of: field))
            }
        }
        ForEach(Array(SourceCredentialsSpec.parts(of: ask.spec.text(of: step, with: values)).enumerated()), id: \.offset) { _, part in
            switch part {
            case .prose(let text):
                MarkdownView(text: text, bodySize: 15, copyValues: true, copyFont: .systemFont(ofSize: 15))
            case .values(let values):
                AddSourceGroup(values, id: \.self) { CopyableValueRow(value: $0) }
            }
        }
        Button(AddSourceCopy.proceed) {
            page += 1
            sawSteps = sawSteps || page == steps.count
        }
        .buttonStyle(GroupedConfirmButtonStyle())
        backButton
    }

    @ViewBuilder
    private var form: some View {
        SignInStepHeading(
            title: AddSourceCopy.credsPasteTitle,
            instructions: ask.isAccount ? AddSourceCopy.credsCollectOnly : AddSourceCopy.credsSavedOn(ask.deviceName)
        )
        AddSourceGroup(ask.spec.shownFields) { field in
            VStack(alignment: .leading, spacing: 6) {
                AddSourceTextInput(
                    label: field.label,
                    placeholder: field.placeholder ?? "",
                    isSecret: field.secret == true,
                    text: value(of: field)
                )
                if let problem = problems[field.name] { AddSourceProblem(text: problem) }
            }
        }
        if let problem { AddSourceNote(tone: .danger, text: problem) }
        Button(isSaving ? AddSourceCopy.credsSaving : saveLabel, action: submit)
            .buttonStyle(GroupedConfirmButtonStyle())
            .disabled(isSaving)
        backButton
    }

    private func value(of field: SourceCredentialsSpec.Field) -> Binding<String> {
        Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 })
    }

    private var saveLabel: String {
        ask.isAccount ? AddSourceCopy.proceed : AddSourceCopy.credsSave
    }

    private var backButton: some View {
        Button(AddSourceCopy.back) { page -= 1 }
            .frame(maxWidth: .infinity, minHeight: 44)
            .tint(Theme.accent)
            .disabled(isSaving)
    }

    private func submit() {
        problems = ask.spec.problems(in: values)
        guard problems.isEmpty else { return }
        onSubmit(ask.spec.answers(from: values, sawSteps: sawSteps))
    }
}

/// A value to paste elsewhere. The whole row copies it.
private struct CopyableValueRow: View {
    let value: String
    @State private var copies = 0
    @State private var isCopied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = value
            isCopied = true
            copies += 1
            UIAccessibility.post(notification: .announcement, argument: AddSourceCopy.copied)
        } label: {
            HStack(spacing: Theme.Spacing.md) {
                Text(value)
                    .font(.subheadline.monospaced())
                    .foregroundStyle(Theme.textPrimary)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Image(systemName: isCopied ? "checkmark" : "square.on.square")
                    .foregroundStyle(isCopied ? Theme.success : Theme.accent)
                    .frame(width: 24)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(value)
        .accessibilityHint(AddSourceCopy.copyValue)
        .task(id: copies) {
            guard isCopied else { return }
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled {
                isCopied = false
            }
        }
    }
}

/// One of a few values, such as an address, under its name so a long one has the whole width.
private struct CredentialsChoiceMenu: View {
    let label: String
    let options: [SourceFormField.Option]
    @Binding var value: String

    private var chosen: String {
        options.first { $0.value == value }?.label ?? value
    }

    var body: some View {
        Menu {
            Picker(label, selection: $value) {
                ForEach(options, id: \.self) { Text($0.label).tag($0.value) }
            }
        } label: {
            HStack(spacing: Theme.Spacing.sm) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(label)
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                    Text(chosen)
                        .font(.body)
                        .foregroundStyle(Theme.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
            }
            .contentShape(Rectangle())
        }
        .accessibilityLabel(label)
        .accessibilityValue(chosen)
    }
}
#endif
