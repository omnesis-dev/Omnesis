// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The checks the editor makes before a save, the same as the portal's: a
/// setting's declaration says what its value may be, so a value it refuses
/// is shown under the setting and Save waits until it is fixed. What only
/// the gateway or a device can check (a folder exists, a duration parses)
/// comes back from the save, and is shown under the setting it names.
extension SourceSettingsEditing {
    /// What is wrong with `input` as a value of `field`, or nil when nothing
    /// is: required, number range, whole number, length, option and pattern.
    /// A switch is always valid; a list's entries are checked where it is saved.
    public static func problem(_ field: SourceSettingField, input: SettingInput) -> String? {
        guard case .text(let raw) = input else { return nil }
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.isEmpty {
            return field.required && field.kind != "secret" ? SourceSettingsCopy.problemRequired(field.label) : nil
        }
        if field.kind == "number" {
            guard let number = Double(value), number.isFinite else {
                return SourceSettingsCopy.problemNumber(field.label)
            }
            if field.integer, number.rounded() != number { return SourceSettingsCopy.problemInteger(field.label) }
            if let min = field.min, number < min { return SourceSettingsCopy.problemMin(field.label, min) }
            if let max = field.max, number > max { return SourceSettingsCopy.problemMax(field.label, max) }
        }
        if let maxLength = field.maxLength, value.count > maxLength {
            return SourceSettingsCopy.problemMaxLength(field.label, maxLength)
        }
        if field.kind == "select", !field.options.contains(where: { $0.value == value }) {
            return SourceSettingsCopy.problemOption(field.label)
        }
        if let pattern = field.pattern, field.kind != "list",
           // A pattern this device cannot compile is left to the gateway.
           let regex = try? NSRegularExpression(pattern: pattern),
           regex.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) == nil {
            return field.patternHint ?? SourceSettingsCopy.problemPattern(field.label)
        }
        return nil
    }

    /// What is wrong with each drafted value, by scope then setting name.
    public static func problems(_ drafts: SettingDrafts, settings: SourceSettings) -> [SettingScope: [String: String]] {
        let byName = Dictionary(settings.fields.map { ($0.name, $0) }, uniquingKeysWith: { first, _ in first })
        var problems: [SettingScope: [String: String]] = [:]
        for (scope, entries) in drafts {
            for (name, draft) in entries {
                guard case .edit(let input) = draft, let field = byName[name],
                      let problem = problem(field, input: input) else { continue }
                problems[scope, default: [:]][name] = problem
            }
        }
        return problems
    }

    /// The gateway's reasons for refusing values, by setting name: a 400
    /// whose envelope's `detail` lists `{ path, message }` per value. Only
    /// paths naming a setting of `settings` are kept; empty when the refusal
    /// names none, so the caller shows its message instead.
    public static func fieldProblems(for error: Error, settings: SourceSettings) -> [String: String] {
        struct Issue: Decodable {
            let path: String
            let message: String
        }
        struct Envelope: Decodable { let detail: [Issue]? }
        guard case .serverError(let status, let body)? = error as? GatewayClient.Error, status == 400,
              let data = body.data(using: .utf8),
              let issues = (try? JSONDecoder().decode(Envelope.self, from: data))?.detail else { return [:] }
        let names = Set(settings.fields.map(\.name))
        var problems: [String: String] = [:]
        for issue in issues {
            let trimmed = issue.path.drop { $0 == "/" }
            let name = String(trimmed.prefix { $0 != "/" && $0 != "." && $0 != "[" })
            if names.contains(name), problems[name] == nil { problems[name] = issue.message }
        }
        return problems
    }

    /// Whether a number counts bytes, so it is shown with a readable size: its
    /// declared unit, or, from a gateway that sends none, a name ending in
    /// "Bytes" as the framework names such settings.
    public static func isByteCount(_ field: SourceSettingField) -> Bool {
        guard field.kind == "number" else { return false }
        if let unit = field.unit { return unit == "bytes" }
        return field.name.hasSuffix("Bytes")
    }

    /// A byte count in binary units with at most one decimal: 26214400 is
    /// "25 MB", 1536 is "1.5 KB", 512 is "512 bytes".
    public static func byteSize(_ bytes: Double) -> String {
        let units = ["KB", "MB", "GB", "TB"]
        guard bytes >= 1024 else { return "\(Int64(bytes)) bytes" }
        var value = bytes / 1024
        var unit = 0
        while value >= 1024, unit < units.count - 1 {
            value /= 1024
            unit += 1
        }
        let rounded = (value * 10).rounded() / 10
        let text = rounded == rounded.rounded() ? String(Int64(rounded)) : String(format: "%.1f", rounded)
        return "\(text) \(units[unit])"
    }

    /// The readable size beside a byte-count setting's input, or nil when the
    /// setting counts no bytes or the input is not a number of them.
    public static func byteSizeHint(_ field: SourceSettingField, input: SettingInput) -> String? {
        guard isByteCount(field), case .text(let text) = input,
              let bytes = Double(text.trimmingCharacters(in: .whitespaces)), bytes.isFinite, bytes >= 0 else { return nil }
        return byteSize(bytes)
    }
}
