// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What two texts of a policy say differently, as the owner thinks of it: the rules of its tables that were added,
/// taken away or decided another way, and how much of the text around them changed. Android compares them the same way.
struct PrivacyPolicyChanges: Equatable, Sendable {
    enum Kind: Equatable, Sendable { case added, removed, changed }

    struct Rule: Equatable, Identifiable, Sendable {
        let id: String
        let kind: Kind
        let name: String
        /// Its decisions, or for a changed rule only those that differ: "Summary: Allow → Deny".
        let detail: String
    }

    let rules: [Rule]
    let addedLines: Int
    let removedLines: Int
    /// The texts differ, and nothing above says how: the rules or lines only moved.
    let onlyMoved: Bool

    init(before: String, after: String) {
        let (old, oldText) = Self.read(before)
        let (new, newText) = Self.read(after)
        let known = Dictionary(uniqueKeysWithValues: old.map { ($0.id, $0) })
        let kept = Set(new.map(\.id))
        rules = old.filter { !kept.contains($0.id) }.map { $0.whole(.removed) } + new.compactMap { row in
            guard let was = known[row.id] else { return row.whole(.added) }
            return row.changed(from: was)
        }
        let text = PrivacyPolicyDiff.page(before: oldText, after: newText)
        addedLines = text.added
        removedLines = text.removed
        onlyMoved = before != after && rules.isEmpty && text.added == 0 && text.removed == 0
    }

    /// How much of the text outside the rules changed; nil when none did.
    var wording: String? {
        if onlyMoved { return String(localized: "Only the order or spacing changed.") }
        let counts = [
            addedLines > 0 ? String(localized: "Added \(addedLines)") : nil,
            removedLines > 0 ? String(localized: "Removed \(removedLines)") : nil,
        ].compactMap { $0 }
        return counts.isEmpty ? nil : counts.joined(separator: " · ")
    }

    // MARK: - Reading a policy's tables

    private struct Row {
        /// The rule's name with how many rules of that name came before it.
        let id: String
        let name: String
        let columns: [String]
        let cells: [String]

        func whole(_ kind: Kind) -> Rule {
            Rule(id: "\(kind):\(id)", kind: kind, name: name, detail: cells.joined(separator: " · "))
        }

        func changed(from old: Row) -> Rule? {
            guard cells != old.cells else { return nil }
            let parts = (0 ..< max(cells.count, old.cells.count)).compactMap { index -> String? in
                let was = index < old.cells.count ? old.cells[index] : "–"
                let now = index < cells.count ? cells[index] : "–"
                guard was != now else { return nil }
                let column = index < columns.count ? columns[index] : ""
                return (column.isEmpty ? "" : column + ": ") + "\(was) → \(now)"
            }
            return Rule(id: "changed:\(id)", kind: .changed, name: name, detail: parts.joined(separator: "\n"))
        }
    }

    /// The rules of every table, and the text without them.
    private static func read(_ text: String) -> (rows: [Row], rest: String) {
        let lines = text.components(separatedBy: "\n")
        var rows: [Row] = []
        var rest: [String] = []
        var seen: [String: Int] = [:]
        var columns: [String]?
        for (index, line) in lines.enumerated() {
            guard let cells = cells(line) else {
                columns = nil
                rest.append(line)
                continue
            }
            if isRule(cells) {
                columns = index > 0 ? self.cells(lines[index - 1]) : nil
                rest.append(line)
            } else if let columns, let name = cells.first {
                let count = seen[name, default: 0]
                seen[name] = count + 1
                rows.append(Row(
                    id: "\(name)#\(count)",
                    name: name,
                    columns: Array(columns.dropFirst()),
                    cells: Array(cells.dropFirst())
                ))
            } else {
                rest.append(line)
            }
        }
        return (rows, rest.joined(separator: "\n"))
    }

    private static func cells(_ line: String) -> [String]? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.count > 1, trimmed.hasPrefix("|"), trimmed.hasSuffix("|") else { return nil }
        return trimmed.dropFirst().dropLast().components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
    }

    /// The line of dashes under a table's column names.
    private static func isRule(_ cells: [String]) -> Bool {
        cells.allSatisfy { !$0.isEmpty && $0.allSatisfy { "-:".contains($0) } }
    }
}
