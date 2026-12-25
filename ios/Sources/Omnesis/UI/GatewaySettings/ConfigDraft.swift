// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Edits to the gateway's configuration, held until the owner reviews and saves them.
///
/// Only what the owner touched is sent, as a merge patch, so settings this app does not know, and
/// the ones other screens own, are never rewritten.
struct ConfigDraft: Equatable, Sendable {
    typealias Path = [String]

    enum Edit: Equatable, Sendable {
        case set(JSONValue)
        /// Take the setting out, so its default applies.
        case clear
    }

    struct Change: Equatable, Identifiable, Sendable {
        let path: Path
        let before: JSONValue?
        let after: JSONValue?

        var id: String {
            path.joined(separator: "/")
        }
    }

    private(set) var config: JSONValue
    private(set) var version: Int?
    private(set) var edits: [Path: Edit] = [:]
    /// Text that is not a value the setting takes, kept as typed.
    private(set) var rejected: [Path: String] = [:]

    init(_ configuration: GatewayConfiguration) {
        config = configuration.config ?? .object([:])
        version = configuration.version
    }

    // MARK: Reading

    /// The value set in the configuration, with the edits applied; nil when the default applies.
    func value(at path: Path) -> JSONValue? {
        for depth in stride(from: path.count, through: 1, by: -1) {
            guard let edit = edits[Array(path.prefix(depth))] else { continue }
            guard case .set(let value) = edit else { return nil }
            return Self.read(value, Array(path.dropFirst(depth)))
        }
        return Self.read(config, path)
    }

    /// The names in a record, with added ones and without removed ones.
    func keys(at path: Path) -> [String] {
        var keys = Set(value(at: path)?.objectValue?.keys.map(\.self) ?? [])
        for (edited, edit) in edits where edited.count > path.count && Array(edited.prefix(path.count)) == path {
            let key = edited[path.count]
            if edited.count == path.count + 1, edit == .clear { keys.remove(key) } else { keys.insert(key) }
        }
        return keys.sorted()
    }

    /// How many settings under a node are set.
    func overrides(_ node: ConfigNode, at path: Path) -> Int {
        guard node.ownedBy == nil else { return 0 }
        switch node.kind {
        case "object":
            return node.editableChildren.reduce(0) { $0 + overrides($1, at: path + [$1.key ?? ""]) }
        case "record":
            guard let entry = node.value?.first else { return 0 }
            return keys(at: path).reduce(0) { $0 + max(1, overrides(entry, at: path + [$1])) }
        default:
            return value(at: path) == nil ? 0 : 1
        }
    }

    // MARK: Editing

    mutating func set(_ value: JSONValue, at path: Path) {
        rejected[path] = nil
        if Self.read(config, path) == value { edits[path] = nil } else { edits[path] = .set(value) }
    }

    mutating func clear(_ path: Path) {
        for edited in edits.keys where edited.starts(with: path) {
            edits[edited] = nil
        }
        for typed in rejected.keys where typed.starts(with: path) {
            rejected[typed] = nil
        }
        if Self.read(config, path) != nil { edits[path] = .clear }
    }

    /// Takes what was typed for one setting: a value it accepts, nothing, or text to correct.
    mutating func type(_ text: String, for node: ConfigNode, at path: Path) {
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            clear(path)
        } else if let value = node.parse(text) {
            set(value, at: path)
        } else {
            rejected[path] = text
        }
    }

    mutating func discard() {
        edits = [:]
        rejected = [:]
    }

    /// Moves to the configuration as it is now, keeping the edits that still change something.
    mutating func rebase(on configuration: GatewayConfiguration) {
        config = configuration.config ?? .object([:])
        version = configuration.version
        for (path, edit) in edits {
            let current = Self.read(config, path)
            switch edit {
            case .set(let value) where value == current: edits[path] = nil
            case .clear where current == nil: edits[path] = nil
            default: break
            }
        }
    }

    // MARK: Saving

    var changes: [Change] {
        edits.map { path, edit in
            Change(path: path, before: Self.read(config, path), after: edit == .clear ? nil : value(at: path))
        }
        .sorted { $0.path.lexicographicallyPrecedes($1.path) }
    }

    var canSave: Bool {
        !edits.isEmpty && rejected.isEmpty
    }

    var dirty: Bool {
        !edits.isEmpty || !rejected.isEmpty
    }

    var patch: JSONValue {
        // Outer settings first, so what was set inside a new entry is written into it.
        edits.sorted { $0.key.count < $1.key.count }.reduce(.object([:])) { patch, entry in
            let value: JSONValue = if case .set(let set) = entry.value { set } else { .null }
            return Self.write(value, into: patch, at: entry.key)
        }
    }

    /// The reasons a refused save gives, by the setting each names.
    static func problems(_ error: Error?) -> [Path: String] {
        guard case .serverError(_, let body)? = error as? GatewayClient.Error,
              let reply = try? JSONDecoder().decode(JSONValue.self, from: Data(body.utf8)),
              let details = reply["detail"]?.arrayValue else { return [:] }
        return details.reduce(into: [:]) { found, detail in
            guard let message = detail["message"]?.stringValue else { return }
            let pointer = detail["path"]?.stringValue ?? ""
            let path = pointer.split(separator: "/", omittingEmptySubsequences: true)
                .map { $0.replacingOccurrences(of: "~1", with: "/").replacingOccurrences(of: "~0", with: "~") }
            found[path] = found[path].map { "\($0) \(message)" } ?? message
        }
    }

    private static func read(_ value: JSONValue, _ path: Path) -> JSONValue? {
        path.reduce(value) { $0?.objectValue?[$1] }
    }

    private static func write(_ value: JSONValue, into target: JSONValue, at path: Path) -> JSONValue {
        guard let key = path.first else { return value }
        var fields = target.objectValue ?? [:]
        fields[key] = write(value, into: fields[key] ?? .object([:]), at: Array(path.dropFirst()))
        return .object(fields)
    }
}

extension ConfigNode {
    /// A name for the screen: the setting's own key, spaced and capitalised.
    var title: String {
        Self.humanize(key ?? "")
    }

    private static let acronyms: Set<String> = [
        "http", "https", "url", "sql", "api", "ttl", "cors", "ws", "id", "ids", "db", "ocr", "mcp", "ui", "ip", "tls", "ms", "bm25",
    ]

    static func humanize(_ key: String) -> String {
        let spaced = key.replacing(#/([a-z0-9])([A-Z])/#) { "\($0.1) \($0.2)" }
        let words = spaced.split { " _-".contains($0) }.enumerated().map { index, word in
            let lower = word.lowercased()
            if acronyms.contains(lower) { return lower.uppercased() }
            return index == 0 ? lower.prefix(1).uppercased() + lower.dropFirst() : lower
        }
        return words.joined(separator: " ")
    }

    /// The value `text` stands for, or nil when this setting does not take it.
    func parse(_ text: String) -> JSONValue? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        switch kind {
        case "number":
            guard let number = Double(trimmed), number.isFinite else { return nil }
            if constraints?.int == true, number != number.rounded() { return nil }
            if let min = constraints?.min, number < min { return nil }
            if let above = constraints?.exclusiveMin, number <= above { return nil }
            if let max = constraints?.max, number > max { return nil }
            return number == number.rounded() && abs(number) < 9e15 ? .int(Int64(number)) : .double(number)
        case "duration":
            return trimmed.wholeMatch(of: #/unlimited|\d+|\d+(\.\d+)?\s*(ms|s|m|h|d|M|y)/#) == nil ? nil : .string(trimmed)
        case "stringArray":
            let entries = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
            return .array(entries.filter { !$0.isEmpty }.map { .string($0) })
        case "enum":
            return options?.contains(trimmed) == true ? .string(trimmed) : nil
        case "boolean":
            return trimmed == "true" ? .bool(true) : trimmed == "false" ? .bool(false) : nil
        default:
            return .string(trimmed)
        }
    }

    static func text(_ value: JSONValue?) -> String {
        switch value {
        case nil, .null: ""
        case .string(let text): text
        case .bool(let flag): flag ? "true" : "false"
        case .int(let number): String(number)
        case .double(let number):
            number.formatted(.number.grouping(.never).precision(.fractionLength(0 ... 6)).locale(Locale(identifier: "en_US_POSIX")))
        case .array(let items): items.map { text($0) }.joined(separator: "\n")
        case .object(let fields): fields.keys.sorted().joined(separator: ", ")
        }
    }

    /// Whether this node or anything under it answers a search.
    func matches(_ search: String) -> Bool {
        if search.isEmpty { return true }
        let own = [title, description ?? "", path.joined(separator: ".")]
        return own.contains { $0.localizedCaseInsensitiveContains(search) } || (children ?? []).contains { $0.matches(search) }
    }
}

extension ConfigNode {
    struct Setting {
        let node: ConfigNode
        let path: ConfigDraft.Path
    }

    var isGroup: Bool {
        kind == "object" || kind == "record"
    }

    /// The children this editor changes. A setting another screen owns stays there; so do sources,
    /// whose own settings screens check a value against the source before saving it.
    var editableChildren: [ConfigNode] {
        (children ?? []).filter { child in
            child.ownedBy == nil && child.path != ["sources"] && (child.kind != "object" || !child.editableChildren.isEmpty)
        }
    }

    /// A credential is changed on the gateway and never shown here.
    var sensitive: Bool {
        kind == "string" && (key ?? "").lowercased().contains(#/password|secret|credential|apikey|privatekey|token$/#)
    }

    /// The settings, and records of settings, at or under this node that answer a search.
    func settings(at path: ConfigDraft.Path, matching search: String) -> [Setting] {
        guard kind == "object" else { return matches(search) ? [Setting(node: self, path: path)] : [] }
        // A group that is itself what was searched for shows everything in it.
        let whole = !search.isEmpty && !path.isEmpty && title.localizedCaseInsensitiveContains(search)
        return editableChildren.flatMap { $0.settings(at: path + [$0.key ?? ""], matching: whole ? "" : search) }
    }

    /// What a new record entry starts as, for the owner to fill in.
    var emptyValue: JSONValue {
        switch kind {
        case "object", "record": .object([:])
        case "number": .int(Int64((constraints?.min ?? constraints?.exclusiveMin.map { $0 + 1 } ?? 1).rounded(.up)))
        case "boolean": .bool(false)
        case "stringArray": .array([])
        case "enum": .string(options?.first ?? "")
        default: .string("")
        }
    }

    /// The numbers the setting takes, in words.
    var limits: String? {
        guard kind == "number", let constraints else { return nil }
        let parts = [
            constraints.int == true ? String(localized: "whole number") : nil,
            constraints.min.map { String(localized: "minimum \($0.formatted())") },
            constraints.exclusiveMin.map { String(localized: "greater than \($0.formatted())") },
            // The largest whole number JSON carries is no limit worth naming.
            constraints.max.flatMap { $0 < 9e15 ? String(localized: "maximum \($0.formatted())") : nil },
        ].compactMap(\.self)
        return parts.isEmpty ? nil : String(localized: "Allowed: \(parts.joined(separator: ", ")).")
    }
}
