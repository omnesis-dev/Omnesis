// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Addresses and commands to copy are shown whole, on as many lines as they need.
@MainActor
final class DesktopCopyTextTests: XCTestCase {
    private let width: CGFloat = 420
    private let long = "https://a-library-with-a-very-long-name.and-a-long-account-name.relay.example.com/mcp"

    /// The least height text needs in the page's width. The view leaves it less, so it may only grow.
    private func height(of text: String, _ style: NSFont.TextStyle) -> CGFloat {
        let font = NSFont.monospacedSystemFont(ofSize: NSFont.preferredFont(forTextStyle: style).pointSize, weight: .regular)
        return (text as NSString).boundingRect(
            with: NSSize(width: width, height: .greatestFiniteMagnitude), options: .usesLineFragmentOrigin, attributes: [.font: font]
        ).height
    }

    private func height(_ view: some View) -> CGFloat {
        NSHostingView(rootView: view.frame(width: width)).fittingSize.height
    }

    private func assertGrows(
        _ long: String, _ short: String, _ style: NSFont.TextStyle, _ view: (String) -> some View,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        let needed = height(of: long, style) - height(of: short, style)
        XCTAssertGreaterThan(needed, 0, "the text to copy must take more than one line", file: file, line: line)
        XCTAssertGreaterThanOrEqual(height(view(long)) - height(view(short)), needed - 1, file: file, line: line)
    }

    func testTheAddressAnAssistantConnectsTo() {
        assertGrows(long, "https://a.example.com/mcp", .body) { address in
            URL(string: address).map { DesktopAssistantSteps(steps: ["Paste the address."], address: $0) }
        }
    }

    func testTheCommandThatConnectsAnAssistant() throws {
        let address = try XCTUnwrap(URL(string: long))
        assertGrows("claude mcp add --transport http omnesis " + long, "claude", .callout) { value in
            DesktopAssistantSteps(
                steps: ["Paste the command."], address: address,
                commands: [DesktopAssistantCommand(id: "add", label: "Command", value: value)]
            )
        }
    }

    func testTheCommandThatInstallsACollector() {
        assertGrows(DesktopCollectorInstallCommand.command(address: long), DesktopCollectorInstallCommand.command(address: "a"), .callout) {
            DesktopCollectorInstallCommand(address: String($0.split(separator: " ").last ?? ""))
        }
    }
}
