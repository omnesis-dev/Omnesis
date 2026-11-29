// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// Audits the real Welcome screen in the incomplete Debug app, without starting setup.
@MainActor
final class DesktopWelcomeAccessibilityAuditUITests: XCTestCase {
    func testWelcomeHasAccessibleDescriptionsHierarchyAndActions() throws {
        let app = XCUIApplication()
        app.launch()
        defer { app.terminate() }

        let main = app.windows["Omnesis"]
        let find = main.buttons["find-library"]
        let title = main.staticTexts["onboarding-page-title"]
        let create = main.buttons["create-library"]
        let banner = main.descendants(matching: .any).matching(identifier: "runtime-error").firstMatch
        let missingRuntime = "This copy of Omnesis is missing its background service. Install the complete Omnesis app to continue."
        let exactCopy = NSPredicate(format: "label == %@ OR value == %@", missingRuntime, missingRuntime)
        let refusalText = [main.staticTexts.matching(exactCopy).firstMatch, main.textViews.matching(exactCopy).firstMatch]
        let welcomeReady = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard app.state == .runningForeground, main.exists,
                  title.exists, title.label == "Welcome to Omnesis",
                  find.exists, find.isEnabled, find.isHittable,
                  create.exists, create.isEnabled, create.isHittable,
                  banner.exists, refusalText.contains(where: \.exists),
                  !main.buttons["use-this-mac"].exists,
                  !main.textFields["chat-input"].exists else { return false }
            return true
        }, object: nil)
        guard XCTWaiter.wait(for: [welcomeReady], timeout: 15) == .completed else {
            return XCTFail("Audit requires the initial Welcome screen and the incomplete-runtime refusal, without a library session")
        }

        // These audit types are available on macOS 14 and do not certify VoiceOver interaction.
        // Every issue still fails the test; the handler only records which element it concerns.
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .parentChild, .action]) { issue in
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
