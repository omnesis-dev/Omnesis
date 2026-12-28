// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The values asked for before a source is added: its own form, and the
/// settings that can be chosen now because they apply from the first sync.
struct AddSourceForm: Equatable {
    var fields: [SourceFormField]
    /// Settings beyond the form, the source's own first.
    var settings: [SourceSettingField]
    /// Names in `settings` that Omnesis owns; the rest are the source's.
    private(set) var omnesisSettings: Set<String> = []
    private(set) var hostChecked: Set<String> = []

    var values: [String: String] = [:]
    var drafts: [String: SettingDraft] = [:]
    var problems: [String: String] = [:]

    var isEmpty: Bool {
        fields.isEmpty && settings.isEmpty
    }

    /// The form for adding `offer` on `device`.
    init(adding offer: SourceOffer, on device: HostDevice?) {
        fields = offer.params
        settings = []
        guard device?.appliesSettings == true, let declared = offer.settings else { return }
        let onForm = Set(offer.params.map(\.name))
        let own = declared.filter { !onForm.contains($0.name) }
        let ownNames = Set(own.map(\.name))
        let shared = offer.frameworkSettings.filter { !ownNames.contains($0.name) }
        settings = own + shared
        omnesisSettings = Set(shared.map(\.name))
        hostChecked = offer.hostCheckedSettings.intersection(ownNames)
    }

    /// The form for what one computer keeps for itself.
    init(memberOf offer: SourceOffer) {
        fields = offer.memberParams
        settings = []
    }

    /// The source's own values, the form's and the chosen settings' alike.
    var params: [String: String] {
        var params = values.filter { !$0.value.isEmpty }
        for (name, value) in chosen where !omnesisSettings.contains(name) {
            params[name] = Self.text(value)
        }
        return params
    }

    /// Omnesis's own settings, as the add sends them.
    var chosenSettings: [String: JSONValue] {
        chosen.filter { omnesisSettings.contains($0.key) }
    }

    private var chosen: [String: JSONValue] {
        var chosen: [String: JSONValue] = [:]
        for field in settings {
            guard case .edit(let input)? = drafts[field.name] else { continue }
            let value = SourceSettingsEditing.wireValue(field, input: input)
            if value == .null || value == .string("") || value == .array([]) { continue }
            chosen[field.name] = value
        }
        return chosen
    }

    private static func text(_ value: JSONValue) -> String {
        if case .array(let items) = value {
            return items.map { SourceSettingsEditing.text($0) }.joined(separator: "\n")
        }
        return SourceSettingsEditing.text(value)
    }

    /// What is wrong with the values as they stand, by field name, before the
    /// computer is asked about any of them.
    func localProblems() -> [String: String] {
        var problems: [String: String] = [:]
        for field in fields where field.required && (values[field.name] ?? "").trimmed.isEmpty {
            problems[field.name] = AddSourceCopy.paramRequired(field.label)
        }
        for field in settings {
            guard case .edit(let input)? = drafts[field.name], input != .text("") else { continue }
            if let problem = SourceSettingsEditing.problem(field, input: input) { problems[field.name] = problem }
        }
        return problems
    }

    struct Check: Equatable {
        let name: String
        let value: String
    }

    /// The values only the computer itself can check.
    var checks: [Check] {
        var checks: [Check] = []
        for field in fields {
            let value = values[field.name] ?? ""
            if !value.isEmpty || field.validateWhenEmpty { checks.append(Check(name: field.name, value: value)) }
        }
        let params = params
        for name in hostChecked.sorted() {
            if let value = params[name] { checks.append(Check(name: name, value: value)) }
        }
        return checks
    }
}

extension SourceFormField {
    /// The source's own help, or what a path may look like.
    var hint: String? {
        if let help, !help.isEmpty { return help }
        return type == "path" ? AddSourceCopy.pathHint : nil
    }
}

extension SourceCredentialsSpec {
    /// The fields the person fills in.
    var shownFields: [Field] {
        fields.filter { !$0.hidden }
    }

    /// What the fields start with, by name.
    var defaults: [String: String] {
        Dictionary(fields.map { ($0.name, $0.defaultValue ?? "") }, uniquingKeysWith: { first, _ in first })
    }

    /// The field chosen on `step`, when there is more than one value to choose from.
    func choice(on step: Step) -> Field? {
        fields.first { $0.name == step.choose && $0.options.count > 1 }
    }

    /// The text of `step`, showing the value chosen on it.
    func text(of step: Step, with values: [String: String]) -> String {
        guard let field = choice(on: step), let usual = field.defaultValue, !usual.isEmpty,
              let chosen = values[field.name], !chosen.isEmpty else { return step.body }
        return step.body.replacingOccurrences(of: "`\(usual)`", with: "`\(chosen)`")
    }

    /// A piece of a step's text.
    enum TextPart: Equatable {
        case prose(String)
        /// Values that stand on lines of their own, each to be copied by itself.
        case values([String])
    }

    /// `text` with the values that have a line to themselves taken out of the prose.
    static func parts(of text: String) -> [TextPart] {
        var parts: [TextPart] = []
        var prose: [String] = []
        func endProse() {
            let text = prose.joined(separator: "\n").trimmed
            if !text.isEmpty {
                parts.append(.prose(text))
            }
            prose = []
        }
        for line in text.components(separatedBy: "\n") {
            let bare = line.trimmed
            guard bare.count > 2, bare.hasPrefix("`"), bare.hasSuffix("`"),
                  !bare.dropFirst().dropLast().contains("`")
            else {
                prose.append(line)
                continue
            }
            endProse()
            let value = String(bare.dropFirst().dropLast())
            if case .values(let values)? = parts.last {
                parts[parts.count - 1] = .values(values + [value])
            } else {
                parts.append(.values([value]))
            }
        }
        endProse()
        return parts
    }

    /// What to send: the shown fields as typed, the hidden ones that have a
    /// value. The guide is where the person registers what a hidden field
    /// holds, so without having `sawSteps` none is sent.
    func answers(from values: [String: String], sawSteps: Bool) -> [String: String] {
        fields.reduce(into: [:]) { answers, field in
            let value = values[field.name] ?? ""
            if !field.hidden {
                answers[field.name] = value.trimmed
            } else if !value.isEmpty, sawSteps || wizard.steps.isEmpty {
                answers[field.name] = value
            }
        }
    }

    /// What is wrong with the pasted credentials, by field name.
    func problems(in values: [String: String]) -> [String: String] {
        var problems: [String: String] = [:]
        for field in shownFields {
            let value = (values[field.name] ?? "").trimmed
            if value.isEmpty {
                problems[field.name] = AddSourceCopy.paramRequired(field.label)
            } else if !value.matches(pattern: field.pattern) {
                problems[field.name] = field.patternHint ?? AddSourceCopy.credsInvalid(field.label)
            }
        }
        return problems
    }
}

extension String {
    var trimmed: String {
        trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Whether the text matches a source's pattern. One this phone cannot
    /// read is left for the source to judge.
    func matches(pattern: String?) -> Bool {
        guard let pattern, let expression = try? NSRegularExpression(pattern: pattern) else { return true }
        return expression.firstMatch(in: self, range: NSRange(startIndex..., in: self)) != nil
    }
}
