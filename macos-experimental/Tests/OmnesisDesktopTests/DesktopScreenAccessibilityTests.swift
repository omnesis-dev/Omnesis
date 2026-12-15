// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Every control a person can act on in the Library and in Settings has a name VoiceOver can read.
@MainActor
final class DesktopScreenAccessibilityTests: XCTestCase {
    private static let actionable: Set<NSAccessibility.Role> = [
        .button, .checkBox, .radioButton, .popUpButton, .menuButton, .textField, .textArea, .link, .slider, .comboBox,
    ]

    /// The name VoiceOver reads: an explicit label or description, a button's own title, or a linked text label.
    private func name(of element: DesktopAccessibilityDriver.Element) -> String? {
        let object = element.object
        func nonEmpty(_ value: String?) -> String? {
            value.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        }
        if let label = nonEmpty(object.accessibilityLabel?()) { return label }
        if let description = nonEmpty(object.accessibilityAttributeValue?(.description) as? String) { return description }
        if let title = nonEmpty(object.accessibilityTitle?()) { return title }
        if let title = nonEmpty(object.accessibilityAttributeValue?(.title) as? String) { return title }
        let modernTitle: Any? = object.accessibilityTitleUIElement?() ?? nil
        let legacyTitle: Any? = object.accessibilityAttributeValue?(.titleUIElement) ?? nil
        if let linkedValue = modernTitle ?? legacyTitle, case let linked = linkedValue as AnyObject, linked !== object {
            let text = DesktopAccessibilityDriver.Element(object: linked)
            return nonEmpty(text.accessibilityTextValue() ?? text.accessibilityLabel())
        }
        return nil
    }

    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    /// Window controls and scroll bar parts belong to AppKit, which names them through their subroles.
    private func platformChromeAreas(in root: NSView) -> [NSRect] {
        guard let window = root.window else { return [] }
        let buttons = [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].compactMap { window.standardWindowButton($0) }
        let scrollers = descendants(root).compactMap { $0 as? NSScroller }.filter { !$0.isHiddenOrHasHiddenAncestor }
        return (buttons + scrollers).map { window.convertToScreen($0.convert($0.bounds, to: nil)) }
    }

    private func namedControlCount(in root: NSView) throws -> Int {
        try DesktopAccessibilityDriver.elements(in: root).filter { element in
            guard let role = element.accessibilityRole(), Self.actionable.contains(role) else { return false }
            return name(of: element) != nil
        }.count
    }

    private func unnamedControls(in root: NSView) throws -> [String] {
        let chrome = platformChromeAreas(in: root)
        return try DesktopAccessibilityDriver.elements(in: root).compactMap { element in
            guard let role = element.accessibilityRole(), Self.actionable.contains(role), name(of: element) == nil else { return nil }
            let frame = element.accessibilityFrame()
            if chrome.contains(where: { $0.insetBy(dx: -1, dy: -1).contains(frame) }) { return nil }
            // A focused field's editor sits inside the labelled field; a stepper's arrows are named by their subrole.
            if (element.object as? NSTextView)?.isFieldEditor == true { return nil }
            let platformSubroles: Set<NSAccessibility.Subrole> = [.incrementArrow, .decrementArrow]
            if let subrole = element.object.accessibilitySubrole?(), platformSubroles.contains(subrole) { return nil }
            // Read-only selectable text is a text area whose content is what VoiceOver reads.
            let content = element.accessibilityTextValue()?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if role == .textArea, !content.isEmpty { return nil }
            let object = element.object
            let subrole = object.accessibilitySubrole?()?.rawValue ?? "-"
            let placeholder = object.accessibilityPlaceholderValue?() ?? "-"
            let parent = (object.accessibilityParent?() as AnyObject?)
                .flatMap { DesktopAccessibilityDriver.Element(object: $0).accessibilityRole()?.rawValue } ?? "-"
            let editable = (object.accessibilityAttributeValue?(NSAccessibility.Attribute(rawValue: "AXEditable")) as? Bool)
                .map(String.init) ?? "-"
            return "\(role.rawValue) subrole=\(subrole) id=\(element.accessibilityIdentifier() ?? "-") placeholder=\(placeholder) " +
                "editable=\(editable) parent=\(parent) frame=\(frame)"
        }
    }

    private func readyStore() throws -> DesktopStore {
        let store = DesktopStore.preview()
        store.state = try JSONDecoder().decode(DesktopState.self, from: Data(
            #"{"phase":"ready","mode":"home","encrypted":true,"connection":{"url":"https://gateway.example.com","token":"fixture-only"}}"#
                .utf8
        ))
        store.sources = try JSONDecoder().decode([DesktopSource].self, from: Data(
            #"[{"id":"example:notes","type":"Example notes","accountId":"Example notebook","enabled":true,"deviceId":"fixture-device"}]"#
                .utf8
        ))
        return store
    }

    private func assertVisibleSearch(in hosting: NSView) throws {
        let window = try XCTUnwrap(hosting.window)
        let bounds = window.convertToScreen(hosting.convert(hosting.bounds, to: nil))
        for id in ["library-search-input", "library-search-submit"] {
            let frame = try DesktopAccessibilityDriver.element(id, in: hosting).accessibilityFrame()
            XCTAssertFalse(frame.isEmpty)
            XCTAssertTrue(bounds.insetBy(dx: -1, dy: -1).contains(frame), "\(id) must be inside the content area")
        }
    }

    func testSearchWithOneSourceFitsTheMinimumLibraryWindow() async throws {
        let store = try readyStore()
        store.destination = .search
        let probe = NSHostingView(rootView: SearchMinimum { DesktopSearchView().environment(store) })
        XCTAssertLessThan(probe.fittingSize.height, 600)
        try await DesktopSnapshotRenderer.renderVisibleWindow(
            DesktopRootView().environment(store), name: "search-one-source", size: CGSize(width: 860, height: 600)
        ) { hosting in
            try self.assertVisibleSearch(in: hosting)
        }
    }

    func testSearchWithManySourcesKeepsTheQueryInReach() async throws {
        let store = try readyStore()
        store.destination = .search
        let sources = (1 ... 80).map { number in
            ["id": "example-\(number):notes", "type": "Example notebook \(number)", "accountId": "Example", "deviceId": "fixture-device",
             "enabled": true] as [String: Any]
        }
        store.sources = try JSONDecoder().decode([DesktopSource].self, from: JSONSerialization.data(withJSONObject: sources))
        try await DesktopSnapshotRenderer.renderVisibleWindow(
            DesktopRootView().environment(store), name: "search-many-sources", size: CGSize(width: 860, height: 600)
        ) { hosting in
            try self.assertVisibleSearch(in: hosting)
            _ = try DesktopAccessibilityDriver.element("library-search-filters-scroll", in: hosting)
        }
    }

    func testEveryLibraryDestinationNamesEveryControl() async throws {
        for destination in DesktopStore.Destination.allCases {
            let store = try readyStore()
            store.destination = destination
            try await DesktopSnapshotRenderer.render(
                DesktopRootView().environment(store).frame(width: 1080, height: 740, alignment: .topLeading),
                name: "accessibility-library-\(destination)",
                size: CGSize(width: 1080, height: 740)
            ) { hosting in
                if destination == .search { try self.assertVisibleSearch(in: hosting) }
                XCTAssertGreaterThan(try self.namedControlCount(in: hosting), 3, "The \(destination) screen rendered its controls")
                let unnamed = try self.unnamedControls(in: hosting)
                XCTAssertEqual(unnamed, [], "Unnamed controls on \(destination): \(unnamed.joined(separator: "; "))")
            }
        }
    }

    func testEverySettingsTabNamesEveryControl() async throws {
        for tab in ["general", "ai", "backups", "memory", "updates", "storage", "privacy"] {
            let store = try readyStore()
            store.settingsTab = tab
            try await DesktopSnapshotRenderer.render(
                DesktopSettingsView().environment(store),
                name: "accessibility-settings-\(tab)",
                size: CGSize(width: 760, height: 620)
            ) { hosting in
                XCTAssertGreaterThan(try self.namedControlCount(in: hosting), 3, "The \(tab) tab rendered its controls")
                let unnamed = try self.unnamedControls(in: hosting)
                XCTAssertEqual(unnamed, [], "Unnamed controls on the \(tab) tab: \(unnamed.joined(separator: "; "))")
            }
        }
    }
}

/// Reproduce the minimum-size proposal used by a SwiftUI Window before it places the split view.
private struct SearchMinimum: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let minimum = subviews[0].sizeThatFits(.zero)
        return CGSize(width: 320, height: minimum.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(bounds.size))
    }
}
