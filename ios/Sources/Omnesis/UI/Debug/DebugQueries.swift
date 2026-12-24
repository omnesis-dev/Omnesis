// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

struct SavedQuery: Codable, Equatable {
    let name: String
    let sql: String
}

/// What the owner ran and kept against one database.
struct QueryBook: Codable, Equatable {
    static let maxRecent = 50

    var recent: [String] = []
    var saved: [SavedQuery] = []

    /// Puts `sql` first, once, and forgets the oldest past the limit.
    mutating func ran(_ sql: String) {
        let text = sql.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        recent = Array(([text] + recent.filter { $0 != text }).prefix(Self.maxRecent))
    }

    /// Keeps `sql` under `name`, replacing a query already kept under it.
    mutating func save(_ sql: String, as name: String) {
        let entry = SavedQuery(
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            sql: sql.trimmingCharacters(in: .whitespacesAndNewlines)
        )
        guard !entry.name.isEmpty, !entry.sql.isEmpty else { return }
        saved = (saved.filter { $0.name != entry.name } + [entry])
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    mutating func forget(_ name: String) {
        saved.removeAll { $0.name == name }
    }
}

/// Keeps a `QueryBook` per database. It stays on this phone: a query can quote the owner's data.
struct QueryBooks {
    var defaults = UserDefaults.standard

    func read(_ store: DebugStore) -> QueryBook {
        defaults.data(forKey: Self.key(store)).flatMap { try? JSONDecoder().decode(QueryBook.self, from: $0) } ?? QueryBook()
    }

    func write(_ book: QueryBook, for store: DebugStore) {
        defaults.set(try? JSONEncoder().encode(book), forKey: Self.key(store))
    }

    private static func key(_ store: DebugStore) -> String {
        "debug.queries.\(store.rawValue)"
    }
}

extension DebugStore {
    /// What the editor holds before the owner writes anything.
    var starterQuery: String {
        switch self {
        case .sqlite: "SELECT * FROM documents ORDER BY source_updated_at DESC LIMIT 10"
        case .analytics: "SELECT table_name, display_name, record_count FROM _analytics_catalog"
        }
    }
}

enum SqlText {
    /// A name as SQL reads it: quoted unless it is a plain lowercase identifier.
    static func identifier(_ name: String) -> String {
        if name.range(of: "^[a-z_][a-z0-9_]*$", options: .regularExpression) != nil { return name }
        return "\"" + name.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }

    /// `sql` with `name` added at the end, one space after what is there.
    static func appending(_ name: String, to sql: String) -> String {
        let separator = sql.isEmpty || sql.last?.isWhitespace == true ? "" : " "
        return sql + separator + identifier(name)
    }
}

extension Database.Result {
    /// RFC 4180 text, with a header line. A NULL is an empty field.
    var csv: String {
        let lines = [columns] + rows.map { $0.map { $0 == .null ? "" : $0.cellText } }
        return lines.map { $0.map(Self.csvField).joined(separator: ",") + "\r\n" }.joined()
    }

    /// The rows as a JSON array of objects keyed by column.
    var json: String {
        JSONValue.array(rows.map { row in
            .object(Dictionary(zip(columns, row)) { _, last in last })
        }).pretty
    }

    private static func csvField(_ value: String) -> String {
        // Read by scalar: Swift takes a carriage return and a line feed together as one character.
        guard value.unicodeScalars.contains(where: { ",\"\r\n".unicodeScalars.contains($0) }) else { return value }
        return "\"" + value.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }
}

extension [Database.Table] {
    /// Largest first, then by name, so the tables worth opening lead.
    var sortedForReading: [Database.Table] {
        sorted {
            let sizes = ($0.recordCount ?? 0, $1.recordCount ?? 0)
            return sizes.0 == sizes.1 ? $0.tableName < $1.tableName : sizes.0 > sizes.1
        }
    }

    func matching(_ filter: String) -> [Database.Table] {
        guard let text = filter.trimmingCharacters(in: .whitespacesAndNewlines).filled else { return self }
        return self.filter {
            $0.tableName.localizedCaseInsensitiveContains(text) || $0.displayName?.localizedCaseInsensitiveContains(text) == true
        }
    }
}

extension [GatewayActivity.Job] {
    /// Failing jobs first, then the ones at work, then by name.
    var sortedForAttention: [GatewayActivity.Job] {
        sorted {
            let ranks = ($0.standing.rawValue, $1.standing.rawValue)
            return ranks.0 == ranks.1
                ? $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending
                : ranks.0 < ranks.1
        }
    }
}

extension GatewayActivity.Job {
    /// How a job is doing, most in need of attention first.
    enum Standing: Int {
        case failing, running, idle, off, unknown
    }

    var standing: Standing {
        if observation.lastError != nil || observation.state == "erroring" { return .failing }
        if observation.inFlight || observation.state == "running" { return .running }
        return switch observation.state {
        case "idle": .idle
        case "disabled": .off
        default: .unknown
        }
    }
}

/// One step of a watch, and the steps it takes its signal from.
struct WatchStep: Equatable {
    let id: String
    let type: String
    let inputs: [String]
    let definition: JSONValue

    /// The steps a watch's definition declares, in its order. Empty for a definition of another shape.
    static func steps(of dsl: JSONValue?) -> [WatchStep] {
        (dsl?["watch"]?["nodes"]?.elements ?? []).compactMap { node in
            guard let id = node["id"]?.text else { return nil }
            return WatchStep(
                id: id,
                type: node["type"]?.text ?? "",
                inputs: (node["inputs"]?.members.keys).map { $0.sorted() } ?? [],
                definition: node
            )
        }
    }
}

extension WatchEngine.Watch {
    /// How many journal events this watch has yet to read.
    func behind(journalHead: Int) -> Int {
        live?.cursorSeq.map { Swift.max(0, journalHead - $0) } ?? 0
    }
}
