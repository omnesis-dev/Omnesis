// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class PrivacyPolicyChangesTests: XCTestCase {
    private let before = """
    What an assistant may learn.

    | Topic | Existence | Summary |
    | --- | --- | --- |
    | Files | Allow | Approval required |
    | Money | Deny | Deny |

    Credentials are never shared.
    """

    private func changes(_ edit: (String) -> String) -> PrivacyPolicyChanges {
        PrivacyPolicyChanges(before: before, after: edit(before))
    }

    func testAChangedRuleNamesOnlyTheDecisionsThatDiffer() {
        let found = changes { $0.replacingOccurrences(of: "Allow | Approval required", with: "Allow | Allow") }
        XCTAssertEqual(found.rules.map(\.kind), [.changed])
        XCTAssertEqual(found.rules.first?.name, "Files")
        XCTAssertEqual(found.rules.first?.detail, "Summary: Approval required → Allow")
        XCTAssertNil(found.wording)
    }

    func testARemovedRuleIsListedWithWhatItDecided() {
        let found = changes { $0.replacingOccurrences(of: "| Money | Deny | Deny |\n", with: "") }
        XCTAssertEqual(found.rules.map(\.kind), [.removed])
        XCTAssertEqual(found.rules.first?.name, "Money")
        XCTAssertEqual(found.rules.first?.detail, "Deny · Deny")
    }

    func testAnAddedRuleIsListedWithWhatItDecides() {
        let found = changes {
            $0.replacingOccurrences(of: "| Money | Deny | Deny |\n", with: "| Money | Deny | Deny |\n| Travel | Allow | Deny |\n")
        }
        XCTAssertEqual(found.rules.map(\.kind), [.added])
        XCTAssertEqual(found.rules.first?.detail, "Allow · Deny")
    }

    func testTextOutsideTheTablesIsCounted() {
        let found = changes { $0.replacingOccurrences(of: "never shared", with: "shared once") + "\nOne more line." }
        XCTAssertTrue(found.rules.isEmpty)
        XCTAssertEqual(found.addedLines, 2)
        XCTAssertEqual(found.removedLines, 1)
        XCTAssertEqual(found.wording, "Added 2 · Removed 1")
    }

    func testRulesOfOneNameAreComparedInOrder() {
        let twice = before.replacingOccurrences(of: "| Money | Deny | Deny |", with: "| Files | Deny | Deny |")
        let found = PrivacyPolicyChanges(before: twice, after: twice.replacingOccurrences(of: "| Files | Deny | Deny |\n", with: ""))
        XCTAssertEqual(found.rules.map(\.kind), [.removed])
        XCTAssertEqual(found.rules.first?.detail, "Deny · Deny")
    }

    func testAMoveIsNeverReportedAsNoChange() {
        let found = changes {
            $0.replacingOccurrences(
                of: "| Files | Allow | Approval required |\n| Money | Deny | Deny |",
                with: "| Money | Deny | Deny |\n| Files | Allow | Approval required |"
            )
        }
        XCTAssertTrue(found.rules.isEmpty)
        XCTAssertEqual(found.wording, "Only the order or spacing changed.")
    }
}
