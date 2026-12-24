// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// MARK: - One answer of the table

extension PrivacyPolicySections {
    /// The answers one cell can be given, always including the one it has.
    public func choices(for row: Row, _ column: Column) -> [Decision] {
        Decision.allCases.filter { decision in
            if decision == row[column] { return true }
            if column == .existence, decision == .reduce { return false }
            guard row.isCredentials else { return true }
            if column == .exact { return decision == .approve || decision == .deny }
            return decision != .approve || asksForCredentials
        }
    }

    /// The policy with one cell of its table changed and nothing else, or nil when that cannot be done: no such row, an
    /// answer the column does not have, or a credentials cell that would contradict the clause, which is changed with
    /// `settingCredentialApproval` instead.
    public func setting(_ label: String, _ column: Column, to decision: Decision) -> String? {
        guard let row = rows?.first(where: { $0.label == label }), choices(for: row, column).contains(decision)
        else { return nil }
        let next = Self.write(text.policyUnits, row, [column: decision]).policyString
        if row.isCredentials, credentialsAgree, !PrivacyPolicySections(next).credentialsAgree { return nil }
        return next
    }

    private static func write(_ units: PolicyUnits, _ row: Row, _ decisions: [Column: Decision]) -> PolicyUnits {
        var next = units
        // From the last cell to the first, so the places of the others stay true.
        for column in Column.allCases.reversed() {
            guard let decision = decisions[column], decision != row[column], let place = row.cells[column] else { continue }
            next.replaceSubrange(place, with: decision.words.policyUnits)
        }
        return next
    }
}

// MARK: - Credentials

extension PrivacyPolicySections {
    /// The policy with credentials asked about, or blocked outright, everywhere it says so: the clause the gateway
    /// follows, the sentence that describes it, and the credentials row. Nil when the words cannot be found where they
    /// can be changed safely.
    public func settingCredentialApproval(_ asks: Bool) -> String? {
        guard let rows else { return nil }
        var next = text.policyUnits
        if let row = rows.first(where: \.isCredentials) {
            next = Self.write(next, row, Self.credentialDecisions(row, asks: asks))
        }
        next = asks
            ? Self.fileClause(next.replacingFirst(Credentials.denySentence, with: Credentials.approvalSentence))
            : Self.dropClause(next).replacingFirst(Credentials.approvalSentence, with: Credentials.denySentence)
        let result = PrivacyPolicySections(next.policyString)
        return result.rows != nil && result.asksForCredentials == asks && result.credentialsAgree ? result.text : nil
    }

    private static func credentialDecisions(_ row: Row, asks: Bool) -> [Column: Decision] {
        if asks {
            let deniedThroughout = Column.allCases.allSatisfy { row[$0] == .deny }
            return deniedThroughout ? [.existence: .approve, .summary: .approve, .exact: .approve] : [.exact: .approve]
        }
        let tighten = { (decision: Decision) in decision == .approve ? .deny : decision }
        return [.existence: tighten(row.existence), .summary: tighten(row.summary), .exact: .deny]
    }

    private static func approvalSection(_ lines: [PolicyUnits]) -> Range<Int>? {
        guard let heading = lines.firstIndex(where: { $0.trimmedPolicyText == Credentials.heading }) else { return nil }
        return heading ..< (lines[(heading + 1)...].firstIndex(where: isHeading) ?? lines.count)
    }

    /// Adds the clause after the approval requirements already there, or under a new heading at the end.
    private static func fileClause(_ units: PolicyUnits) -> PolicyUnits {
        if asksForCredentials(units) { return units }
        var lines = units.policyLines
        guard let section = approvalSection(lines) else {
            let end: PolicyUnits = units.containsText([.carriageReturn, .newline]) ? [.carriageReturn] : []
            while let last = lines.last, last.trimmedPolicyText.isEmpty {
                lines.removeLast()
            }
            return (lines + [end, Credentials.heading + end, end, Credentials.clause + end, []]).joinedPolicyLines
        }
        let end: PolicyUnits = lines[section.lowerBound].last == .carriageReturn ? [.carriageReturn] : []
        var at = section.upperBound
        while at > section.lowerBound + 1, lines[at - 1].trimmedPolicyText.isEmpty {
            at -= 1
        }
        lines.insert(Credentials.clause + end, at: at)
        return lines.joinedPolicyLines
    }

    /// Takes the clause out, and its section with it when that held nothing else.
    private static func dropClause(_ units: PolicyUnits) -> PolicyUnits {
        let lines = units.policyLines
        let kept = lines.filter { ![Credentials.clause, Credentials.legacyClause].contains($0.withoutCarriageReturn) }
        if kept.count == lines.count { return units }
        guard let section = approvalSection(kept),
              kept[section].dropFirst().allSatisfy(\.trimmedPolicyText.isEmpty) else { return kept.joinedPolicyLines }
        var start = section.lowerBound
        while start > 0, kept[start - 1].trimmedPolicyText.isEmpty {
            start -= 1
        }
        var rest = Array(kept[..<start] + kept[section.upperBound...])
        if section.upperBound == kept.count { rest.append([]) }
        return rest.joinedPolicyLines
    }
}

// MARK: - The words of a section

extension PrivacyPolicySections {
    /// What putting typed words in place of a section comes to.
    public struct Edit: Equatable, Sendable {
        public let text: String
        /// Whether the edit itself turns the asking about credentials on or off, because it adds or removes the clause.
        public let asks: Bool?
        /// With `asks`, the text with everything else that speaks of credentials brought into line.
        public let together: String?
    }

    /// Nil when `text` no longer holds that section where it was read.
    public static func edit(_ text: String, _ section: Section, typed: String) -> Edit? {
        guard let next = replace(text, section, typed: typed) else { return nil }
        let asks = asksForCredentials(next.policyUnits)
        guard asks != asksForCredentials(text.policyUnits) else { return Edit(text: next, asks: nil, together: nil) }
        return Edit(text: next, asks: asks, together: PrivacyPolicySections(next).settingCredentialApproval(asks))
    }

    static func replace(_ text: String, _ section: Section, typed: String) -> String? {
        let units = text.policyUnits
        guard section.end <= units.count, units[section.start ..< section.end].elementsEqual(section.text.utf16)
        else { return nil }
        let words = keepingLineEndings(of: section.body, typed: typed, document: text).policyUnits
        return units.replacing(section.start ..< section.bodyEnd, with: words).policyString
    }

    /// `original` as retyped in a text field. A field may hand every line ending back as the same character, so the
    /// lines that still say what they said keep the ending they had, and a text nobody changed comes back unchanged.
    public static func keepingLineEndings(of original: String, typed: String, document: String? = nil) -> String {
        let before = linesWithEndings(original)
        let after = linesWithEndings(typed)
        let shorter = min(before.count, after.count)
        var head = 0
        while head < shorter, before[head].words == after[head].words {
            head += 1
        }
        var tail = 0
        while tail < shorter - head, before[before.count - 1 - tail].words == after[after.count - 1 - tail].words {
            tail += 1
        }
        let first = linesWithEndings(document ?? original)[0].ending
        let usual = first.isEmpty ? [UInt16.newline] : first
        var next: PolicyUnits = []
        for (index, line) in after.enumerated() {
            next += line.words
            guard index < after.count - 1 else { break }
            let fromEnd = after.count - index
            let kept = index < head ? before[index].ending : fromEnd <= tail ? before[before.count - fromEnd].ending : []
            next += kept.isEmpty ? usual : kept
        }
        return next.policyString
    }

    private static func linesWithEndings(_ text: String) -> [(words: PolicyUnits, ending: PolicyUnits)] {
        let units = text.policyUnits
        var lines: [(words: PolicyUnits, ending: PolicyUnits)] = []
        var start = 0
        var at = 0
        while at < units.count {
            guard units[at] == .newline || units[at] == .carriageReturn else {
                at += 1
                continue
            }
            let isPair = units[at] == .carriageReturn && at + 1 < units.count && units[at + 1] == .newline
            let end = at + (isPair ? 2 : 1)
            lines.append((PolicyUnits(units[start ..< at]), PolicyUnits(units[at ..< end])))
            start = end
            at = end
        }
        lines.append((PolicyUnits(units[start...]), []))
        return lines
    }
}
