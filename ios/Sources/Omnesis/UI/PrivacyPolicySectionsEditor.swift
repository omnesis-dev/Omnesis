// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A policy a part at a time: the kinds of information with what may leave of each, then the sections written in words.
@available(iOS 17.0, *)
struct PrivacyPolicySectionsForm<Header: View, Footer: View>: View {
    let model: PrivacyPolicyModel
    let policy: PrivacyPolicySections
    @ViewBuilder var header: () -> Header
    @ViewBuilder var footer: () -> Footer

    var body: some View {
        Form {
            header()
            if !policy.credentialsAgree { disagreement }
            Section {
                ForEach(policy.rows ?? []) { row in
                    NavigationLink {
                        PrivacyPolicyRulePage(model: model, label: row.label)
                    } label: {
                        GroupedRow(title: row.label, caption: row.answers.joined(separator: "\n"))
                    }
                    .accessibilityIdentifier("policy.rule.\(row.label)")
                }
            } header: {
                GroupHeading(String(localized: "What may leave"))
            }
            .groupedRows()
            writtenRules
            footer()
        }
        .groupedPage()
    }

    private var disagreement: some View {
        let aligned = policy.settingCredentialApproval(policy.asksForCredentials)
        return Section {
            GroupedRow(
                title: PrivacyPolicyCredentialWording.disagree,
                caption: PrivacyPolicyCredentialWording.standing(asks: policy.asksForCredentials),
                symbol: "exclamationmark.triangle.fill",
                symbolColor: Theme.warning
            )
            if let aligned {
                GroupedActionRow(title: String(localized: "Make them agree")) { model.edit(aligned) }
            } else {
                GroupedRow(title: PrivacyPolicyCredentialWording.cannotAlign)
            }
        }
        .groupedRows()
    }

    @ViewBuilder
    private var writtenRules: some View {
        let written = policy.writtenRules
        if !written.isEmpty {
            Section {
                ForEach(written, id: \.section.id) { section, title in
                    NavigationLink {
                        PrivacyPolicySectionPage(model: model, section: section, title: title)
                    } label: {
                        GroupedRow(title: title, caption: section.preview.isEmpty ? nil : section.preview).lineLimit(2)
                    }
                    .accessibilityIdentifier("policy.section.\(title)")
                }
            } header: {
                GroupHeading(String(localized: "Written rules"))
            }
            .groupedRows()
        }
    }
}

/// What may leave of one kind of information.
@available(iOS 17.0, *)
struct PrivacyPolicyRulePage: View {
    let model: PrivacyPolicyModel
    let label: String

    @Environment(\.dismiss) private var dismiss
    /// Whether to ask about credentials from now on, and the policy that says so, waiting for the owner's answer.
    @State private var question: Question?
    @State private var cannotAlign = false

    private struct Question {
        let asks: Bool
        let policy: String
    }

    var body: some View {
        let policy = PrivacyPolicySections(model.editedText)
        let row = policy.rows?.first { $0.label == label }
        Form {
            if let row {
                Section {
                    PageHeader(
                        title: label,
                        detail: row.isCredentials
                            ? PrivacyPolicyCredentialWording.standing(asks: policy.asksForCredentials) : nil
                    )
                }
                if cannotAlign {
                    Section { AccessProblemRow(text: PrivacyPolicyCredentialWording.cannotAlign) }.groupedRows()
                }
                ForEach(PrivacyPolicySections.Column.allCases) { column in choices(policy, row, column) }
            }
        }
        .groupedPage()
        .navigationBarTitleDisplayMode(.inline)
        // The policy was read again and no longer has this rule.
        .onChange(of: row == nil) { _, gone in if gone { dismiss() } }
        .alert(
            question.map { PrivacyPolicyCredentialWording.question(asks: $0.asks) } ?? "",
            isPresented: Binding(get: { question != nil }, set: { if !$0 { question = nil } }),
            presenting: question
        ) { question in
            Button(String(localized: "Cancel"), role: .cancel) {}
            Button(PrivacyPolicyCredentialWording.action(asks: question.asks)) { model.edit(question.policy) }
        } message: { question in
            Text([PrivacyPolicyCredentialWording.consequence(asks: question.asks), PrivacyPolicyCredentialWording.together]
                .joined(separator: " "))
        }
    }

    private func choices(
        _ policy: PrivacyPolicySections,
        _ row: PrivacyPolicySections.Row,
        _ column: PrivacyPolicySections.Column
    )
        -> some View {
        Section {
            ForEach(policy.choices(for: row, column)) { decision in
                GroupedChoiceRow(title: decision.title, caption: decision.note, selected: row[column] == decision) {
                    choose(policy, row, column, decision)
                }
                .accessibilityIdentifier("policy.\(column.rawValue).\(decision.rawValue)")
            }
        } header: {
            GroupHeading(column.title)
        } footer: {
            Text(column.note)
        }
        .groupedRows()
    }

    private func choose(
        _ policy: PrivacyPolicySections,
        _ row: PrivacyPolicySections.Row,
        _ column: PrivacyPolicySections.Column,
        _ decision: PrivacyPolicySections.Decision
    ) {
        cannotAlign = false
        guard row[column] != decision else { return }
        if row.isCredentials, column == .exact {
            let asks = decision == .approve
            let together = policy.settingCredentialApproval(asks)
            question = together.map { Question(asks: asks, policy: $0) }
            cannotAlign = together == nil
        } else if let next = policy.setting(row.label, column, to: decision) {
            model.edit(next)
        }
    }
}

/// The words of one section. Done keeps them in the draft; Cancel leaves the section as it was.
@available(iOS 17.0, *)
struct PrivacyPolicySectionPage: View {
    let model: PrivacyPolicyModel
    let title: String

    @Environment(\.dismiss) private var dismiss
    /// The section as it was opened, which is what the typed words take the place of.
    @State private var section: PrivacyPolicySections.Section
    @State private var typed: String
    @State private var question: PrivacyPolicySections.Edit?
    @State private var moved = false

    init(model: PrivacyPolicyModel, section: PrivacyPolicySections.Section, title: String) {
        self.model = model
        self.title = title
        _section = State(initialValue: section)
        _typed = State(initialValue: section.body)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if moved {
                GatewaySettingsNote(
                    text: String(localized: """
                    The policy changed while this section was open. Copy your text, close the section and open it again.
                    """),
                    symbol: "exclamationmark.triangle.fill",
                    tint: Theme.warning
                )
            } else if let note = section.credentialNote {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, Theme.Spacing.lg)
            }
            PrivacyPolicyTextField(text: $typed, label: title, identifier: "policy.section.text")
        }
        .padding(.horizontal, Theme.Spacing.lg)
        .padding(.vertical, Theme.Spacing.sm)
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(String(localized: "Cancel")) { dismiss() }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(String(localized: "Done"), action: finish)
            }
        }
        .alert(
            question?.asks.map(PrivacyPolicyCredentialWording.question) ?? "",
            isPresented: Binding(get: { question != nil }, set: { if !$0 { question = nil } }),
            presenting: question
        ) { edit in
            Button(String(localized: "Keep editing"), role: .cancel) {}
            Button(PrivacyPolicyCredentialWording.action(asks: edit.asks == true)) { keep(edit.together ?? edit.text) }
        } message: { edit in
            Text([
                PrivacyPolicyCredentialWording.lineChange(asks: edit.asks == true),
                PrivacyPolicyCredentialWording.consequence(asks: edit.asks == true),
                edit.together == nil ? "" : PrivacyPolicyCredentialWording.together,
            ].joined(separator: " "))
        }
    }

    private func finish() {
        guard !typed.isIdentical(to: section.body) else { return dismiss() }
        guard let edit = PrivacyPolicySections.edit(model.editedText, section, typed: typed) else {
            moved = true
            return
        }
        if edit.asks == nil { keep(edit.text) } else { question = edit }
    }

    private func keep(_ text: String) {
        model.edit(text)
        dismiss()
    }
}

/// The field a policy's words are written in.
@available(iOS 17.0, *)
struct PrivacyPolicyTextField: View {
    @Binding var text: String
    let label: String
    let identifier: String

    var body: some View {
        TextEditor(text: $text)
            .scaledFont(size: 14, design: .monospaced)
            .foregroundStyle(Theme.textPrimary)
            .scrollContentBackground(.hidden)
            // The text view keeps 5 points to itself on either side.
            .padding(.horizontal, Theme.Spacing.lg - 5)
            .padding(.vertical, Theme.Spacing.sm)
            .groupedCard()
            .accessibilityLabel(label)
            .accessibilityIdentifier(identifier)
    }
}

#if DEBUG
#Preview("Policy rule") {
    NavigationStack { PrivacyPolicyRulePage(model: PreviewMocks.privacyPolicyGuarded(), label: "Health") }
        .omnesisColorScheme()
}

#Preview("Policy rule — passwords and codes") {
    NavigationStack { PreviewMocks.privacyPolicyCredentialsRule() }.omnesisColorScheme()
}

#Preview("Policy section") {
    NavigationStack { PreviewMocks.privacyPolicySectionPage("Always requires approval") }.omnesisColorScheme()
}
#endif
#endif
