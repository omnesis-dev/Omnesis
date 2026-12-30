// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// The provider's own access key: a short guided walk-through when the provider declares one, one
/// step at a time with the page to open, then the fields to paste, then one primary action.
struct SourceCredentialsView: View {
    @Bindable var flow: DesktopSourceFlow
    @Environment(DesktopStore.self) private var store
    /// Steps whose page the person has opened, so the step's primary action moves on to the next one.
    @State private var opened: Set<Int>

    init(flow: DesktopSourceFlow, opened: Set<Int> = []) {
        self.flow = flow
        _opened = State(initialValue: opened)
    }

    private var provider: String {
        flow.descriptor.provider?.name ?? flow.descriptor.name
    }

    var body: some View {
        if let spec = flow.descriptor.credentials {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                if let wizard = spec.wizard, flow.credentialsStep < wizard.steps.count {
                    if flow.credentialsStep == 0 { preface(wizard) }
                    step(wizard, spec: spec)
                } else {
                    fields(spec)
                }
            }
        }
    }

    private func preface(_ wizard: DesktopDescriptor.Credentials.Wizard) -> some View {
        SourceFieldGroup {
            Text(.init(flow.expand(wizard.intro))).font(DesktopDesignTokens.Typography.body.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
            Text(.init(flow.expand(wizard.why))).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }.accessibilityIdentifier("source-credentials-why")
    }

    @ViewBuilder private func step(_ wizard: DesktopDescriptor.Credentials.Wizard, spec: DesktopDescriptor.Credentials) -> some View {
        let index = flow.credentialsStep
        let step = wizard.steps[index]
        let last = index == wizard.steps.count - 1
        let link = step.kind == "open-url" ? step.url : nil
        let waitingForPage = link != nil && !opened.contains(index)
        SourceFieldGroup {
            HStack {
                Text("Step \(index + 1) of \(wizard.steps.count)")
                Spacer()
                Text("About \(wizard.estMinutes) minutes in all")
            }
            .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            .accessibilityElement(children: .combine)
            ProgressView(value: Double(index + 1), total: Double(wizard.steps.count)).accessibilityHidden(true)
            Text(step.title).font(DesktopDesignTokens.Typography.body.weight(.semibold)).accessibilityAddTraits(.isHeader)
            if let field = spec.choice(on: step) { choice(field) }
            SourceStepText(text: flow.expand(spec.text(of: step, with: flow.credentials)))
        }.accessibilityElement(children: .contain).accessibilityIdentifier("source-credentials-step")
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            if index > 0 { Button("Back") { flow.credentialsStep -= 1 }.buttonStyle(DesktopButtonStyle()) }
            Spacer()
            if let link {
                Button(waitingForPage ? "Open \(link.host.map(Self.siteName) ?? "the page")" : "Open It Again") {
                    store.openBrowser(link)
                    opened.insert(index)
                }
                .buttonStyle(DesktopButtonStyle(primary: waitingForPage))
                .accessibilityIdentifier("source-credentials-open")
            }
            Button(last ? "I have the \(Self.names(spec.shownFields))".asButtonTitle : "Next") {
                flow.credentialsStep += 1
                if last { flow.sawCredentialsSteps = true }
            }
            .buttonStyle(DesktopButtonStyle(primary: !waitingForPage))
            .modifier(DefaultActionWhen(active: !waitingForPage))
            .accessibilityIdentifier("source-credentials-next")
        }
    }

    private func choice(_ field: DesktopDescriptor.Credentials.Field) -> some View {
        HStack {
            Text(field.label).font(DesktopDesignTokens.Typography.body.weight(.medium))
            Spacer()
            Picker(field.label, selection: Binding(
                get: { flow.credentials[field.name] ?? field.default ?? "" }, set: { flow.credentials[field.name] = $0 }
            )) {
                ForEach(field.options ?? []) { Text($0.label).tag($0.value) }
            }.labelsHidden().fixedSize().accessibilityIdentifier("source-credentials-choice")
        }
    }

    @ViewBuilder private func fields(_ spec: DesktopDescriptor.Credentials) -> some View {
        SourceFieldGroup {
            Text("Paste your \(Self.names(spec.shownFields))").font(DesktopDesignTokens.Typography.body.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            Text(spec.wizard == nil
                ? "Copy them from \(provider). Omnesis keeps them on the computer that collects this source."
                :
                "Copy them from the window \(provider) showed when you created them. Omnesis keeps them on the computer that collects this source.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(spec.shownFields) { field in
                let value = flow.credentials[field.name] ?? ""
                let mismatch = !value.isEmpty && (try? SourceValidation.pattern(
                    value,
                    pattern: field.pattern,
                    hint: nil,
                    label: field.label
                )) == nil
                VStack(alignment: .leading, spacing: 6) {
                    Text(field.label + (field.required == false ? " (optional)" : ""))
                        .font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                    if field.secret == true {
                        SecureField(flow.expand(field.placeholder ?? ""), text: binding(field.name))
                            .desktopField().accessibilityLabel(field.label)
                            .accessibilityHint(field.required == false ? "Optional" : "Required")
                    } else {
                        TextField(flow.expand(field.placeholder ?? ""), text: binding(field.name))
                            .desktopField().accessibilityLabel(field.label)
                            .accessibilityHint(field.required == false ? "Optional" : "Required")
                    }
                    if let hint = field.patternHint {
                        Label(hint, systemImage: mismatch ? "exclamationmark.triangle.fill" : "info.circle")
                            .font(DesktopDesignTokens.Typography.metadata)
                            .foregroundStyle(mismatch ? DesktopTheme.warning : DesktopTheme.secondary)
                    }
                }
            }
        }
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            if let wizard = spec.wizard, !wizard.steps.isEmpty {
                Button("Show the Steps Again") { flow.credentialsStep = 0 }.buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("source-credentials-steps")
            }
            Spacer()
            Button("Connect") { Task { await flow.continueCredentials() } }.buttonStyle(DesktopButtonStyle(primary: true))
                .keyboardShortcut(.defaultAction)
        }
    }

    private func binding(_ name: String) -> Binding<String> {
        Binding(get: { flow.credentials[name] ?? "" }, set: { flow.credentials[name] = $0 })
    }

    /// "Client ID and Client secret": the fields' own labels, joined as a sentence.
    static func names(_ fields: [DesktopDescriptor.Credentials.Field]) -> String {
        let labels = fields.filter { $0.required != false }.map(\.label)
        guard labels.count > 1 else { return labels.first ?? "details" }
        return labels.dropLast().joined(separator: ", ") + " and " + (labels.last ?? "")
    }

    /// A readable name for a link's site: "console.cloud.google.com" reads as "Google Cloud".
    static func siteName(_ host: String) -> String {
        let parts = host.lowercased().split(separator: ".")
            .filter { !["www", "com", "org", "net", "io", "console", "dev", "app"].contains($0) }
        guard !parts.isEmpty else { return host }
        return parts.reversed().map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }
}

/// A step's text. What it has the person enter elsewhere is written as code, and each such value has a
/// button that copies it: beside a value on a line of its own, below the text of any other.
struct SourceStepText: View {
    enum Part: Equatable {
        case text(String)
        /// `line` holds nothing but `value`.
        case line(String, value: String)
        case value(String)
    }

    let text: String

    static func parts(_ text: String) -> [Part] {
        var parts: [Part] = []
        var lines: [String] = []
        func endText() {
            let text = lines.joined(separator: "\n").trimmingCharacters(in: .newlines)
            lines = []
            guard !text.isEmpty else { return }
            parts.append(.text(text))
            parts += MarkdownCopyContent.values(in: text).map(Part.value)
        }
        for line in text.components(separatedBy: "\n") {
            if let value = MarkdownCopyContent.values(in: line).first,
               line.trimmingCharacters(in: CharacterSet(charactersIn: " •-")) == "`\(value)`" {
                endText()
                parts.append(.line(line, value: value))
            } else {
                lines.append(line)
            }
        }
        endText()
        return parts
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            ForEach(Array(Self.parts(text).enumerated()), id: \.offset) { _, part in
                switch part {
                case .text(let text): prose(text)
                case .line(let line, let value): row(prose(line), copies: value)
                case .value(let value):
                    row(
                        Text(value).font(DesktopDesignTokens.Typography.secondary.monospaced()).foregroundStyle(DesktopTheme.secondary)
                            .lineLimit(1).truncationMode(.middle).accessibilityHidden(true),
                        copies: value
                    )
                }
            }
        }
    }

    private func prose(_ text: String) -> some View {
        Text(.init(text)).font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func row(_ content: some View, copies value: String) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            content
            Spacer(minLength: 0)
            DesktopCopyButton(title: "Copy", value: value, speaksValue: true).id(value)
        }
    }
}

/// Makes a button the default action only while it is the step's primary one.
private struct DefaultActionWhen: ViewModifier {
    let active: Bool
    func body(content: Content) -> some View {
        if active { content.keyboardShortcut(.defaultAction) } else { content }
    }
}

struct SourceChallengeField: View {
    let field: SourceConfigField
    @Binding var value: String
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(field.label).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
            switch field.kind {
            case "secret": SecureField(field.placeholder ?? field.label, text: $value).desktopField().accessibilityLabel(field.label)
            case "boolean":
                Toggle(isOn: Binding(get: { value == "true" }, set: { value = $0 ? "true" : "false" })) { EmptyView() }
                    .toggleStyle(.desktopCheckbox).labelsHidden().accessibilityLabel(field.label)
            case "select":
                Picker(field.label, selection: $value) {
                    Text("Choose…").tag("")
                    ForEach(field.options ?? []) { Text($0.label).tag($0.value) }
                }.labelsHidden()
            case "list": TextEditor(text: $value).desktopTextArea().frame(minHeight: 80).accessibilityLabel(field.label)
                .accessibilityHint(field.required == true ? "Required. Enter one value per line." : "Enter one value per line.")
            case "string", "path", "number":
                TextField(field.placeholder ?? field.label, text: $value).desktopField(short: field.takesShortValue)
                    .accessibilityLabel(field.label)
            default: Text("Update Omnesis to complete this sign-in step.").foregroundStyle(DesktopTheme.danger)
            }
            if let help = field.help { Text(help).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary) }
        }
    }
}
