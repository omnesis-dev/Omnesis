// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// The provider's own access key: a short guided walk-through when the provider declares one,
/// then the fields, then one primary action.
struct SourceCredentialsView: View {
    @Bindable var flow: DesktopSourceFlow
    @Environment(DesktopStore.self) private var store
    var body: some View {
        if let spec = flow.descriptor.credentials {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                if let wizard = spec.wizard, flow.credentialsStep < wizard.steps.count {
                    let step = wizard.steps[flow.credentialsStep]
                    SourceFieldGroup {
                        if flow.credentialsStep == 0 {
                            Text(wizard.intro).font(DesktopDesignTokens.Typography.body.weight(.semibold))
                            Text(wizard.why).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Text("Step \(flow.credentialsStep + 1) of \(wizard.steps.count) · about \(wizard.estMinutes) min")
                            .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        Text(step.title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                        Text(.init(flow.expand(step.body))).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }
                    HStack(spacing: DesktopDesignTokens.Space.medium) {
                        if step.kind == "open-url", let url = step.url {
                            Button("Open in browser") { store.openBrowser(url) }.buttonStyle(DesktopButtonStyle())
                        }
                        Spacer()
                        if flow.credentialsStep > 0 { Button("Back") { flow.credentialsStep -= 1 }.buttonStyle(DesktopButtonStyle()) }
                        Button("Next") { flow.credentialsStep += 1 }.buttonStyle(DesktopButtonStyle(primary: true))
                            .keyboardShortcut(.defaultAction)
                    }
                } else {
                    fields(spec)
                }
            }
        }
    }

    @ViewBuilder private func fields(_ spec: DesktopDescriptor.Credentials) -> some View {
        SourceFieldGroup {
            Text("Paste the values from your provider. Omnesis keeps them on the computer that collects this source.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(spec.fields) { field in
                VStack(alignment: .leading, spacing: 6) {
                    Text(field.label + (field.required == false ? " (optional)" : ""))
                        .font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                    if field.secret == true {
                        SecureField(flow.expand(field.placeholder ?? ""), text: binding(field.name))
                            .accessibilityLabel(field.label)
                            .accessibilityHint(field.required == false ? "Optional" : "Required")
                    } else {
                        TextField(flow.expand(field.placeholder ?? ""), text: binding(field.name))
                            .accessibilityLabel(field.label)
                            .accessibilityHint(field.required == false ? "Optional" : "Required")
                    }
                    if let hint = field.patternHint {
                        Text(hint).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    }
                }.textFieldStyle(.roundedBorder)
            }
        }
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            Spacer()
            if let wizard = spec.wizard, !wizard.steps.isEmpty {
                Button("Back") { flow.credentialsStep = wizard.steps.count - 1 }.buttonStyle(DesktopButtonStyle())
            }
            Button("Connect") { Task { await flow.continueCredentials() } }.buttonStyle(DesktopButtonStyle(primary: true))
                .keyboardShortcut(.defaultAction)
        }
    }

    private func binding(_ name: String) -> Binding<String> {
        Binding(get: { flow.credentials[name] ?? "" }, set: { flow.credentials[name] = $0 })
    }
}

struct SourceChallengeField: View {
    let field: SourceConfigField
    @Binding var value: String
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(field.label).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
            switch field.kind {
            case "secret": SecureField(field.placeholder ?? field.label, text: $value).accessibilityLabel(field.label)
            case "boolean": Toggle(field.label, isOn: Binding(get: { value == "true" }, set: { value = $0 ? "true" : "false" }))
                .labelsHidden()
            case "select":
                Picker(field.label, selection: $value) {
                    Text("Choose…").tag("")
                    ForEach(field.options ?? []) { Text($0.label).tag($0.value) }
                }.labelsHidden()
            case "list": TextEditor(text: $value).frame(minHeight: 80).accessibilityLabel(field.label)
                .accessibilityHint(field.required == true ? "Required. Enter one value per line." : "Enter one value per line.")
            case "string", "path", "number": TextField(field.placeholder ?? field.label, text: $value).accessibilityLabel(field.label)
            default: Text("Update Omnesis to complete this sign-in step.").foregroundStyle(DesktopTheme.danger)
            }
            if let help = field.help { Text(help).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary) }
        }.textFieldStyle(.roundedBorder)
    }
}
