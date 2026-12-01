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

    private func unnamedControls(in root: NSView) throws -> [String] {
        try DesktopAccessibilityDriver.elements(in: root).compactMap { element in
            guard let role = element.accessibilityRole(), Self.actionable.contains(role), name(of: element) == nil else { return nil }
            return "\(role.rawValue) id=\(element.accessibilityIdentifier() ?? "-") frame=\(element.accessibilityFrame())"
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

    func testEveryLibraryDestinationNamesEveryControl() async throws {
        for destination in DesktopStore.Destination.allCases {
            let store = try readyStore()
            store.destination = destination
            try await DesktopSnapshotRenderer.render(
                DesktopRootView().environment(store),
                name: "accessibility-library-\(destination)",
                size: CGSize(width: 1080, height: 740)
            ) { hosting in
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
                let unnamed = try self.unnamedControls(in: hosting)
                XCTAssertEqual(unnamed, [], "Unnamed controls on the \(tab) tab: \(unnamed.joined(separator: "; "))")
            }
        }
    }
}
