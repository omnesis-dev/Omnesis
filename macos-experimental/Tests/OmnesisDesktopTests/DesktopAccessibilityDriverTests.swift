// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import SwiftUI
import XCTest

private final class FixtureAccessibilityValue: NSObject {
    let value: Any
    init(_ value: Any) {
        self.value = value
    }

    @objc func accessibilityValue() -> Any {
        value
    }
}

@MainActor
final class DesktopAccessibilityDriverTests: XCTestCase {
    func testTypingBindsTheNamedSwiftUIFieldAcrossAppearancesWithoutChangingItsSibling() async throws {
        @MainActor final class Draft {
            var first = "An unrelated fictional draft"
            var second = ""
        }
        let draft = Draft()
        let view = VStack {
            TextField("Fictional first field", text: Binding(get: { draft.first }, set: { draft.first = $0 }))
                .accessibilityIdentifier("typing-swiftui-first")
            TextField("Fictional second field", text: Binding(get: { draft.second }, set: { draft.second = $0 }))
                .accessibilityIdentifier("typing-swiftui-second")
        }.padding(24)
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            let host = NSHostingView(rootView: view)
            host.frame = NSRect(x: 0, y: 0, width: 520, height: 180)
            let window = NSWindow(contentRect: host.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.appearance = NSAppearance(named: appearance)
            window.contentView = host
            window.makeKeyAndOrderFront(nil)
            defer { window.contentView = nil
                window.close()
            }
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            let target = try DesktopAccessibilityDriver.element("typing-swiftui-second", in: host)
            func descendants(_ view: NSView) -> [NSView] {
                [view] + view.subviews.flatMap(descendants)
            }
            var facts = ["appearance=\(appearance.rawValue) target=\(String(reflecting: Swift.type(of: target.object)))"]
            for (index, field) in descendants(host).compactMap({ $0 as? NSTextField }).filter(\.isEditable).enumerated() {
                var object: AnyObject? = field
                var seen = Set<ObjectIdentifier>()
                for depth in 0 ..< 16 {
                    guard let current = object, seen.insert(ObjectIdentifier(current)).inserted else { break }
                    facts
                        .append(
                            "field=\(index) depth=\(depth) type=\(String(reflecting: Swift.type(of: current))) target=\(current === target.object) id=\(current.accessibilityIdentifier?() ?? "-")"
                        )
                    object = current.accessibilityParent?() as AnyObject?
                }
                var ancestor: NSView? = field
                while let current = ancestor, current !== host {
                    let children = current.accessibilityChildren() ?? []
                    facts
                        .append(
                            "field=\(index) nativeAncestor=\(String(reflecting: Swift.type(of: current))) ownsTarget=\(children.contains { ($0 as AnyObject) === target.object })"
                        )
                    ancestor = current.superview
                }
            }
            let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            try facts.joined(separator: "\n").write(
                to: output.appendingPathComponent("typing-swiftui-ownership-\(appearance.rawValue).txt"),
                atomically: true,
                encoding: .utf8
            )
            let sibling = draft.first
            try DesktopAccessibilityDriver.type("A fictional chosen question", into: "typing-swiftui-second", in: host)
            XCTAssertEqual(draft.second, "A fictional chosen question")
            XCTAssertEqual(draft.first, sibling)
            let editor = try XCTUnwrap(window.firstResponder as? NSTextView)
            XCTAssertTrue(editor.isFieldEditor && editor.window === window)
            XCTAssertEqual(editor.string, "A fictional chosen question")
            try DesktopAccessibilityDriver.type("A separate fictional search", into: "typing-swiftui-first", in: host)
            XCTAssertEqual(draft.first, "A separate fictional search")
            XCTAssertEqual(draft.second, "A fictional chosen question")
            let reversed = try XCTUnwrap(window.firstResponder as? NSTextView)
            XCTAssertTrue(reversed.isFieldEditor && reversed.window === window)
            XCTAssertEqual(reversed.string, "A separate fictional search")
        }
    }

    func testTypingBindsTheNamedFieldAndLeavesItsAdjacentEditableDraftUntouched() async throws {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 520, height: 180))
        let sidebar = NSTextField(string: "An unrelated fictional draft")
        sidebar.setAccessibilityIdentifier("typing-sidebar")
        sidebar.frame = NSRect(x: 20, y: 100, width: 200, height: 28)
        let composer = NSTextField(string: "")
        composer.setAccessibilityIdentifier("typing-composer")
        composer.frame = NSRect(x: 20, y: 40, width: 400, height: 28)
        root.addSubview(sidebar)
        root.addSubview(composer)
        let window = NSWindow(contentRect: root.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = root
        window.makeKeyAndOrderFront(nil)
        defer { window.contentView = nil
            window.close()
        }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try DesktopAccessibilityDriver.type("A fictional chosen question", into: "typing-composer", in: root)
        XCTAssertEqual(sidebar.stringValue, "An unrelated fictional draft")
        let editor = try XCTUnwrap(composer.currentEditor() as? NSTextView)
        XCTAssertEqual(editor.string, "A fictional chosen question")
        XCTAssertTrue(window.firstResponder === editor && editor.isFieldEditor && editor.window === window)
        try DesktopAccessibilityDriver.type("A separate fictional search", into: "typing-sidebar", in: root)
        XCTAssertEqual(composer.stringValue, "A fictional chosen question")
        let searchEditor = try XCTUnwrap(sidebar.currentEditor() as? NSTextView)
        XCTAssertEqual(searchEditor.string, "A separate fictional search")
        XCTAssertTrue(window.firstResponder === searchEditor && searchEditor.isFieldEditor && searchEditor.window === window)
    }

    func testPressUsesExactlyOneSupportedDispatchWithoutTogglingAgainOnFalse() {
        var presses = 0
        XCTAssertTrue(DesktopAccessibilityDriver.performOnePress(named: { presses += 1 }, direct: { presses += 1
            return true
        }))
        XCTAssertEqual(presses, 1)
        XCTAssertFalse(DesktopAccessibilityDriver.performOnePress(named: nil, direct: { presses += 1
            return false
        }))
        XCTAssertEqual(presses, 2, "A false result cannot justify dispatching the same action again")
        XCTAssertFalse(DesktopAccessibilityDriver.performOnePress(named: nil, direct: nil))
        XCTAssertEqual(presses, 2)
    }

    private enum NativePhase: String {
        case materialize, windowReady, representedPopup, representedTitle, representedOtherTitle, representedButton, representedRadio
    }

    private enum NativeRole: String { case notObserved, missing, unknown, popup, staticText, button, radio, other }
    private enum NativeField: String, CaseIterable {
        case windowContent, windowVisible, windowKey, keyPresent, keyMatches, windowCanKey, appActive, runningActive, controlsMounted
        case controlWindow, descendant, cellMatches, controlViewMatches, treeCellSeen, treeCellUnique
    }

    private var nativePhase = NativePhase.materialize
    private var nativeRole = NativeRole.notObserved
    private var nativeFacts: [NativeField: Bool] = [:]
    private var nativeCheckEvaluated = false
    private var nativeFailureRecorded = false

    private func emitNativeObservation(failed: Bool) {
        if failed {
            guard !nativeFailureRecorded else { return }
            nativeFailureRecorded = true
        }
        var line = "native-name-fixture phase=" + nativePhase.rawValue + " event=" + (failed ? "failed" : "entered")
        line += " checkEvaluated=" + String(nativeCheckEvaluated) + " role=" + nativeRole.rawValue
        for field in NativeField.allCases {
            let value = nativeFacts[field]
            line += " " + field.rawValue + "Observed=" + String(value != nil)
            line += " " + field.rawValue + "=" + String(value ?? false)
        }
        line += "\n"
        try? FileHandle.standardError.write(contentsOf: Data(line.utf8))
    }

    private func beginNativePhase(_ phase: NativePhase) {
        nativePhase = phase
        nativeRole = .notObserved
        nativeFacts.removeAll(keepingCapacity: true)
        nativeCheckEvaluated = false
        emitNativeObservation(failed: false)
    }

    private func observeNativeWindow(_ window: NSWindow, root: NSView, controls: [NSControl]) {
        let key = NSApp.keyWindow
        nativeFacts = [
            .windowContent: window.contentView === root, .windowVisible: window.isVisible,
            .windowKey: window.isKeyWindow, .keyPresent: key != nil, .keyMatches: key === window,
            .windowCanKey: window.canBecomeKey, .appActive: NSApp.isActive,
            .runningActive: NSRunningApplication.current.isActive,
            .controlsMounted: controls.allSatisfy { $0.window === window && $0.isDescendant(of: root) },
        ]
    }

    private func nativeRoleMatches(_ element: DesktopAccessibilityDriver.Element?, expected: NSAccessibility.Role) -> Bool {
        let actual = element?.accessibilityRole()
        if actual == nil { nativeRole = .missing }
        else if actual == .unknown { nativeRole = .unknown }
        else if actual == .popUpButton { nativeRole = .popup }
        else if actual == .staticText { nativeRole = .staticText }
        else if actual == .button { nativeRole = .button }
        else if actual == .radioButton { nativeRole = .radio }
        else { nativeRole = .other }
        return actual == expected
    }

    private func waitForNativeFixture(_ condition: @MainActor () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < deadline {
            nativeCheckEvaluated = true
            nativeFacts.removeAll(keepingCapacity: true)
            nativeRole = .notObserved
            let ready = try condition()
            guard ContinuousClock.now < deadline else {
                emitNativeObservation(failed: true)
                throw URLError(.timedOut)
            }
            if ready { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        emitNativeObservation(failed: true)
        throw URLError(.timedOut)
    }

    private func withNativeWindow(
        _ controls: [NSControl], validate: @MainActor (NSView, NSWindow) async throws -> Void
    ) async throws {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 420, height: 280))
        controls.forEach { root.addSubview($0) }
        let window = NSWindow(contentRect: root.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = root
        defer {
            window.orderOut(nil)
            window.contentView = nil
            window.close()
        }
        window.center()
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        nativeFailureRecorded = false
        beginNativePhase(.materialize)
        do {
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            beginNativePhase(.windowReady)
            try await waitForNativeFixture {
                self.observeNativeWindow(window, root: root, controls: controls)
                // Read-only native metadata requires a visible owned mount, not keyboard focus or capture readiness.
                return window.contentView === root && window.isVisible &&
                    controls.allSatisfy { $0.window === window && $0.isDescendant(of: root) }
            }
            try await validate(root, window)
        } catch {
            emitNativeObservation(failed: true)
            throw error
        }
    }

    /// Cell-based controls expose their actual cell through the owned accessibility tree.
    private func representedCell(
        _ control: NSControl, role: NSAccessibility.Role, root: NSView, window: NSWindow, phase: NativePhase
    ) async throws
        -> DesktopAccessibilityDriver.Element {
        beginNativePhase(phase)
        let cell = try XCTUnwrap(control.cell)
        try await waitForNativeFixture {
            self.observeNativeWindow(window, root: root, controls: [control])
            self.nativeFacts[.controlWindow] = control.window === window
            self.nativeFacts[.descendant] = control.isDescendant(of: root)
            self.nativeFacts[.cellMatches] = control.cell === cell
            guard control.window === window, control.isDescendant(of: root), control.cell === cell else { return false }
            let matches = try DesktopAccessibilityDriver.elements(in: root).filter { $0.object === cell }
            self.nativeFacts[.treeCellSeen] = !matches.isEmpty
            self.nativeFacts[.treeCellUnique] = matches.count == 1
            let controlViewMatches = cell.controlView === control
            self.nativeFacts[.controlViewMatches] = controlViewMatches
            return controlViewMatches && matches.count == 1 && self.nativeRoleMatches(matches.first, expected: role)
        }
        let matches = try DesktopAccessibilityDriver.elements(in: root).filter { $0.object === cell }
        XCTAssertTrue(control.window === window && control.cell === cell && cell.controlView === control)
        XCTAssertEqual(matches.count, 1, "The represented native cell must actually occur once in this owned accessibility tree")
        let element = try XCTUnwrap(matches.first)
        XCTAssertEqual(element.accessibilityRole(), role)
        let frame = element.accessibilityFrame()
        XCTAssertTrue([frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite))
        XCTAssertGreaterThan(frame.width, 0)
        XCTAssertGreaterThan(frame.height, 0)
        XCTAssertTrue(window.frame.contains(frame))
        return element
    }

    func testNativePopupUsesItsLinkedStaticTitleAndNeverItsSelectedItemOrGenericLinks() async throws {
        let popup = NSPopUpButton(frame: NSRect(x: 200, y: 180, width: 180, height: 30), pullsDown: false)
        popup.addItems(withTitles: ["Provider", "Another choice"])
        XCTAssertNotNil(popup.cell as? NSPopUpButtonCell)
        let title = NSTextField(labelWithString: "Model")
        title.frame = NSRect(x: 24, y: 185, width: 140, height: 22)
        let otherTitle = NSTextField(labelWithString: "Model")
        otherTitle.frame = NSRect(x: 24, y: 130, width: 140, height: 22)
        try await withNativeWindow([popup, title, otherTitle]) { root, window in
            let element = try await self.representedCell(popup, role: .popUpButton, root: root, window: window, phase: .representedPopup)
            let titleElement = try await self.representedCell(
                title,
                role: .staticText,
                root: root,
                window: window,
                phase: .representedTitle
            )
            let otherTitleElement = try await self.representedCell(
                otherTitle,
                role: .staticText,
                root: root,
                window: window,
                phase: .representedOtherTitle
            )
            let popupCell = try XCTUnwrap(element.object as? NSPopUpButtonCell)
            popupCell.setAccessibilityLabel(nil)
            popupCell.setAccessibilityTitleUIElement(nil)
            XCTAssertEqual(element.accessibilityRole(), .popUpButton)
            XCTAssertEqual(popup.titleOfSelectedItem, "Provider")
            XCTAssertFalse(element.hasAccessibleName("Provider"), "An unlinked selected option is a value, not a control name")
            XCTAssertEqual(titleElement.accessibilityRole(), .staticText)
            popupCell.setAccessibilityTitleUIElement(titleElement.object)
            let nativeTitle = try DesktopAccessibilityDriver
                .Element(object: XCTUnwrap(popupCell.accessibilityTitleUIElement()) as AnyObject)
            XCTAssertEqual(nativeTitle.accessibilityRole(), .staticText)
            let titleCell = try XCTUnwrap(nativeTitle.object as? NSCell)
            XCTAssertTrue(titleCell.controlView === title && title.cell === titleCell)
            XCTAssertEqual(nativeTitle.accessibilityTextValue() ?? nativeTitle.accessibilityLabel(), "Model")
            XCTAssertTrue(element.hasAccessibleName("Model"))
            XCTAssertFalse(element.hasAccessibleName("Provider"), "The wrong linked title cannot borrow the selected option")
            popup.selectItem(withTitle: "Another choice")
            XCTAssertTrue(element.hasAccessibleName("Model"), "Changing the selected value must preserve its independent title")
            title.stringValue = "Provider"
            XCTAssertTrue(element.hasAccessibleName("Provider"))
            XCTAssertFalse(element.hasAccessibleName("Model"))
            popupCell.setAccessibilityLabel("Explicit control name")
            XCTAssertTrue(element.hasAccessibleName("Explicit control name"))
            XCTAssertFalse(element.hasAccessibleName("Provider"), "An explicit accessible label remains authoritative")
            popupCell.setAccessibilityLabel(nil)
            popupCell.setAccessibilityTitleUIElement(nil)
            popupCell.setAccessibilityLinkedUIElements([titleElement.object, otherTitleElement.object])
            XCTAssertEqual(popupCell.accessibilityLinkedUIElements()?.count, 2)
            XCTAssertFalse(element.hasAccessibleName("Provider"), "Generic links cannot be interpreted as a single title")
            XCTAssertFalse(element.hasAccessibleName("Model"))
            XCTAssertFalse(element.hasAccessibleName(""))
        }
    }

    func testNativeButtonAndRadioUseTheirVisibleTitleUnlessExplicitlyNamed() async throws {
        let button = NSButton(title: "Connect provider", target: nil, action: nil)
        button.frame = NSRect(x: 24, y: 180, width: 180, height: 30)
        let radio = NSButton(radioButtonWithTitle: "General", target: nil, action: nil)
        radio.frame = NSRect(x: 24, y: 120, width: 180, height: 24)
        try await withNativeWindow([button, radio]) { root, window in
            let element = try await self.representedCell(button, role: .button, root: root, window: window, phase: .representedButton)
            let buttonCell = try XCTUnwrap(element.object as? NSButtonCell)
            buttonCell.setAccessibilityLabel(nil)
            XCTAssertEqual(element.accessibilityRole(), .button)
            XCTAssertTrue(element.hasAccessibleName("Connect provider"))
            XCTAssertFalse(element.hasAccessibleName("Provider"))
            buttonCell.setAccessibilityLabel("Connect this provider")
            XCTAssertTrue(element.hasAccessibleName("Connect this provider"))
            XCTAssertFalse(element.hasAccessibleName("Connect provider"))
            let radioElement = try await self.representedCell(
                radio,
                role: .radioButton,
                root: root,
                window: window,
                phase: .representedRadio
            )
            let radioCell = try XCTUnwrap(radioElement.object as? NSButtonCell)
            radioCell.setAccessibilityLabel(nil)
            XCTAssertEqual(radioElement.accessibilityRole(), .radioButton)
            XCTAssertTrue(radioElement.hasAccessibleName("General"))
            XCTAssertFalse(radioElement.hasAccessibleName("Privacy"))
        }
    }

    func testPlainAndAttributedAccessibleValuesPreserveTheExactText() {
        let text = "The fictional fixture has one item. This is the saved answer."
        let plain = DesktopAccessibilityDriver.Element(object: FixtureAccessibilityValue(text))
        let rich = DesktopAccessibilityDriver.Element(object: FixtureAccessibilityValue(NSAttributedString(string: text)))
        XCTAssertEqual(plain.accessibilityTextValue(), text)
        XCTAssertEqual(rich.accessibilityTextValue(), text)
        XCTAssertNil(DesktopAccessibilityDriver.Element(object: FixtureAccessibilityValue(42)).accessibilityTextValue())
    }
}
