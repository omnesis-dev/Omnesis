// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// How much room the value of a setting needs, told by its declaration.
enum SourceFieldLength {
    /// The most characters a value holds to count as short: a duration such as `12h` declares fewer, a name or an
    /// address declares more or nothing.
    private static let short = 16

    static func isShort(kind: String, maxLength: Int?) -> Bool {
        kind == "number" || (kind == "string" && maxLength.map { $0 <= short } == true)
    }
}

extension SourceSettingField {
    var takesShortValue: Bool {
        SourceFieldLength.isShort(kind: kind, maxLength: maxLength)
    }
}

extension DesktopDescriptor.Param {
    /// What is wrong with `value`, as far as its field alone can tell.
    func problem(with value: String) -> String? {
        let name = DesktopSourceText.fieldInSentence(label)
        if value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return required == true ? "Enter the \(name)." : nil }
        if let problem = SourceValidation.problem(value, pattern: pattern, hint: patternHint, label: label) { return problem }
        if type == "select", options?.contains(where: { $0.value == value }) != true { return "Choose one of the options for \(name)." }
        return nil
    }
}

extension DesktopAPI {
    /// What is wrong with the `values` of `fields`, by the name of each field: first as the field alone tells, then as
    /// the computer that collects the source does. `check` ends the reading once nobody waits for it.
    @MainActor
    func problems(
        in values: [String: String],
        for fields: [DesktopDescriptor.Param],
        descriptorId: String,
        deviceId: String,
        check: @MainActor () throws -> Void
    ) async throws
        -> [String: String] {
        struct Validation: Decodable { let valid: Bool
            let error: String?
        }
        var problems: [String: String] = [:]
        for field in fields {
            let value = values[field.name] ?? ""
            if let problem = field.problem(with: value) {
                problems[field.name] = problem
                continue
            }
            if value.isEmpty, field.validateWhenEmpty != true { continue }
            let result: Validation = try await request("POST", "admin/sources/validate-param", body: [
                "descriptorId": descriptorId, "deviceId": deviceId, "paramName": field.name, "value": value,
            ])
            try check()
            if !result.valid { problems[field.name] = result.error ?? "Check \(DesktopSourceText.fieldInSentence(field.label))." }
        }
        return problems
    }
}

indirect enum SourceJSONValue: Decodable {
    case string(String), number(Double), boolean(Bool), array([SourceJSONValue]), object([String: SourceJSONValue]), null
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode(Bool.self) { self = .boolean(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode([String: SourceJSONValue].self) { self = .object(value) }
        else { self = try .array(container.decode([SourceJSONValue].self)) }
    }

    var text: String {
        switch self {
        case .string(let value): value
        case .number(let value): String(value)
        case .boolean(let value): value ? "true" : "false"
        case .array(let values): values.map(\.text).joined(separator: "\n")
        case .object, .null: ""
        }
    }

    var jsonValue: Any {
        switch self {
        case .string(let value): value
        case .number(let value): value
        case .boolean(let value): value
        case .array(let values): values.map(\.jsonValue)
        case .object(let values): values.mapValues(\.jsonValue)
        case .null: NSNull()
        }
    }

    var objectValue: [String: SourceJSONValue]? {
        if case .object(let value) = self { return value }
        return nil
    }
}

enum SourceValidation {
    /// What is wrong with a `value` that has to match `pattern`, or nil when it does.
    static func problem(_ value: String, pattern: String?, hint: String?, label: String) -> String? {
        guard let pattern else { return nil }
        guard let regex = try? NSRegularExpression(pattern: pattern) else {
            return "This source sent an unsupported validation rule. Update Omnesis before continuing."
        }
        guard regex.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) == nil else { return nil }
        return hint ?? "Check \(DesktopSourceText.fieldInSentence(label))."
    }

    /// A desktop loopback proxy is never the externally reachable OAuth origin.
    static func publicOrigin(_ text: String?) -> String? {
        guard let text, let url = URL(string: text), url.scheme == "https", let host = url.host,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/" else { return nil }
        let name = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
        guard name.contains("."), !name.contains(":"),
              name.range(of: "^[0-9.]+$", options: .regularExpression) == nil,
              !["localhost", "local", "internal", "home.arpa"].contains(where: { name == $0 || name.hasSuffix("." + $0) })
        else { return nil }
        return text.hasSuffix("/") ? String(text.dropLast()) : text
    }
}
