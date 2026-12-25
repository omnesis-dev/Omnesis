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
    @Environment(\.openURL) private var openURL

    init(
        ask: CredentialsAsk,
        isSaving: Bool,
        problem: String?,
        startingAt page: Int = -1,
        onSubmit: @escaping ([String: String]) -> Void
    ) {
        self.ask = ask
        self.isSaving = isSaving
        self.problem = problem
        self.onSubmit = onSubmit
        _page = State(initialValue: page)
        _values = State(initialValue: Dictionary(
            ask.spec.fields.map { ($0.name, $0.defaultValue ?? "") }, uniquingKeysWith: { first, _ in first }
        ))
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
        SignInStepHeading(title: step.title, instructions: step.body)
        if let address = step.url, SignInAddress.isWebPage(address), let url = URL(string: address) {
            Button(AddSourceCopy.credsOpenPage) { openURL(url) }.buttonStyle(GroupedSecondaryButtonStyle())
        }
        Button(AddSourceCopy.proceed) { page += 1 }.buttonStyle(GroupedConfirmButtonStyle())
        backButton
    }

    @ViewBuilder
    private var form: some View {
        SignInStepHeading(
            title: AddSourceCopy.credsPasteTitle,
            instructions: ask.isAccount ? AddSourceCopy.credsCollectOnly : AddSourceCopy.credsSavedOn(ask.deviceName)
        )
        AddSourceGroup(ask.spec.fields) { field in
            VStack(alignment: .leading, spacing: 6) {
                AddSourceTextInput(
                    label: field.label,
                    placeholder: field.placeholder ?? "",
                    isSecret: field.secret == true,
                    text: Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 })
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
        onSubmit(values.mapValues(\.trimmed))
    }
}
#endif
