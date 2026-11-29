// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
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

    func testNativePopupUsesItsLinkedStaticTitleAndNeverItsSelectedItemOrGenericLinks() throws {
        let popup = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 180, height: 30), pullsDown: false)
        popup.addItems(withTitles: ["Provider", "Another choice"])
        XCTAssertNotNil(popup.cell as? NSPopUpButtonCell)
        popup.setAccessibilityLabel(nil)
        popup.setAccessibilityTitleUIElement(nil)
        let element = DesktopAccessibilityDriver.Element(object: popup)
        XCTAssertEqual(element.accessibilityRole(), .popUpButton)
        XCTAssertEqual(popup.titleOfSelectedItem, "Provider")
        XCTAssertFalse(element.hasAccessibleName("Provider"), "An unlinked selected option is a value, not a control name")
        let title = NSTextField(labelWithString: "Model")
        XCTAssertEqual(DesktopAccessibilityDriver.Element(object: title).accessibilityRole(), .staticText)
        popup.setAccessibilityTitleUIElement(title)
        let nativeTitle = try DesktopAccessibilityDriver.Element(object: XCTUnwrap(popup.accessibilityTitleUIElement()) as AnyObject)
        XCTAssertEqual(nativeTitle.accessibilityRole(), .staticText)
        XCTAssertEqual(nativeTitle.accessibilityTextValue() ?? nativeTitle.accessibilityLabel(), "Model")
        XCTAssertTrue(element.hasAccessibleName("Model"))
        XCTAssertFalse(element.hasAccessibleName("Provider"), "The wrong linked title cannot borrow the selected option")
        popup.selectItem(withTitle: "Another choice")
        XCTAssertTrue(element.hasAccessibleName("Model"), "Changing the selected value must preserve its independent title")
        title.stringValue = "Provider"
        XCTAssertTrue(element.hasAccessibleName("Provider"))
        XCTAssertFalse(element.hasAccessibleName("Model"))
        popup.setAccessibilityLabel("Explicit control name")
        XCTAssertTrue(element.hasAccessibleName("Explicit control name"))
        XCTAssertFalse(element.hasAccessibleName("Provider"), "An explicit accessible label remains authoritative")
        popup.setAccessibilityLabel(nil)
        popup.setAccessibilityTitleUIElement(nil)
        let otherTitle = NSTextField(labelWithString: "Model")
        popup.setAccessibilityLinkedUIElements([title, otherTitle])
        XCTAssertEqual(popup.accessibilityLinkedUIElements()?.count, 2)
        XCTAssertFalse(element.hasAccessibleName("Provider"), "Generic links cannot be interpreted as a single title")
        XCTAssertFalse(element.hasAccessibleName("Model"))
        XCTAssertFalse(element.hasAccessibleName(""))
    }

    func testNativeButtonAndRadioUseTheirVisibleTitleUnlessExplicitlyNamed() {
        let button = NSButton(title: "Connect provider", target: nil, action: nil)
        button.setAccessibilityLabel(nil)
        let element = DesktopAccessibilityDriver.Element(object: button)
        XCTAssertEqual(element.accessibilityRole(), .button)
        XCTAssertTrue(element.hasAccessibleName("Connect provider"))
        XCTAssertFalse(element.hasAccessibleName("Provider"))
        button.setAccessibilityLabel("Connect this provider")
        XCTAssertTrue(element.hasAccessibleName("Connect this provider"))
        XCTAssertFalse(element.hasAccessibleName("Connect provider"))
        let radio = NSButton(radioButtonWithTitle: "General", target: nil, action: nil)
        radio.setAccessibilityLabel(nil)
        let radioElement = DesktopAccessibilityDriver.Element(object: radio)
        XCTAssertEqual(radioElement.accessibilityRole(), .radioButton)
        XCTAssertTrue(radioElement.hasAccessibleName("General"))
        XCTAssertFalse(radioElement.hasAccessibleName("Privacy"))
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
