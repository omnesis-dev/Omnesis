// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// An update is one button wherever it is offered, and the app never shows a step it cannot take.
@MainActor
final class DesktopUpdateStepTests: XCTestCase {
    private let token = String(repeating: "a", count: 64)

    func testALibraryHeldForTheNewAppOffersOneButtonThatFinishesTheUpdate() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home","pending":"update"}"#)
        store.update = try update(#"{"phase":"application-replaced","currentVersion":"1.2.2","targetVersion":"1.2.3","message":"Omnesis was updated."}"#)
        try await render(DesktopOnboardingView().environment(store), "update-held") { view in
            XCTAssertEqual(try self.title(in: view), "Omnesis was updated to 1.2.3")
            XCTAssertEqual(try self.buttons(in: view), ["Finish Update"])
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("update-primary", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("background-review-recovery", in: view), "No detour through Settings")
        }
    }

    func testAnOlderAppSaysWhyAndOffersNothingItCannotDo() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home","pending":"update"}"#)
        store.update = try update(
            #"{"phase":"application-older","currentVersion":"1.2.2","targetVersion":"1.2.1","message":"The Omnesis in Applications is older than the version your library uses."}"#
        )
        try await render(DesktopOnboardingView().environment(store), "update-older") { view in
            XCTAssertEqual(try self.title(in: view), "This Omnesis is older than your library")
            XCTAssertEqual(try self.buttons(in: view), [])
        }
    }

    func testBeforeItsStatusArrivesAHeldLibraryStillOffersAReview() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home","pending":"update"}"#)
        try await render(DesktopOnboardingView().environment(store), "update-held-unknown") { view in
            XCTAssertEqual(try self.title(in: view), "Omnesis is finishing an update")
            XCTAssertEqual(try self.buttons(in: view), ["Review Update"])
        }
    }

    func testSettingsOffersAReleaseAsOneUpdateButtonAndNoSecondCard() async throws {
        let store = try store(#"{"phase":"ready","mode":"home","encrypted":true}"#)
        store.update = try update(
            #"{"phase":"available","currentVersion":"1.0.0","targetVersion":"1.1.0","message":"A new version.","confirmationId":"\#(token)"}"#
        )
        try await render(NavigationStack { DesktopUpdatesView(loadStatus: false) }.environment(store), "update-available") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis 1.1.0 is available", in: view))
            XCTAssertEqual(try self.buttons(in: view), ["Update to 1.1.0"])
        }
    }

    func testSettingsFinishesAHeldLibraryWithTheSameButton() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home","pending":"update"}"#)
        store.update = try update(#"{"phase":"application-replaced","currentVersion":"1.2.2","targetVersion":"1.2.3","message":"Updated."}"#)
        try await render(NavigationStack { DesktopUpdatesView(loadStatus: false) }.environment(store), "update-settings-held") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis was updated to 1.2.3", in: view))
            XCTAssertEqual(try self.buttons(in: view), ["Finish Update"])
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("A newer copy", in: view))
        }
    }

    // MARK: Fixtures

    private func store(_ json: String) throws -> DesktopStore {
        let result = DesktopStore(startRuntime: false)
        result.state = try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
        return result
    }

    private func update(_ fields: String) throws -> DesktopUpdatePresentation {
        let json = #"{"kind":"desktopUpdate","# + fields.dropFirst()
        return try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(json.utf8))
    }

    private func title(in view: NSView) throws -> String? {
        let title = try DesktopAccessibilityDriver.element("onboarding-page-title", in: view)
        return title.accessibilityTextValue() ?? title.accessibilityLabel()
    }

    private func buttons(in view: NSView) throws -> [String] {
        try DesktopAccessibilityDriver.elements(in: view).filter { $0.accessibilityRole() == .button }
            .compactMap { $0.accessibilityTextValue() ?? $0.accessibilityLabel() }
    }

    private func render(_ view: some View, _ name: String, validate: @escaping (NSView) throws -> Void) async throws {
        try await DesktopSnapshotRenderer.render(view, name: name, size: CGSize(width: 900, height: 820), validate: validate)
    }
}
