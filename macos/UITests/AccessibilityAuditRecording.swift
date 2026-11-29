// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

extension XCTestCase {
    /// Runs the audit and records which element each issue concerns; every issue still fails the test.
    @MainActor
    func auditRecordingIssues(_ app: XCUIApplication, for types: XCUIAccessibilityAuditType) throws {
        try app.performAccessibilityAudit(for: types) { issue in
            let element = issue.element.map { element in
                "type=\(element.elementType.rawValue) identifier=\(element.identifier) label=\(element.label) " +
                    "frame=\(element.frame)\n\(element.debugDescription)"
            } ?? "no element"
            let attachment = XCTAttachment(string: "\(issue.compactDescription)\n\(issue.detailedDescription)\n\(element)")
            attachment.name = "accessibility-audit-issue"
            attachment.lifetime = .keepAlways
            self.add(attachment)
            print("accessibility-audit-issue: \(issue.compactDescription) | \(element.replacingOccurrences(of: "\n", with: " | "))")
            return false
        }
    }
}
