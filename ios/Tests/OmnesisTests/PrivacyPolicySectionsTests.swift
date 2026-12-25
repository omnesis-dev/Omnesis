// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What `wire-fixtures/privacy-policy-sections.json` holds.
private struct SectionsFixture: Decodable {
    struct Splice: Decodable {
        let at: Int
        let remove: Int
        let insert: String

        func applied(to text: String) -> String {
            text.policyUnits.replacing(at ..< at + remove, with: insert.policyUnits).policyString
        }
    }

    struct Section: Decodable {
        let kind: String
        let title: String?
        let preview: String
        let start: Int
        let bodyEnd: Int
        let end: Int
    }

    struct Row: Decodable { let label, existence, summary, exact: String }
    struct Credentials: Decodable { let asks, agree: Bool }
    struct Decision: Decodable { let label, column, decision: String
        let result: Splice?
    }

    struct Approval: Decodable { let asks: Bool
        let result: Splice?
    }

    struct Typed: Decodable { let section: Int
        let typed: String
        let result: Splice?
    }

    struct Policy: Decodable {
        let name: String
        let text: String
        let sections: [Section]
        let rows: [Row]?
        let credentials: Credentials
        let decisions: [Decision]
        let credentialApproval: [Approval]
        let typed: [Typed]
    }

    let credentialWords: [String: String]
    let policies: [Policy]
}

/// Every client reads and edits the same policies the same way; the portal's tests hold it to the same file.
final class PrivacyPolicySectionsTests: XCTestCase {
    private static func fixture() throws -> SectionsFixture {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .appendingPathComponent("wire-fixtures/privacy-policy-sections.json")
        return try JSONDecoder().decode(SectionsFixture.self, from: Data(contentsOf: file))
    }

    private func policy(_ name: String) throws -> String {
        try XCTUnwrap(Self.fixture().policies.first { $0.name == name }).text
    }

    private func assertSame(_ found: String?, _ expected: String?, _ message: String, line: UInt = #line) {
        XCTAssertEqual(found.map { Array($0.utf8) }, expected.map { Array($0.utf8) }, message, line: line)
    }

    private func joined(_ policy: PrivacyPolicySections) -> String {
        policy.sections.map(\.text).joined()
    }

    func testCredentialWordsAreTheGateways() throws {
        let words = try Self.fixture().credentialWords
        XCTAssertEqual(words, [
            "rowLabel": PrivacyPolicySections.Credentials.rowLabel,
            "heading": PrivacyPolicySections.Credentials.heading.policyString,
            "clause": PrivacyPolicySections.Credentials.clause.policyString,
            "legacyClause": PrivacyPolicySections.Credentials.legacyClause.policyString,
            "denySentence": PrivacyPolicySections.Credentials.denySentence.policyString,
            "approvalSentence": PrivacyPolicySections.Credentials.approvalSentence.policyString,
        ])
    }

    func testReadsEveryPolicyAsEveryClientDoes() throws {
        for expected in try Self.fixture().policies {
            let policy = PrivacyPolicySections(expected.text)
            assertSame(joined(policy), expected.text, expected.name)
            XCTAssertEqual(policy.sections.count, expected.sections.count, expected.name)
            for (section, want) in zip(policy.sections, expected.sections) {
                XCTAssertEqual(section.isTable, want.kind == "table", expected.name)
                XCTAssertEqual(section.title, want.title, expected.name)
                assertSame(section.preview, want.preview, expected.name)
                XCTAssertEqual([section.start, section.bodyEnd, section.end], [want.start, want.bodyEnd, want.end], expected.name)
            }
            XCTAssertEqual(
                policy.rows?.map { [$0.label, $0.existence.rawValue, $0.summary.rawValue, $0.exact.rawValue] },
                expected.rows?.map { [$0.label, $0.existence, $0.summary, $0.exact] },
                expected.name
            )
            XCTAssertEqual(policy.asksForCredentials, expected.credentials.asks, expected.name)
            XCTAssertEqual(policy.credentialsAgree, expected.credentials.agree, expected.name)
        }
    }

    func testEditsEveryPolicyAsEveryClientDoes() throws {
        for expected in try Self.fixture().policies {
            let policy = PrivacyPolicySections(expected.text)
            for change in expected.decisions {
                let column = try XCTUnwrap(PrivacyPolicySections.Column(rawValue: change.column))
                let decision = try XCTUnwrap(PrivacyPolicySections.Decision(rawValue: change.decision))
                assertSame(
                    policy.setting(change.label, column, to: decision),
                    change.result?.applied(to: expected.text),
                    "\(expected.name): \(change.label) \(change.column) \(change.decision)"
                )
            }
            for change in expected.credentialApproval {
                assertSame(
                    policy.settingCredentialApproval(change.asks),
                    change.result?.applied(to: expected.text),
                    "\(expected.name): asks \(change.asks)"
                )
            }
            for change in expected.typed {
                assertSame(
                    PrivacyPolicySections.replace(expected.text, policy.sections[change.section], typed: change.typed),
                    change.result?.applied(to: expected.text),
                    "\(expected.name): section \(change.section)"
                )
            }
        }
    }

    /// Repeatable texts made of the pieces a policy goes wrong on.
    private func hostileTexts(_ count: Int) -> [String] {
        let words = PrivacyPolicySections.Credentials.self
        let table = "| Information | Existence | Summary | Exact or original |\n| --- | --- | --- | --- |\n"
        let pieces = [
            "\n", "\r\n", "\r", "\n\n", " ", "\t", "# One\n", "## Two\r\n", "### \n", "#not\n", "```\n", "```js\n", "~~~~\n",
            "~~~\n", "words", "Cafe\u{301} 🎧\n", "\u{301}", "\u{A0}\u{2028}", "|", table,
            "\(table)| Recipes | Allow | Deny | Deny |\n", "| Music |  allow | RELEASE WITH REDUCTIONS|Deny |\r\n",
            "| \(words.rowLabel) | Deny | Deny | Approval required |\n", "\(words.heading.policyString)\n",
            "\(words.clause.policyString)\n", words.denySentence.policyString, words.approvalSentence.policyString,
        ]
        var seed = 7
        func next(_ below: Int) -> Int {
            seed = (seed * 1_103_515_245 + 12345) % 2_147_483_648
            return (seed >> 8) % below
        }
        return (0 ..< count).map { _ in (0 ..< next(14)).map { _ in pieces[next(pieces.count)] }.joined() }
    }

    func testAnyTextComesBackAsItWasAndAChoiceChangesOnlyItsCell() throws {
        let texts = try Self.fixture().policies.map(\.text) + hostileTexts(1500)
        var tables = 0
        for text in texts {
            let policy = PrivacyPolicySections(text)
            assertSame(joined(policy), text, "joined")
            for section in policy.sections where !section.isTable {
                assertSame(PrivacyPolicySections.replace(text, section, typed: section.body), text, "unchanged")
                // A field may turn every ending into a line feed.
                let field = section.body.unicodeScalars.reduce(into: (text: "", last: UnicodeScalar(" "))) { shown, scalar in
                    if scalar == "\r" || scalar == "\n" {
                        if !(scalar == "\n" && shown.last == "\r") { shown.text.unicodeScalars.append("\n") }
                    } else {
                        shown.text.unicodeScalars.append(scalar)
                    }
                    shown.last = scalar
                }
                assertSame(PrivacyPolicySections.replace(text, section, typed: field.text), text, "retyped by a field")
            }
            tables += policy.rows == nil ? 0 : 1
            for row in policy.rows ?? [] {
                try assertChoicesStayInTheirCells(policy, row)
            }
        }
        XCTAssertGreaterThan(tables, 20)
    }

    private func assertChoicesStayInTheirCells(_ policy: PrivacyPolicySections, _ row: PrivacyPolicySections.Row) throws {
        let units = policy.text.policyUnits
        for column in PrivacyPolicySections.Column.allCases {
            let place = try XCTUnwrap(row.cells[column])
            assertSame(policy.setting(row.label, column, to: row[column]), policy.text, "same choice")
            for decision in PrivacyPolicySections.Decision.allCases where decision != row[column] {
                guard let next = policy.setting(row.label, column, to: decision) else { continue }
                let expected = units.replacing(place, with: decision.words.policyUnits)
                assertSame(next, expected.policyString, "only the cell")
                let after = PrivacyPolicySections(next)
                XCTAssertEqual(after.rows?.first { $0.label == row.label }?[column], decision)
                XCTAssertEqual(after.asksForCredentials, policy.asksForCredentials)
            }
        }
    }

    func testCredentialsOfferOnlyWhatTheClauseAllows() throws {
        let policy = try PrivacyPolicySections(policy("guarded"))
        let row = try XCTUnwrap(policy.rows?.first(where: \.isCredentials))
        XCTAssertEqual(policy.choices(for: row, .exact), [.approve, .deny])
        XCTAssertEqual(policy.choices(for: row, .existence), [.allow, .approve, .deny])
        XCTAssertNil(policy.setting(row.label, .exact, to: .deny))

        let blocked = try PrivacyPolicySections(XCTUnwrap(policy.settingCredentialApproval(false)))
        XCTAssertFalse(blocked.asksForCredentials)
        XCTAssertTrue(blocked.credentialsAgree)
        let blockedRow = try XCTUnwrap(blocked.rows?.first(where: \.isCredentials))
        XCTAssertEqual(blocked.choices(for: blockedRow, .summary), [.allow, .reduce, .deny])
    }

    func testEditingAwayTheClauseSaysSoAndOffersTheRest() throws {
        let policy = try PrivacyPolicySections(policy("guarded"))
        let section = try XCTUnwrap(policy.sections.first(where: \.holdsCredentialClause))
        let edit = try XCTUnwrap(PrivacyPolicySections.edit(policy.text, section, typed: "## Always requires approval\n\n- Ask me."))
        XCTAssertEqual(edit.asks, false)
        XCTAssertFalse(PrivacyPolicySections(edit.text).credentialsAgree)
        let together = try PrivacyPolicySections(XCTUnwrap(edit.together))
        XCTAssertTrue(together.credentialsAgree)
        XCTAssertTrue(together.text.contains("- Ask me."))
    }

    func testKeepsTheEndingsOfLinesThatWereNotRetyped() {
        assertSame(
            PrivacyPolicySections.keepingLineEndings(of: "a\r\nb\nc\rd", typed: "a\nb\nnew\nc\nd"),
            "a\r\nb\nnew\r\nc\rd",
            "kept"
        )
        assertSame(PrivacyPolicySections.keepingLineEndings(of: "a", typed: "a\nb", document: "x\r\ny"), "a\r\nb", "usual")
        assertSame(PrivacyPolicySections.keepingLineEndings(of: "e\u{301}\n", typed: "\u{E9}\n"), "\u{E9}\n", "accents")
    }

    func testRefusesASectionThePolicyNoLongerHolds() throws {
        let section = try XCTUnwrap(PrivacyPolicySections("# Mine\n\nWords.\n").sections.first)
        XCTAssertNil(PrivacyPolicySections.edit("# Other\n\nWords.\n", section, typed: "# Mine\n\nNew."))
        XCTAssertNil(PrivacyPolicySections.edit("", section, typed: "New."))
    }
}
