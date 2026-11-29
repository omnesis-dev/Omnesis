// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// A local Return key in the actual Root composer, backed by the owned scripted HTTP/SSE fixture.
@MainActor
final class DesktopChatReturnKeyTests: XCTestCase {
    private enum FixtureFailure: Error { case autoSubmittedDraft, notOwnedEditor, invalidOwnedEvent }

    private func wait(_ condition: @MainActor () async throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(8)
        while ContinuousClock.now < deadline {
            let ready = try await condition()
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            if ready { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        throw URLError(.timedOut)
    }

    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    func testReturnInTheOwnedFocusedComposerSendsExactlyOneRealRequestAndCompletes() async throws {
        let fixture = try await ScriptedAgentFixture.start()
        defer { fixture.writeEvidence(name: "hosted-return-http-status")
            fixture.stop()
        }
        DesktopActionRouter.shared.pending = nil
        defer { DesktopActionRouter.shared.pending = nil }
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ]))
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.state = try JSONDecoder().decode(DesktopState.self, from: JSONSerialization.data(withJSONObject: [
            "phase": "ready", "mode": "home", "encrypted": true,
            "connection": ["url": fixture.url.absoluteString, "token": "gui-fixture-token"],
        ]))
        let api = try DesktopAPI(connection: connection)
        store.api = api
        let context = try XCTUnwrap(store.apiContext)
        let epoch = store.apiContextEpoch
        let hosting = NSHostingView(rootView: DesktopRootView().environment(store))
        hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 600)
        let window = NSWindow(
            contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.center()
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        @MainActor func closePresentation() async {
            window.orderOut(nil)
            window.contentView = nil
            window.close()
            store.api = nil
            await context.drain()
            api.session.invalidateAndCancel()
        }
        do {
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait {
                NSApp.keyWindow === window && window.isKeyWindow && NSApp.isActive &&
                    NSRunningApplication.current.isActive &&
                    (try? DesktopAccessibilityDriver.element("chat-input", in: hosting)) != nil
            }
            try await wait { try await fixture.status().streams == 1 }
            let question = "Summarize the fictional observatory notes."
            try DesktopAccessibilityDriver.type(question, into: "chat-input", in: hosting)
            try await wait { try DesktopAccessibilityDriver.element("chat-send", in: hosting).isAccessibilityEnabled() }
            let fields = descendants(hosting).compactMap { $0 as? NSTextField }.filter {
                $0.isEditable && !$0.isHiddenOrHasHiddenAncestor && $0.window === window
            }
            XCTAssertEqual(fields.count, 1)
            let field = try XCTUnwrap(fields.first)
            let editor = try XCTUnwrap(field.currentEditor() as? NSTextView)
            XCTAssertEqual(editor.string, question)
            XCTAssertTrue(window.firstResponder === editor && editor.isFieldEditor && editor.window === window)
            let before = try await fixture.status()
            XCTAssertEqual(before.sends, 0, "Typing a draft cannot send it automatically")
            XCTAssertTrue(before.messages.isEmpty)
            XCTAssertEqual(before.unauthorized, 0)
            guard before.sends == 0 else { throw FixtureFailure.autoSubmittedDraft }
            XCTAssertTrue(store.apiContext === context && context.isCurrent)
            XCTAssertEqual(store.apiContextEpoch, epoch)

            guard store.apiContext === context, context.isCurrent,
                  window.contentView === hosting, window.attachedSheet == nil, window.sheetParent == nil,
                  NSApp.windows.contains(where: { $0 === window }), NSApp.keyWindow === window,
                  window.isKeyWindow, NSApp.isActive, NSRunningApplication.current.isActive,
                  NSRunningApplication.current.processIdentifier == ProcessInfo.processInfo.processIdentifier,
                  window.firstResponder === editor, editor.isFieldEditor, editor.window === window,
                  field.window === window, field.currentEditor() === editor, field.isDescendant(of: hosting) else {
                XCTFail("Return requires this application's exact owned key window and actual focused composer editor")
                throw FixtureFailure.notOwnedEditor
            }
            let event = try XCTUnwrap(NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, characters: "\r", charactersIgnoringModifiers: "\r",
                isARepeat: false, keyCode: 36
            ))
            guard event.type == .keyDown, event.window === window, event.windowNumber == window.windowNumber,
                  event.windowNumber > 0, event.timestamp.isFinite,
                  event.locationInWindow.x.isFinite, event.locationInWindow.y.isFinite,
                  event.modifierFlags.isEmpty, event.keyCode == 36, event.characters == "\r",
                  event.charactersIgnoringModifiers == "\r", !event.isARepeat else {
                XCTFail("The local Return event must stay bound to the exact owned composer window")
                throw FixtureFailure.invalidOwnedEvent
            }
            NSApp.sendEvent(event)
            try await wait {
                let status = try await fixture.status()
                return try status.sends == 1 && DesktopAccessibilityDriver.contains("The fictional", in: hosting)
            }
            XCTAssertTrue(try DesktopAccessibilityDriver.element("chat-stop", in: hosting).isAccessibilityEnabled())
            try await fixture.complete()
            try await wait {
                try DesktopAccessibilityDriver.contains("Example reference: PROJECT-42", in: hosting) &&
                    (try? DesktopAccessibilityDriver.element("chat-stop", in: hosting)) == nil
            }
            let completed = try await fixture.status()
            XCTAssertEqual(completed.sends, 1)
            XCTAssertEqual(completed.cancels, 0)
            XCTAssertEqual(completed.unauthorized, 0)
            XCTAssertEqual(completed.messages.filter {
                $0.role == "user" && $0.parts.contains { $0.text == question }
            }.count, 1)
            XCTAssertTrue(store.apiContext === context && context.isCurrent)
            XCTAssertEqual(store.apiContextEpoch, epoch)
        } catch {
            await closePresentation()
            throw error
        }
        await closePresentation()
        try await wait { try await fixture.status().streams == 0 }
        let final = try await fixture.status()
        XCTAssertEqual(final.sends, 1, "Completion and retirement cannot duplicate the Return submission")
        XCTAssertEqual(final.cancels, 0)
        XCTAssertEqual(final.unauthorized, 0)
    }
}
