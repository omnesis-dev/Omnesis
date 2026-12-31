// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Choices and checkboxes that draw their own outline still work and read as the system's do.
@MainActor
final class DesktopChoicesTests: XCTestCase {
    private final class Answers: ObservableObject {
        @Published var fruit = "pear"
        @Published var ticked = false
    }

    private struct Form: View {
        @ObservedObject var answers: Answers

        var body: some View {
            VStack(alignment: .leading) {
                DesktopRadioGroup(title: "Fruit", selection: $answers.fruit, choices: [
                    DesktopRadioChoice(value: "apple", title: "Apple"),
                    DesktopRadioChoice(value: "pear", title: "Pear"),
                ])
                .accessibilityIdentifier("fruit")
                Toggle("Keep the receipt", isOn: $answers.ticked).toggleStyle(.desktopCheckbox).accessibilityIdentifier("receipt")
            }
            .padding()
        }
    }

    private func controls(_ role: NSAccessibility.Role, in view: NSView) throws -> [DesktopAccessibilityDriver.Element] {
        try DesktopAccessibilityDriver.elements(in: view, includingOwnedWindow: false).filter { $0.accessibilityRole() == role }
    }

    private func withForm(_ check: (NSView, Answers) async throws -> Void) async throws {
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        let answers = Answers()
        let hosting = NSHostingView(rootView: Form(answers: answers))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 420, height: 240), styleMask: [.titled], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.orderFront(nil)
        defer { window.close() }
        try await Task.sleep(for: .milliseconds(200))
        try await check(hosting, answers)
    }

    func testChoicesReadAsRadioButtonsAndCanBePressed() async throws {
        try await withForm { view, answers in
            let choices = try self.controls(.radioButton, in: view)
            XCTAssertEqual(choices.count, 2)
            let apple = try XCTUnwrap(choices.first { $0.hasAccessibleName("Apple") })
            XCTAssertTrue(apple.accessibilityPerformPress())
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(answers.fruit, "apple")
        }
    }

    func testACheckboxReadsOnceWithItsLabelAndCanBePressed() async throws {
        try await withForm { view, answers in
            let boxes = try self.controls(.checkBox, in: view)
            XCTAssertEqual(boxes.count, 1)
            let box = try XCTUnwrap(boxes.first)
            XCTAssertTrue(box.hasAccessibleName("Keep the receipt"))
            XCTAssertTrue(box.accessibilityPerformPress())
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertTrue(answers.ticked)
        }
    }

    func testArrowKeysMoveTheChoiceAndStopAtTheEnds() {
        let values = ["apple", "pear", "plum"]
        XCTAssertEqual(DesktopRadioGroup.moved("pear", .down, among: values), "plum")
        XCTAssertEqual(DesktopRadioGroup.moved("pear", .up, among: values), "apple")
        XCTAssertEqual(DesktopRadioGroup.moved("plum", .right, among: values), "plum")
        XCTAssertEqual(DesktopRadioGroup.moved("apple", .left, among: values), "apple")
        XCTAssertEqual(DesktopRadioGroup.moved("none", .down, among: values), "apple")
    }
}
