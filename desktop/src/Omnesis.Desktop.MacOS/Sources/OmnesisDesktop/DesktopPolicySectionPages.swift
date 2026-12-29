// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// One kind of information whose page is open.
struct DesktopPolicyRuleOpening: Identifiable {
    let label: String
    var id: String {
        label
    }
}

/// One written section whose page is open, with the policy it was read from.
struct DesktopPolicySectionOpening: Identifiable {
    let index: Int
    let section: PrivacyPolicySections.Section
    let title: String
    let policy: String
    var id: Int {
        section.id
    }
}

/// A policy a part at a time: a row for each kind of information, then the written sections.
struct DesktopPolicyParts: View {
    let model: DesktopPrivacyPolicyModel
    let policy: PrivacyPolicySections
    let openRule: (DesktopPolicyRuleOpening) -> Void
    let openSection: (DesktopPolicySectionOpening) -> Void

    private struct Rule: Identifiable {
        let index: Int
        let row: PrivacyPolicySections.Row
        var id: Int {
            index
        }
    }

    var body: some View {
        if !policy.credentialsAgree { disagreement }
        DesktopSection(title: "What may leave", footnote: "Before an answer leaves your library, it is checked against these rules.") {
            DesktopRowList(items: (policy.rows ?? []).enumerated().map { Rule(index: $0.offset, row: $0.element) }) { rule in
                DesktopListRow(title: rule.row.label, detail: rule.row.answers.joined(separator: " · ")) {
                    openRule(DesktopPolicyRuleOpening(label: rule.row.label))
                }
                .accessibilityIdentifier("policy-rule-\(rule.index)")
            }
        }
        let written = sections
        if !written.isEmpty {
            DesktopSection(title: "Written rules") {
                DesktopRowList(items: written) { opening in
                    DesktopListRow(title: opening.title, detail: opening.section.preview.isEmpty ? nil : opening.section.preview) {
                        openSection(opening)
                    }
                    .accessibilityIdentifier("policy-section-\(opening.index)")
                }
            }
        }
    }

    private var sections: [DesktopPolicySectionOpening] {
        let places = policy.sections.map(\.id)
        return policy.writtenRules.map { section, title in
            DesktopPolicySectionOpening(index: places.firstIndex(of: section.id) ?? 0, section: section, title: title, policy: policy.text)
        }
    }

    private var disagreement: some View {
        let aligned = policy.settingCredentialApproval(policy.asksForCredentials)
        let standing = PrivacyPolicyCredentialWording.standing(asks: policy.asksForCredentials)
        return DesktopStatusCard(
            kind: .attention,
            title: PrivacyPolicyCredentialWording.disagree,
            message: aligned == nil ? "\(standing) \(PrivacyPolicyCredentialWording.cannotAlign)" : standing
        ) {
            if let aligned {
                Button("Make them agree") { model.edit(aligned) }.buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("policy-agree")
            }
        }
        .accessibilityIdentifier("policy-disagrees")
    }
}

/// What may leave of one kind of information. Each choice goes into the draft at once.
struct DesktopPolicyRulePage: View {
    let model: DesktopPrivacyPolicyModel
    let label: String

    /// Whether to ask about credentials from now on, and the policy that says so, waiting for the person's answer.
    @State private var question: (asks: Bool, policy: String)?
    @State private var cannotAlign = false

    var body: some View {
        let policy = PrivacyPolicySections(model.draft)
        DesktopPage(title: label, subtitle: model.name, width: DesktopDesignTokens.Layout.readingWidth) {
            if let row = policy.rows?.first(where: { $0.label == label }) {
                if row.isCredentials {
                    Text(PrivacyPolicyCredentialWording.standing(asks: policy.asksForCredentials))
                        .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("policy-rule-credentials")
                }
                if cannotAlign {
                    DesktopStatusCard(kind: .attention, title: PrivacyPolicyCredentialWording.cannotAlign)
                        .accessibilityIdentifier("policy-rule-failure")
                }
                ForEach(PrivacyPolicySections.Column.allCases) { column in choices(policy, row, column) }
            } else {
                DesktopStatusCard(kind: .attention, title: "This kind of information is no longer in the policy.")
                    .accessibilityIdentifier("policy-rule-gone")
            }
        }
        .alert(
            question.map { PrivacyPolicyCredentialWording.question(asks: $0.asks) } ?? "",
            isPresented: Binding(get: { question != nil }, set: { if !$0 { question = nil } })
        ) {
            if let question {
                Button(PrivacyPolicyCredentialWording.action(asks: question.asks)) { model.edit(question.policy) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            if let question {
                Text("\(PrivacyPolicyCredentialWording.consequence(asks: question.asks)) \(PrivacyPolicyCredentialWording.together)")
            }
        }
    }

    private func choices(
        _ policy: PrivacyPolicySections,
        _ row: PrivacyPolicySections.Row,
        _ column: PrivacyPolicySections.Column
    )
        -> some View {
        DesktopSection(title: column.title, footnote: column.note) {
            Picker(column.title, selection: Binding(get: { row[column] }, set: { choose($0, column, row, policy) })) {
                ForEach(policy.choices(for: row, column)) { decision in
                    Text(
                        "\(Text(decision.title))\n\(Text(decision.note).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary))"
                    )
                    .tag(decision)
                }
            }
            .pickerStyle(.radioGroup).labelsHidden()
            .accessibilityIdentifier("policy-rule-\(column.rawValue)")
        }
    }

    private func choose(
        _ decision: PrivacyPolicySections.Decision,
        _ column: PrivacyPolicySections.Column,
        _ row: PrivacyPolicySections.Row,
        _ policy: PrivacyPolicySections
    ) {
        cannotAlign = false
        guard row[column] != decision else { return }
        if row.isCredentials, column == .exact {
            let asks = decision == .approve
            question = policy.settingCredentialApproval(asks).map { (asks, $0) }
            cannotAlign = question == nil
        } else if let next = policy.setting(row.label, column, to: decision) {
            model.edit(next)
        }
    }
}

/// The words of one section, put into the draft as they are typed. Every edit starts again from the policy the section
/// was opened from, so nothing outside the section moves.
@MainActor @Observable
final class DesktopPolicySectionWriting {
    let opening: DesktopPolicySectionOpening
    private let model: DesktopPrivacyPolicyModel
    /// The draft as this section last left it. Any other draft was written somewhere else.
    private var written: String
    private(set) var typed: String
    private(set) var edit: PrivacyPolicySections.Edit?
    private(set) var moved = false

    init(_ opening: DesktopPolicySectionOpening, model: DesktopPrivacyPolicyModel) {
        self.opening = opening
        self.model = model
        written = opening.policy
        typed = opening.section.body
    }

    func type(_ words: String) {
        typed = words
        let same = model.draft.utf8.elementsEqual(written.utf8)
        edit = same ? PrivacyPolicySections.edit(opening.policy, opening.section, typed: words) : nil
        moved = edit == nil
        guard let edit else { return }
        written = edit.text
        model.edit(edit.text)
    }
}

/// The page of one written section.
struct DesktopPolicySectionPage: View {
    @Environment(\.dismiss) private var dismiss
    let model: DesktopPrivacyPolicyModel
    @State private var writing: DesktopPolicySectionWriting

    init(model: DesktopPrivacyPolicyModel, opening: DesktopPolicySectionOpening, writing: DesktopPolicySectionWriting? = nil) {
        self.model = model
        _writing = State(initialValue: writing ?? DesktopPolicySectionWriting(opening, model: model))
    }

    var body: some View {
        DesktopPage(title: writing.opening.title, subtitle: model.name, width: DesktopDesignTokens.Layout.readingWidth) {
            if writing.moved {
                DesktopStatusCard(kind: .attention, title: """
                The policy changed while this section was open. Copy your text, close the section and open it again.
                """)
                .accessibilityIdentifier("policy-section-moved")
            } else if let edit = writing.edit, let asks = edit.asks {
                credentials(asks: asks, together: edit.together)
            } else if let note = writing.opening.section.credentialNote {
                Text(note).font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("policy-section-note")
            }
            DesktopPolicyTextEditor(
                text: Binding(get: { writing.typed }, set: { writing.type($0) }),
                label: "Section text",
                identifier: "policy-section-text"
            )
        }
    }

    /// What the words typed here do to answers that hold a credential.
    private func credentials(asks: Bool, together: String?) -> some View {
        let consequence = PrivacyPolicyCredentialWording.consequence(asks: asks)
        return DesktopStatusCard(
            kind: .attention,
            title: PrivacyPolicyCredentialWording.lineChange(asks: asks),
            message: "\(consequence) \(together == nil ? PrivacyPolicyCredentialWording.cannotAlign : PrivacyPolicyCredentialWording.together)"
        ) {
            if let together {
                Button(PrivacyPolicyCredentialWording.action(asks: asks)) {
                    model.edit(together)
                    dismiss()
                }
                .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("policy-section-align")
            }
        }
        .accessibilityIdentifier("policy-section-credentials")
    }
}

/// The field a policy's words are written in.
struct DesktopPolicyTextEditor: View {
    @Binding var text: String
    let label: String
    let identifier: String

    var body: some View {
        TextEditor(text: $text)
            .font(.system(size: 13, design: .monospaced))
            .scrollContentBackground(.hidden)
            .padding(DesktopDesignTokens.Space.small)
            .frame(minHeight: 360)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
            .accessibilityLabel(label)
            .accessibilityIdentifier(identifier)
    }
}

/// What saving would change about passwords, codes and keys, and whether the policy contradicts itself about them.
struct DesktopPolicyCredentialReview: View {
    let model: DesktopPrivacyPolicyModel

    var body: some View {
        let notes = PrivacyPolicyCredentialWording.review(before: model.document?.policy ?? "", after: model.draft)
        if let first = notes.first {
            DesktopStatusCard(kind: .attention, title: first, message: notes.dropFirst().first)
                .accessibilityIdentifier("policy-review-credentials")
        }
    }
}
