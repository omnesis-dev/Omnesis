// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A privacy policy read as sections, so it can be edited a part at a time.
///
/// The whole text stays the only thing a policy is. Sections are consecutive ranges of it that together cover every
/// character, so putting them back together gives the same text, and an edit replaces only what it is about.
///
/// The rules table and the credentials clause follow the gateway's grammar. The portal, the Android app and the Linux
/// and Windows apps each carry the same reader, and all of them are held to `wire-fixtures/privacy-policy-sections.json`.
public struct PrivacyPolicySections: Equatable, Sendable {
    public enum Column: String, CaseIterable, Identifiable, Sendable {
        case existence, summary, exact

        public var id: String {
            rawValue
        }
    }

    public enum Decision: String, CaseIterable, Identifiable, Sendable {
        case allow, reduce, approve, deny

        public var id: String {
            rawValue
        }

        /// The words a policy says it with.
        var words: String {
            switch self {
            case .allow: "Allow"
            case .reduce: "Release with reductions"
            case .approve: "Approval required"
            case .deny: "Deny"
            }
        }
    }

    /// One kind of information, what may leave of it, and where each answer stands in the text.
    public struct Row: Equatable, Identifiable, Sendable {
        public let label: String
        public let existence: Decision
        public let summary: Decision
        public let exact: Decision
        let cells: [Column: Range<Int>]

        public var id: String {
            label
        }

        public subscript(column: Column) -> Decision {
            switch column {
            case .existence: existence
            case .summary: summary
            case .exact: exact
            }
        }

        public var isCredentials: Bool {
            label == Credentials.rowLabel
        }
    }

    struct Table: Equatable {
        let start: Int
        let end: Int
        let rows: [Row]
    }

    public struct Section: Equatable, Identifiable, Sendable {
        public let isTable: Bool
        /// Its heading, or nil when it has none of its own.
        public let title: String?
        /// The first lines under the heading, without their Markdown marks.
        public let preview: String
        let start: Int
        /// Where its words end and the blank lines that set it apart begin.
        let bodyEnd: Int
        let end: Int
        let text: String

        public var id: Int {
            start
        }

        /// The words its page shows.
        public var body: String {
            PolicyUnits(text.policyUnits.prefix(bodyEnd - start)).policyString
        }

        /// Whether it holds the line the gateway looks for.
        public var holdsCredentialClause: Bool {
            PrivacyPolicySections.asksForCredentials(text.policyUnits)
        }

        /// Whether it only describes what happens to credentials.
        public var describesCredentials: Bool {
            let units = text.policyUnits
            return units.containsText(Credentials.denySentence) || units.containsText(Credentials.approvalSentence)
        }
    }

    public let text: String
    /// The kinds of information, or nil when the rules cannot be read and the policy is edited as text only.
    public var rows: [Row]? {
        table?.rows
    }

    public let sections: [Section]
    /// Whether an answer holding a credential waits for the owner's approval, rather than being blocked.
    public let asksForCredentials: Bool
    /// Whether the table and the written rules say about credentials what the gateway does.
    public let credentialsAgree: Bool
    let table: Table?

    public init(_ text: String) {
        let units = text.policyUnits
        let table = Self.readTable(units)
        let asks = Self.asksForCredentials(units)
        self.text = text
        self.table = table
        sections = Self.readSections(units, table: table)
        asksForCredentials = asks
        credentialsAgree = Self.agrees(units, asks: asks, row: table?.rows.first(where: \.isCredentials))
    }

    /// The exact words the gateway looks for. While the clause is in a policy, an answer holding a password, code or
    /// key waits for the owner's approval; once it is gone or reworded, such an answer is blocked.
    enum Credentials {
        static let rowLabel = "Passwords, authentication codes, tokens, private keys, and recovery codes"
        static let heading = "## Always requires approval".policyUnits
        static let clause = """
        - **Credential release**: Approval is required for every request; a prior approval never applies to a later release.
        """.policyUnits
        /// An earlier wording, which the gateway turns into `clause` when it saves.
        static let legacyClause = """
        - **Credential release**: Approval is required for every request, and standing allowances never apply.
        """.policyUnits
        static let denySentence = "Credentials are blocked outright and cannot be released even with approval.".policyUnits
        static let approvalSentence = """
        Credentials are held for your approval of the exact answer, one request at a time.
        """.policyUnits
    }

    static func asksForCredentials(_ units: PolicyUnits) -> Bool {
        units.containsText(Credentials.clause) || units.containsText(Credentials.legacyClause)
    }

    /// The gateway follows the clause alone.
    private static func agrees(_ units: PolicyUnits, asks: Bool, row: Row?) -> Bool {
        if asks { return (row == nil || row?.exact == .approve) && !units.containsText(Credentials.denySentence) }
        let promises = row.map { $0.exact != .deny || $0.existence == .approve || $0.summary == .approve } ?? false
        return !promises && !units.containsText(Credentials.approvalSentence)
    }
}

// MARK: - The rules table

extension PrivacyPolicySections {
    private static let header = "| Information | Existence | Summary | Exact or original |".policyUnits

    /// The cells of a table row with where each stands in the line, or nil when it is not a row.
    private static func splitRow(_ line: PolicyUnits) -> [(units: PolicyUnits, at: Int)]? {
        let cells = line.split(separator: .bar, omittingEmptySubsequences: false)
        guard cells.count == 6, cells[0].isEmpty, cells[5].allSatisfy(\.isPolicyWhitespace) else { return nil }
        return cells[1 ... 4].map { (Array($0), $0.startIndex) }
    }

    private static func isSeparator(_ cell: PolicyUnits) -> Bool {
        var dashes = cell.trimmedPolicyText[...]
        let colon = UInt16(58)
        if dashes.first == colon { dashes = dashes.dropFirst() }
        if dashes.last == colon { dashes = dashes.dropLast() }
        return dashes.count >= 3 && dashes.allSatisfy { $0 == 45 }
    }

    private static func readRow(_ line: PolicyUnits, start: Int) -> Row? {
        guard let cells = splitRow(line) else { return nil }
        let label = cells[0].units.trimmedPolicyText.policyString.precomposedStringWithCanonicalMapping
        guard !label.isEmpty else { return nil }
        var decisions: [Decision] = []
        var places: [Column: Range<Int>] = [:]
        for (column, cell) in zip(Column.allCases, cells.dropFirst()) {
            let words = cell.units.trimmedPolicyText
            guard let decision = Decision.allCases.first(where: {
                $0.words.lowercased().policyUnits == words.policyString.lowercased().policyUnits
            }), column != .existence || decision != .reduce else { return nil }
            let from = start + cell.at + (cell.units.firstIndex { !$0.isPolicyWhitespace } ?? 0)
            places[column] = from ..< from + words.count
            decisions.append(decision)
        }
        return Row(label: label, existence: decisions[0], summary: decisions[1], exact: decisions[2], cells: places)
    }

    /// The one rules table of a policy, or nil when there is none, several, or one that cannot be read.
    private static func readTable(_ units: PolicyUnits) -> Table? {
        guard let start = units.firstPlace(of: header),
              units.firstPlace(of: header, from: start + header.count) == nil else { return nil }
        let lines = PolicyUnits(units[start...]).policyLines
        guard lines.count >= 3, let separator = splitRow(lines[1]), separator.allSatisfy({ isSeparator($0.units) })
        else { return nil }
        var rows: [Row] = []
        var end = start + lines[0].count + 1 + lines[1].count
        for line in lines.dropFirst(2) {
            guard line.first == .bar else { break }
            guard let row = readRow(line, start: end + 1), !rows.contains(where: { $0.label == row.label }) else { return nil }
            rows.append(row)
            end += 1 + line.count
        }
        return rows.isEmpty ? nil : Table(start: start, end: end, rows: rows)
    }
}

// MARK: - The sections around it

extension PrivacyPolicySections {
    static func isHeading(_ line: PolicyUnits) -> Bool {
        let marks = line.drop(while: \.isPolicyWhitespace)
        let hashes = marks.prefix { $0 == .hash }.count
        guard marks.startIndex <= 3, (1 ... 6).contains(hashes) else { return false }
        return marks.dropFirst(hashes).first?.isPolicyWhitespace == true
    }

    private struct Fence {
        let mark: UInt16
        let length: Int
        let rest: PolicyUnits

        init?(_ line: PolicyUnits) {
            let marks = line.drop { $0 == .space }
            guard marks.startIndex <= 3, let mark = marks.first, mark == 96 || mark == 126 else { return nil }
            length = marks.prefix { $0 == mark }.count
            rest = Array(marks.dropFirst(length))
            self.mark = mark
            let endsLine: Set<UInt16> = [.carriageReturn, 0x2028, 0x2029]
            guard length >= 3, !rest.contains(where: endsLine.contains) else { return nil }
        }
    }

    /// Where each heading outside a code fence starts.
    private static func headingStarts(_ units: PolicyUnits) -> [Int] {
        var starts: [Int] = []
        var open: Fence?
        var at = 0
        for line in units.policyLines {
            let fence = Fence(line.withoutCarriageReturn)
            if let inside = open {
                if let fence, fence.mark == inside.mark, fence.length >= inside.length, fence.rest.trimmedPolicyText.isEmpty {
                    open = nil
                }
            } else if let fence, fence.mark != 96 || !fence.rest.contains(96) {
                open = fence
            } else if isHeading(line) {
                starts.append(at)
            }
            at += line.count + 1
        }
        return starts
    }

    private static func readSections(_ units: PolicyUnits, table: Table?) -> [Section] {
        var cuts: Set<Int> = [0, units.count]
        for start in headingStarts(units) where table.map({ start < $0.start || start > $0.end }) ?? true {
            cuts.insert(start)
        }
        if let table {
            cuts.insert(table.start)
            cuts.insert(blankLinesEnd(units, from: table.end))
        }
        let edges = cuts.sorted()
        var pieces: [(range: Range<Int>, isTable: Bool)] = []
        for (start, end) in zip(edges, edges.dropFirst()) {
            let isTable = start == table?.start
            // Blank lines belong to the section they follow, or to the first one there is.
            if let before = pieces.last, PolicyUnits(units[start ..< end]).isBlankPolicyText {
                pieces[pieces.count - 1].range = before.range.lowerBound ..< end
            } else if let before = pieces.last, PolicyUnits(units[before.range]).isBlankPolicyText {
                pieces[pieces.count - 1] = (before.range.lowerBound ..< end, isTable)
            } else {
                pieces.append((start ..< end, isTable))
            }
        }
        return pieces.enumerated().map { index, piece in
            describe(units, piece.range, tableEnd: piece.isTable ? table?.end : nil, first: index == 0)
        }
    }

    /// Past the blank lines at a place, up to the last line feed among them.
    private static func blankLinesEnd(_ units: PolicyUnits, from start: Int) -> Int {
        var end = start
        for at in start ..< units.count {
            guard units[at].isPolicyBlank else { break }
            if units[at] == .newline { end = at + 1 }
        }
        return end
    }

    private static func describe(_ units: PolicyUnits, _ range: Range<Int>, tableEnd: Int?, first: Bool) -> Section {
        let own = PolicyUnits(units[range])
        if let tableEnd {
            return Section(
                isTable: true,
                title: nil,
                preview: "",
                start: range.lowerBound,
                bodyEnd: tableEnd,
                end: range.upperBound,
                text: own.policyString
            )
        }
        var lines = own.policyLines[...]
        while lines.count > 1, let line = lines.first, line.isBlankPolicyText {
            lines = lines.dropFirst()
        }
        let heading = lines.first.flatMap { isHeading($0) ? $0.trimmedPolicyText : nil }
        // The policy's own title says nothing about what its first section holds.
        let isTitle = first && heading?.dropFirst().first != .hash
        return Section(
            isTable: false,
            title: heading.flatMap { isTitle ? nil : titleText($0) },
            preview: preview(heading == nil ? lines : lines.dropFirst()),
            start: range.lowerBound,
            bodyEnd: range.lowerBound + bodyLength(own),
            end: range.upperBound,
            text: own.policyString
        )
    }

    private static func titleText(_ heading: PolicyUnits) -> String {
        var words = heading.drop { $0 == .hash }
        while words.last == .hash {
            words = words.dropLast()
        }
        return PolicyUnits(words).trimmedPolicyText.policyString
    }

    private static func bodyLength(_ own: PolicyUnits) -> Int {
        let trailing = own.lastIndex { !$0.isPolicyBlank }.map { $0 + 1 } ?? 0
        return own[trailing...].firstIndex { $0 == .newline || $0 == .carriageReturn } ?? own.count
    }

    private static func preview(_ lines: ArraySlice<PolicyUnits>) -> String {
        let marks = ["```".policyUnits, "~~~".policyUnits]
        return lines.lazy
            .map(\.trimmedPolicyText)
            .filter { line in !line.isEmpty && !marks.contains { line.starts(with: $0) } }
            .prefix(3)
            .map { plain($0).policyString }
            .joined(separator: " ")
    }

    /// A line without its list mark and bold marks.
    private static func plain(_ line: PolicyUnits) -> PolicyUnits {
        let digits = line.prefix { (48 ... 57).contains($0) }.count
        let mark = digits > 0 ? line.dropFirst(digits).first : line.first
        let isMark = mark.map { (digits > 0 ? ".)" : "-*+").utf16.contains($0) } ?? false
        let after = line.dropFirst(digits + 1)
        var words = isMark && after.first == .space ? PolicyUnits(after.drop { $0 == .space }) : line
        while words.containsText("**".policyUnits) {
            words = words.replacingFirst("**".policyUnits, with: [])
        }
        return words.map { $0 == .carriageReturn ? .space : $0 }
    }
}
