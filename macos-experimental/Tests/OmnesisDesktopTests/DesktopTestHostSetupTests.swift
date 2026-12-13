// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import ObjectiveC
import XCTest

/// The hosted bundle's setup keeps every confirmation dialog from asking the system to render the app's icon.
@MainActor
final class DesktopTestHostSetupTests: XCTestCase {
    /// AppKit resolves the application icon name to the image decoded from the bundle, not to a system render.
    func testApplicationIconNameResolvesToTheBundleIcon() throws {
        let registered = try XCTUnwrap(
            DesktopTestHostSetup.registeredApplicationIcon,
            "The test host must register its bundle icon before any dialog shows"
        )
        XCTAssertTrue(NSImage(named: NSImage.applicationIconName) === registered)
        XCTAssertTrue(registered.isValid)
    }

    /// Building the alert behind every confirmation dialog never asks the workspace for the app's icon, the
    /// synchronous IconServices request that stalls where the display cannot render icons.
    func testAnAlertLoadsWithoutAskingTheWorkspaceForAnIcon() throws {
        let asked = try WorkspaceIconRequests.recording {
            let alert = NSAlert()
            alert.messageText = "Send information to Fictional remote?"
            alert.addButton(withTitle: "Use fictional-chat")
            alert.layout()
            XCTAssertNotNil(alert.icon)
        }
        XCTAssertEqual(asked, [], "An alert asked the system for a file icon")
    }
}

/// Replaces `-[NSWorkspace iconForFile:]` for one block, recording each path and answering with a blank image
/// so a regression fails the assertion instead of stalling the process.
@MainActor
private enum WorkspaceIconRequests {
    private final class Log { var paths: [String] = [] }

    static func recording(_ body: () throws -> Void) throws -> [String] {
        let selector = #selector(NSWorkspace.icon(forFile:))
        let method = try XCTUnwrap(class_getInstanceMethod(NSWorkspace.self, selector))
        let original = method_getImplementation(method)
        let log = Log()
        let replacement: @convention(block) (NSWorkspace, String) -> NSImage = { _, path in
            log.paths.append(path)
            return NSImage(size: NSSize(width: 16, height: 16))
        }
        let block = imp_implementationWithBlock(replacement)
        method_setImplementation(method, block)
        defer {
            method_setImplementation(method, original)
            imp_removeBlock(block)
        }
        try body()
        return log.paths
    }
}
