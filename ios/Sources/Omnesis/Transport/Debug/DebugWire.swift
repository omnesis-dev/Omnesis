// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// How the gateway's diagnostic payloads are read. Their shapes move faster
// than the rest of the API, so a field that is missing or null takes an empty
// value instead of failing the whole page.

/// A value with an empty form.
protocol WireEmpty {
    init()
}

extension String: WireEmpty {}
extension Int: WireEmpty {}
extension Double: WireEmpty {}
extension Bool: WireEmpty {}
extension Array: WireEmpty {}
extension Dictionary: WireEmpty {}

/// A field that takes its type's empty value when the gateway leaves it out or sends null.
@propertyWrapper
struct Tolerant<Value: Decodable & Equatable & Sendable>: Decodable, Equatable, Sendable {
    var wrappedValue: Value

    init(wrappedValue: Value) {
        self.wrappedValue = wrappedValue
    }

    init(from decoder: Decoder) throws {
        wrappedValue = try decoder.singleValueContainer().decode(Value.self)
    }
}

extension Tolerant: Hashable where Value: Hashable {}

extension KeyedDecodingContainer {
    func decode<Value: WireEmpty>(_ type: Tolerant<Value>.Type, forKey key: Key) throws -> Tolerant<Value> {
        try Tolerant(wrappedValue: decodeIfPresent(Value.self, forKey: key) ?? Value())
    }
}

/// An instant, which the diagnostic routes send either as an ISO-8601 string
/// or as epoch milliseconds. `date` is nil for a time this build cannot read.
struct WireInstant: Decodable, Hashable, Sendable {
    let date: Date?

    init(_ date: Date?) {
        self.date = date
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let ms = try? container.decode(Double.self) {
            date = Self.date(epochMs: ms)
        } else {
            date = (try? container.decode(String.self)).flatMap(Self.parse)
        }
    }

    /// Reads an ISO-8601 time, with `Z` or an offset, or epoch milliseconds written as text.
    static func parse(_ text: String) -> Date? {
        if let ms = Double(text) { return date(epochMs: ms) }
        let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        return (try? style.parse(text)) ?? (try? Date.ISO8601FormatStyle().parse(text))
    }

    private static func date(epochMs: Double) -> Date? {
        epochMs > 0 ? Date(timeIntervalSince1970: epochMs / 1000) : nil
    }
}

/// One page of a list. The cursor travels in `pageInfo` or beside the items, by route.
struct DebugListPage<Item: Decodable & Equatable & Sendable>: Decodable, Equatable, Sendable {
    let items: [Item]
    let nextCursor: String?

    init(items: [Item] = [], nextCursor: String? = nil) {
        self.items = items
        self.nextCursor = nextCursor
    }

    private struct PageInfo: Decodable { let nextCursor: String? }
    private enum CodingKeys: CodingKey { case items, pageInfo, nextCursor }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        items = try container.decodeIfPresent([Item].self, forKey: .items) ?? []
        nextCursor = try container.decodeIfPresent(PageInfo.self, forKey: .pageInfo)?.nextCursor
            ?? container.decodeIfPresent(String.self, forKey: .nextCursor)
    }
}

extension String {
    /// The text, or nil when there is nothing to read in it.
    var filled: String? {
        contains { !$0.isWhitespace } ? self : nil
    }
}

extension JSONValue {
    var text: String? {
        if case .string(let value) = self { value } else { nil }
    }

    /// The members of an object; empty for any other value.
    var members: [String: JSONValue] {
        if case .object(let value) = self { value } else { [:] }
    }

    var elements: [JSONValue] {
        if case .array(let value) = self { value } else { [] }
    }

    /// A string as it is, anything else as indented JSON.
    var pretty: String {
        text ?? encoded(.prettyPrinted)
    }

    /// One database cell as text. NULL stays distinguishable from an empty string.
    var cellText: String {
        switch self {
        case .null: "NULL"
        case .string(let value): value
        default: encoded([])
        }
    }

    private func encoded(_ formatting: JSONEncoder.OutputFormatting) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [formatting, .sortedKeys, .withoutEscapingSlashes]
        return (try? encoder.encode(self)).flatMap { String(bytes: $0, encoding: .utf8) } ?? ""
    }
}
