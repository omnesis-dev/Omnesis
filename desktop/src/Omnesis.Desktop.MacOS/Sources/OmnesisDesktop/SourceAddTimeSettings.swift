// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// A setting that applies before a new source collects its first item.
struct DesktopAddTimeSetting: Identifiable {
    let setting: DesktopDescriptor.Setting
    /// Omnesis keeps it for every source; otherwise the source declares it.
    let omnesis: Bool
    var id: String {
        setting.name
    }

    /// What the setup can ask besides its own fields, which the source declares again as settings.
    static func offered(by descriptor: DesktopDescriptor) -> [Self] {
        // An older collector declares none, and its library may still list what Omnesis keeps.
        guard let declared = descriptor.settings else { return [] }
        let asked = Set((descriptor.params ?? []).map(\.name))
        let own = declared.filter { !asked.contains($0.name) }
        let taken = Set(own.map(\.name))
        let kept = (descriptor.frameworkSettings ?? []).filter { !taken.contains($0.name) }
        return (own.map { Self(setting: $0, omnesis: false) } + kept.map { Self(setting: $0, omnesis: true) })
            .filter { SourceSettingsEditing.isEditable($0.setting.field) }
    }

    func problem(with value: String) -> String? {
        guard !value.isEmpty, setting.kind != "boolean" else { return nil }
        return SourceSettingsEditing.problem(setting.field, input: .text(value))
    }

    /// The value a request carries for Omnesis's own settings; a source's are sent as text, like its fields.
    func wireValue(_ value: String) -> Any {
        setting.kind == "boolean" ? value == "true" : value
    }

    private typealias Option = DesktopDescriptor.Param.Option

    /// The setting as a field of the form. None is required: left alone, it takes its usual value.
    var parameter: DesktopDescriptor.Param {
        let field = setting.field
        let usual = field.placeholder ?? SourceSettingsEditing.text(field.defaultValue)
        let boolean = setting.kind == "boolean"
        return DesktopDescriptor.Param(
            name: setting.name, label: field.label,
            type: boolean ? "select" : ["path", "secret", "select"].contains(setting.kind) ? setting.kind : "string",
            required: false, placeholder: usual.isEmpty ? nil : usual, help: field.help,
            options: boolean
                ? [Option(value: "true", label: SourceSettingsCopy.on), Option(value: "false", label: SourceSettingsCopy.off)]
                : field.options.map { Option(value: $0.value, label: $0.label) },
            scope: field.scope, pattern: nil, patternHint: nil, validateWhenEmpty: nil, provesLocalAvailabilityForAccount: nil,
            mustExist: field.mustExist
        )
    }
}

/// The settings of a new source, folded away under its form.
struct SourceAddTimeSettingsView: View {
    let flow: DesktopSourceFlow
    @State private var open = false

    /// A value that has to change is never folded away.
    private var wrong: Bool {
        flow.addTimeSettings.contains { flow.fieldProblems[$0.id] != nil }
    }

    var body: some View {
        let settings = flow.addTimeSettings
        let host = flow.deviceId
        if !settings.isEmpty {
            SourceFieldGroup {
                let shown = open || wrong
                Button { open = !shown } label: {
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        Image(systemName: shown ? "chevron.down" : "chevron.right")
                            .font(.system(size: 10, weight: .semibold)).frame(width: 12).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("More settings").font(DesktopDesignTokens.Typography.body.weight(.medium))
                            Text("You can change these later too.").font(DesktopDesignTokens.Typography.secondary)
                                .foregroundStyle(DesktopTheme.secondary)
                        }
                        Spacer(minLength: 0)
                    }.contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("More settings. You can change these later too.")
                .accessibilityValue(shown ? "Expanded" : "Collapsed")
                .accessibilityIdentifier("source-setup-settings")
                if shown {
                    ForEach(settings) { item in
                        SourceParameterField(
                            param: item.parameter,
                            value: Binding(get: { flow.settings[item.id] ?? "" }, set: { value in
                                if flow.deviceId == host { flow.settings[item.id] = value }
                            }),
                            allowsFilePicker: host == flow.api.connection.collectorDeviceId,
                            list: item.setting.kind == "list" ? item.setting : nil,
                            short: item.setting.field.takesShortValue,
                            unset: "Automatic",
                            problem: flow.fieldProblems[item.id]
                        )
                    }
                }
            }
        }
    }
}
