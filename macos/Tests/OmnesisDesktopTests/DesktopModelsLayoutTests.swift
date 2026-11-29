// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The actual AI form in an owned fitted viewport; not the Settings scene or a live provider connection.
@MainActor
final class DesktopModelsLayoutTests: XCTestCase {
    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    private func control(_ title: String, role: NSAccessibility.Role, in root: NSView) throws -> DesktopAccessibilityDriver.Element {
        let elements = try DesktopAccessibilityDriver.elements(in: root)
        let candidates = elements.filter {
            $0.accessibilityRole() == role && $0.hasAccessibleName(title)
        }
        if candidates.count != 1 {
            observePopupRelations(elements, title: title, role: role, matches: candidates.count)
        }
        XCTAssertEqual(candidates.count, 1, "The real form control must have one unambiguous accessible identity")
        return try XCTUnwrap(candidates.first)
    }

    private func observePopupRelations(
        _ elements: [DesktopAccessibilityDriver.Element], title: String, role: NSAccessibility.Role, matches: Int
    ) {
        // Observe documented label relationships without changing control selection.
        let requested = ["Provider", "Model", "Connect provider", "component"].contains(title) ? title : "other"
        let requestedRole = role == .popUpButton ? "popup" : role == .button ? "button" : "other"
        let popups = elements.filter { $0.accessibilityRole() == .popUpButton }
        @MainActor func namedStaticText(_ value: Any?, _ name: String) -> Bool {
            guard let value else { return false }
            let element = DesktopAccessibilityDriver.Element(object: value as AnyObject)
            guard element.accessibilityRole() == .staticText else { return false }
            return element.accessibilityLabel() == name || element.accessibilityTextValue() == name
        }
        let relationships = popups.prefix(16).map { popup in
            let object = popup.object
            let titleElement = object.accessibilityTitleUIElement?() ??
                object.accessibilityAttributeValue?(.titleUIElement)
            let labelElements = object.accessibilityLabelUIElements?() ?? []
            return "titlePresent=" + String(titleElement != nil) +
                ",titleProvider=" + String(namedStaticText(titleElement, "Provider")) +
                ",titleModel=" + String(namedStaticText(titleElement, "Model")) +
                ",labelsProvider=" + String(labelElements.prefix(16).contains { namedStaticText($0, "Provider") }) +
                ",labelsModel=" + String(labelElements.prefix(16).contains { namedStaticText($0, "Model") }) +
                ",labelElementCount=" + String(labelElements.count) +
                ",labelsBoundReached=" + String(labelElements.count > 16)
        }
        let line = "models-control requested=" + requested + " role=" + requestedRole +
            " matches=" + String(matches) + " popupCount=" + String(popups.count) +
            " popupBoundReached=" + String(popups.count > 16) + " relationships=[" +
            relationships.joined(separator: ";") + "]\n"
        try? FileHandle.standardError.write(contentsOf: Data(line.utf8))
    }

    private func assertContained(_ frame: NSRect, in viewport: NSRect) {
        XCTAssertTrue([frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite))
        XCTAssertGreaterThan(frame.width, 0)
        XCTAssertGreaterThan(frame.height, 0)
        XCTAssertTrue(viewport.contains(frame), "The complete native control must fit the actual form viewport")
    }

    func testAIFormNativeLabelRelationshipsWithoutScreenCaptureKit() async throws {
        let overview = ModelsOverview(
            assignmentDisplays: [:],
            capabilities: [],
            inference: InferenceOverview(backends: [:], assignments: [:]),
            catalog: [],
            installed: []
        )
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: Data(
            #"{"url":"https://gateway.example.com","token":"fixture-only"}"#.utf8
        ))
        store.api = try DesktopAPI(connection: connection)
        let context = try XCTUnwrap(store.apiContext)
        var completed = 0
        do {
            try await DesktopSnapshotRenderer.render(
                DesktopModelsView(initialOverview: overview, loadModels: false, context: context).environment(store),
                name: "models-form-native-label-relations-component", size: CGSize(width: 720, height: 600)
            ) { hosting in
                let window = try XCTUnwrap(hosting.window)
                XCTAssertEqual(hosting.bounds.size, NSSize(width: 720, height: 600))
                let elements = try DesktopAccessibilityDriver.elements(in: hosting)
                let popups = elements.filter { $0.accessibilityRole() == .popUpButton }
                self.observePopupRelations(elements, title: "component", role: .popUpButton, matches: popups.count)
                XCTAssertEqual(popups.count, 2, "Both real native model-form pickers must exist")
                for popup in popups {
                    self.assertContained(popup.accessibilityFrame(), in: window.frame)
                    XCTAssertTrue(popup.isAccessibilityEnabled())
                }
                let fields = self.descendants(hosting).compactMap { $0 as? NSSecureTextField }.filter {
                    $0.window === window && !$0.isHiddenOrHasHiddenAncestor
                }
                XCTAssertEqual(fields.count, 1, "The component must contain its actual native secure input")
                let key = try XCTUnwrap(fields.first)
                XCTAssertTrue(key.isEnabled)
                self.assertContained(window.convertToScreen(key.convert(key.bounds, to: nil)), in: window.frame)
                XCTAssertTrue(store.apiContext === context && context.isCurrent)
                completed += 1
            }
        } catch {
            store.api = nil
            await context.drain()
            throw error
        }
        store.api = nil
        await context.drain()
        XCTAssertEqual(completed, 2, "Both component appearances must observe the real native form")
    }

    func testFreshAndRestoredAIFormsKeepKeyAndModelControlsReachableAtFittedSizeInBothContrastEnvironments() async throws {
        let overview = ModelsOverview(assignmentDisplays: [:], capabilities: [
            CapabilityMeta(role: "agent", title: "Questions and answers", description: "The model that answers when you ask Omnesis.", icon: "chat"),
            CapabilityMeta(role: "embedder", title: "Search", description: "Find related information in your library.", icon: "search"),
        ], inference: InferenceOverview(backends: [:], assignments: [:]), catalog: [], installed: [])
        var completed = 0
        for restored in [false, true] {
            for increasedContrast in [false, true] {
                let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
                let connection = try JSONDecoder().decode(DesktopConnection.self, from: Data(
                    #"{"url":"https://gateway.example.com","token":"fixture-only"}"#.utf8
                ))
                store.api = try DesktopAPI(connection: connection)
                store.reviewModelsAfterRestore = restored
                let context = try XCTUnwrap(store.apiContext)
                let name = "models-form-fitted-" + (restored ? "restored" : "fresh") + (increasedContrast ? "-increased" : "-standard")
                let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
                do {
                    try await DesktopSnapshotRenderer.renderVisibleWindow(
                        DesktopModelsView(initialOverview: overview, loadModels: false, context: context)
                            .environment(store).environment(\.desktopContrast, increasedContrast ? .increased : .standard),
                        name: name, size: CGSize(width: 720, height: 600)
                    ) { hosting in
                        let window = try XCTUnwrap(hosting.window)
                        XCTAssertEqual(hosting.bounds.size, NSSize(width: 720, height: 600))
                        XCTAssertTrue(try DesktopAccessibilityDriver.contains("Choose how Omnesis answers", in: hosting))
                        XCTAssertTrue(try DesktopAccessibilityDriver.contains("usage charges", in: hosting))
                        XCTAssertEqual(try DesktopAccessibilityDriver.contains("After restoring", in: hosting), restored)
                        try await DesktopSnapshotRenderer.captureOwnedWindow(
                            window, output: output, name: name + "-top", appearance: try XCTUnwrap(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua])),
                            requireActive: true
                        )
                        let scrolls = self.descendants(hosting).compactMap { $0 as? NSScrollView }.filter {
                            $0.window === window && !$0.isHiddenOrHasHiddenAncestor
                        }
                        XCTAssertEqual(scrolls.count, 1, "The model form must have one actual native scrolling surface")
                        let scroll = try XCTUnwrap(scrolls.first)
                        let document = try XCTUnwrap(scroll.documentView)
                        let original = scroll.contentView.bounds.origin
                        let overflow = document.bounds.height - scroll.contentView.bounds.height
                        if restored { XCTAssertGreaterThan(overflow, 1, "Restored choices must remain scrollable at the fitted height") }
                        if overflow > 1 {
                            let bottom = document.isFlipped ? document.bounds.maxY - scroll.contentView.bounds.height : document.bounds.minY
                            scroll.contentView.scroll(to: NSPoint(x: original.x, y: bottom))
                            scroll.reflectScrolledClipView(scroll.contentView)
                            try await Task.sleep(for: .milliseconds(100))
                            XCTAssertNotEqual(scroll.contentView.bounds.origin.y, original.y)
                            let gap = document.isFlipped ? document.bounds.maxY - scroll.contentView.bounds.maxY : scroll.contentView.bounds.minY - document.bounds.minY
                            XCTAssertEqual(gap, 0, accuracy: 1 / window.backingScaleFactor)
                        }
                        let viewport = window.convertToScreen(scroll.contentView.convert(scroll.contentView.bounds, to: nil))
                        let fields = self.descendants(hosting).compactMap { $0 as? NSSecureTextField }.filter {
                            $0.window === window && !$0.isHiddenOrHasHiddenAncestor
                        }
                        XCTAssertEqual(fields.count, 1, "The API key must be a real native secure input, not just a rendered label")
                        let key = try XCTUnwrap(fields.first)
                        XCTAssertTrue(key.isEnabled)
                        self.assertContained(window.convertToScreen(key.convert(key.bounds, to: nil)), in: viewport)
                        for title in ["Provider", "Model"] {
                            let picker = try self.control(title, role: .popUpButton, in: hosting)
                            XCTAssertTrue(picker.isAccessibilityEnabled())
                            self.assertContained(picker.accessibilityFrame(), in: viewport)
                        }
                        let connect = try self.control("Connect provider", role: .button, in: hosting)
                        XCTAssertFalse(connect.isAccessibilityEnabled(), "An empty provider/key/model must not authorize connecting")
                        self.assertContained(connect.accessibilityFrame(), in: viewport)
                        XCTAssertTrue(store.apiContext === context && context.isCurrent)
                        XCTAssertEqual(store.reviewModelsAfterRestore, restored)
                        XCTAssertNil(store.failure)
                        completed += 1
                    }
                } catch {
                    context.invalidate()
                    await context.drain()
                    throw error
                }
                context.invalidate()
                await context.drain()
            }
        }
        XCTAssertEqual(completed, 8, "Every appearance, restore state and local contrast environment must execute")
    }
}
