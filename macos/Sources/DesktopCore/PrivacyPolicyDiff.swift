// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A line-by-line comparison of two privacy policy texts, the same one the web portal shows before
/// a policy is saved: removed lines, added lines and unchanged context, with the changed characters
/// of a replaced line marked, unchanged runs collapsed to a count and long results split into pages.
///
/// The comparison is a longest-common-subsequence diff bounded in size, so a whole 64 000-character
/// policy that changed everywhere still compares in bounded time: past the bound the common start and
/// end are kept and everything between them reads as removed then added.
public enum DesktopPolicyDiff {
    public enum Kind: String, Equatable, Sendable {
        case same, add, remove
    }

    /// A run of characters inside a changed line.
    public struct Span: Equatable, Sendable {
        public let kind: Kind
        public let value: String

        public init(kind: Kind, value: String) {
            self.kind = kind
            self.value = value
        }
    }

    public struct Line: Equatable, Sendable {
        public let kind: Kind
        public let oldLine: Int?
        public let newLine: Int?
        public let text: String
        /// Set on a removed line paired with the added line that replaced it, and on that added line:
        /// the character comparison of the pair. A view shows the spans of its own kind and the
        /// unchanged ones.
        public let spans: [Span]?

        public init(kind: Kind, oldLine: Int?, newLine: Int?, text: String, spans: [Span]? = nil) {
            self.kind = kind
            self.oldLine = oldLine
            self.newLine = newLine
            self.text = text
            self.spans = spans
        }

        /// The spans a row of this line shows: its own changes and the unchanged characters.
        public var visibleSpans: [Span]? {
            spans?.filter { $0.kind == .same || $0.kind == kind }
        }
    }

    public enum Row: Equatable, Sendable {
        case line(Line)
        /// Unchanged lines left out between context lines.
        case omitted(count: Int)
    }

    public struct Page: Equatable, Sendable {
        public let rows: [Row]
        public let page: Int
        public let totalPages: Int
        public let totalRows: Int
        public let added: Int
        public let removed: Int
    }

    static let maxLineCells = 250_000
    static let maxCharacterCells = 40_000
    public static let contextLines = 2
    public static let pageSize = 1000

    /// Every line of `after` against `before`.
    public static func lines(before: String, after: String) -> [Line] {
        let changes = sequence(
            before.components(separatedBy: "\n"),
            after.components(separatedBy: "\n"),
            maxCells: maxLineCells
        )
        var rows: [Line] = []
        var oldLine = 1
        var newLine = 1
        var index = 0
        while index < changes.count {
            let change = changes[index]
            if change.kind == .same {
                rows.append(Line(kind: .same, oldLine: oldLine, newLine: newLine, text: change.value))
                oldLine += 1
                newLine += 1
                index += 1
                continue
            }
            var removed: [String] = []
            var added: [String] = []
            while index < changes.count, changes[index].kind != .same {
                if changes[index].kind == .remove { removed.append(changes[index].value) } else { added.append(changes[index].value) }
                index += 1
            }
            let paired = min(removed.count, added.count)
            for pair in 0 ..< paired {
                let spans = characters(before: removed[pair], after: added[pair])
                rows.append(Line(kind: .remove, oldLine: oldLine, newLine: nil, text: removed[pair], spans: spans))
                oldLine += 1
                rows.append(Line(kind: .add, oldLine: nil, newLine: newLine, text: added[pair], spans: spans))
                newLine += 1
            }
            for text in removed.dropFirst(paired) {
                rows.append(Line(kind: .remove, oldLine: oldLine, newLine: nil, text: text))
                oldLine += 1
            }
            for text in added.dropFirst(paired) {
                rows.append(Line(kind: .add, oldLine: nil, newLine: newLine, text: text))
                newLine += 1
            }
        }
        return rows
    }

    /// The comparison with unchanged runs longer than the context collapsed; every changed line stays.
    public static func compact(before: String, after: String, context: Int = contextLines) -> [Row] {
        let all = lines(before: before, after: after)
        var rows: [Row] = []
        var index = 0
        while index < all.count {
            guard all[index].kind == .same else {
                rows.append(.line(all[index]))
                index += 1
                continue
            }
            let start = index
            while index < all.count, all[index].kind == .same { index += 1 }
            let run = all[start ..< index]
            if run.count <= context * 2 + 1 {
                rows.append(contentsOf: run.map(Row.line))
            } else {
                rows.append(contentsOf: run.prefix(context).map(Row.line))
                rows.append(.omitted(count: run.count - context * 2))
                rows.append(contentsOf: run.suffix(context).map(Row.line))
            }
        }
        return rows
    }

    /// One page of the collapsed comparison. A page out of range is clamped.
    public static func page(before: String, after: String, page: Int = 0, pageSize: Int = pageSize) -> Page {
        let rows = compact(before: before, after: after)
        let totalPages = max(1, (rows.count + pageSize - 1) / pageSize)
        let current = min(max(0, page), totalPages - 1)
        let slice = Array(rows.dropFirst(current * pageSize).prefix(pageSize))
        var added = 0
        var removed = 0
        for case let .line(line) in rows {
            if line.kind == .add { added += 1 } else if line.kind == .remove { removed += 1 }
        }
        return Page(rows: slice, page: current, totalPages: totalPages, totalRows: rows.count, added: added, removed: removed)
    }

    /// The character comparison of one replaced line.
    public static func characters(before: String, after: String) -> [Span] {
        let old = Array(before)
        let new = Array(after)
        if let precise = lcs(old, new, maxCells: maxCharacterCells) {
            return merged(precise.map { Span(kind: $0.kind, value: String($0.value)) })
        }
        let (prefix, suffix) = commonEdges(old, new)
        var spans: [Span] = []
        if prefix > 0 { spans.append(Span(kind: .same, value: String(old[..<prefix]))) }
        if old.count > prefix + suffix { spans.append(Span(kind: .remove, value: String(old[prefix ..< old.count - suffix]))) }
        if new.count > prefix + suffix { spans.append(Span(kind: .add, value: String(new[prefix ..< new.count - suffix]))) }
        if suffix > 0 { spans.append(Span(kind: .same, value: String(old[(old.count - suffix)...]))) }
        return spans
    }

    // MARK: - Sequence comparison

    struct Change<Element> {
        let kind: Kind
        let value: Element
    }

    static func sequence<Element: Equatable>(_ before: [Element], _ after: [Element], maxCells: Int) -> [Change<Element>] {
        if let precise = lcs(before, after, maxCells: maxCells) { return precise }
        let (prefix, suffix) = commonEdges(before, after)
        return before[..<prefix].map { Change(kind: .same, value: $0) }
            + before[prefix ..< before.count - suffix].map { Change(kind: .remove, value: $0) }
            + after[prefix ..< after.count - suffix].map { Change(kind: .add, value: $0) }
            + before[(before.count - suffix)...].map { Change(kind: .same, value: $0) }
    }

    static func commonEdges<Element: Equatable>(_ before: [Element], _ after: [Element]) -> (prefix: Int, suffix: Int) {
        var prefix = 0
        while prefix < before.count, prefix < after.count, before[prefix] == after[prefix] { prefix += 1 }
        var suffix = 0
        while suffix < before.count - prefix, suffix < after.count - prefix,
              before[before.count - 1 - suffix] == after[after.count - 1 - suffix] { suffix += 1 }
        return (prefix, suffix)
    }

    /// The longest-common-subsequence edit script, or nil when the table would exceed `maxCells`.
    /// Ties prefer a removal first, so a replaced line reads as its old text then its new text.
    static func lcs<Element: Equatable>(_ before: [Element], _ after: [Element], maxCells: Int) -> [Change<Element>]? {
        let rows = before.count
        let columns = after.count
        guard rows * columns <= maxCells else { return nil }
        let width = columns + 1
        var table = [UInt32](repeating: 0, count: (rows + 1) * width)
        if rows > 0, columns > 0 {
            for left in stride(from: rows - 1, through: 0, by: -1) {
                for right in stride(from: columns - 1, through: 0, by: -1) {
                    let offset = left * width + right
                    table[offset] = before[left] == after[right]
                        ? table[(left + 1) * width + right + 1] + 1
                        : max(table[(left + 1) * width + right], table[offset + 1])
                }
            }
        }
        var changes: [Change<Element>] = []
        changes.reserveCapacity(rows + columns)
        var left = 0
        var right = 0
        while left < rows, right < columns {
            if before[left] == after[right] {
                changes.append(Change(kind: .same, value: before[left]))
                left += 1
                right += 1
            } else if table[(left + 1) * width + right] >= table[left * width + right + 1] {
                changes.append(Change(kind: .remove, value: before[left]))
                left += 1
            } else {
                changes.append(Change(kind: .add, value: after[right]))
                right += 1
            }
        }
        while left < rows {
            changes.append(Change(kind: .remove, value: before[left]))
            left += 1
        }
        while right < columns {
            changes.append(Change(kind: .add, value: after[right]))
            right += 1
        }
        return changes
    }

    /// Adjacent character spans of one kind joined, so a changed word is one highlighted run.
    static func merged(_ spans: [Span]) -> [Span] {
        var result: [Span] = []
        for span in spans {
            if let last = result.last, last.kind == span.kind {
                result[result.count - 1] = Span(kind: span.kind, value: last.value + span.value)
            } else {
                result.append(span)
            }
        }
        return result
    }
}
