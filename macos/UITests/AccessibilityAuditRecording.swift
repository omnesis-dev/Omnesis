// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// Audit issues raised by window chrome that the app does not draw, matched by exact signature.
///
/// The zoom-button and Touch Bar issues also occur on the plain AppKit control window
/// (`DesktopExternalAXControlUITests`). The two unnamed groups are the SwiftUI window host
/// and its title-bar strip: they enclose the app's own content and cannot be named from it.
enum PlatformChromeAuditIssue: String, CaseIterable {
    case zoomButtonParentChild
    case touchBarDescription
    case windowHostDescription
    case titleBarDescription

    @MainActor
    func matches(_ issue: XCUIAccessibilityAuditIssue, window: XCUIElement) -> Bool {
        guard let element = issue.element else { return false }
        let frame = element.frame, windowFrame = window.frame
        switch self {
        case .zoomButtonParentChild:
            guard issue.auditType == .parentChild, element.elementType == .group else { return false }
            let zooms = window.buttons.matching(identifier: "_XCUI:FullScreenWindow")
            return zooms.count == 1 && zooms.element.frame.contains(frame)
        case .touchBarDescription:
            return issue.auditType == .sufficientElementDescription && element.elementType == .touchBar
        case .windowHostDescription:
            return issue.auditType == .sufficientElementDescription && element.elementType == .group &&
                element.label.isEmpty && frame == windowFrame
        case .titleBarDescription:
            return issue.auditType == .sufficientElementDescription && element.elementType == .group &&
                element.label.isEmpty && frame.minX == windowFrame.minX && frame.minY == windowFrame.minY &&
                frame.width == windowFrame.width && frame.height <= 40 && !element.children(matching: .any).firstMatch.exists
        }
    }
}

extension XCTestCase {
    /// Runs the audit, recording which element each issue concerns. Only the listed platform chrome
    /// signatures are tolerated; every other issue fails the test.
    @MainActor
    func auditRecordingIssues(
        _ app: XCUIApplication,
        window: XCUIElement,
        for types: XCUIAccessibilityAuditType,
        tolerating platform: Set<PlatformChromeAuditIssue>
    ) throws {
        try app.performAccessibilityAudit(for: types) { issue in
            let tolerated = platform.first { $0.matches(issue, window: window) }
            let element = issue.element.map { element in
                "type=\(element.elementType.rawValue) identifier=\(element.identifier) label=\(element.label) " +
                    "frame=\(element.frame)\n\(element.debugDescription)"
            } ?? "no element"
            let verdict = tolerated.map { "tolerated platform chrome (\($0.rawValue))" } ?? "app issue"
            let attachment = XCTAttachment(string: "\(verdict)\n\(issue.compactDescription)\n\(issue.detailedDescription)\n\(element)")
            attachment.name = tolerated == nil ? "accessibility-audit-issue" : "accessibility-audit-platform-issue"
            attachment.lifetime = .keepAlways
            self.add(attachment)
            print(
                "accessibility-audit-issue: \(verdict) | \(issue.compactDescription) | \(element.replacingOccurrences(of: "\n", with: " | "))"
            )
            return tolerated != nil
        }
    }
}
