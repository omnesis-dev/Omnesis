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

    private enum Phase: String {
        case materialize, ownedComposerReady, streamReady, typeDraft, sendEnabled, editorProof, returnDispatch
        case sendReceived, completedAnswer, presentationRetirement, streamsRetired, finalStatus
    }

    private enum Fact: String, CaseIterable {
        case keyMatches, windowKey, appActive, runningActive, inputFound, contextCurrent, epochMatches, editorOwned
        case eventReturned, streamsZero, streamsOne, sendsZero, sendsOne, unauthorizedZero
    }

    private var phase = Phase.materialize
    // Each fact retains its last original read; fields can come from different polls.
    private var facts: [Fact: Bool] = [:]
    private var failureObserved = false

    private func observed(_ fact: Fact, _ value: Bool) -> Bool {
        facts[fact] = value
        return value
    }

    private func observedStatus(_ status: ScriptedAgentFixture.Status) -> ScriptedAgentFixture.Status {
        facts[.streamsZero] = status.streams == 0
        facts[.streamsOne] = status.streams == 1
        facts[.sendsZero] = status.sends == 0
        facts[.sendsOne] = status.sends == 1
        facts[.unauthorizedZero] = status.unauthorized == 0
        return status
    }

    private func observeFailure() {
        guard !failureObserved else { return }
        failureObserved = true
        var line = "return-key phase=" + phase.rawValue + " event=failed"
        for fact in Fact.allCases {
            line += " " + fact.rawValue + "=" + (facts[fact].map { String($0) } ?? "unobserved")
        }
        try? FileHandle.standardError.write(contentsOf: Data((line + "\n").utf8))
    }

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

    func testReturnInTheOwnedFocusedComposerSendsExactlyOneRealRequestAndCompletes() async throws {
        // The server completes this turn without waiting for a partial frame to render.
        // DesktopHostedChatFlowTests holds the answer open to exercise the live Stop control.
        let fixture = try await ScriptedAgentFixture.start(completeAnswer: true)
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
            phase = .materialize
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            phase = .ownedComposerReady
            try await wait {
                self.observed(.keyMatches, NSApp.keyWindow === window) && self.observed(.windowKey, window.isKeyWindow) &&
                    self.observed(.appActive, NSApp.isActive) && self.observed(.runningActive, NSRunningApplication.current.isActive) &&
                    self.observed(.inputFound, (try? DesktopAccessibilityDriver.element("chat-input", in: hosting)) != nil)
            }
            phase = .streamReady
            try await wait { try await self.observedStatus(fixture.status()).streams == 1 }
            let question = "Summarize the fictional observatory notes."
            phase = .typeDraft
            let sidebarDraft = try DesktopAccessibilityDriver.element("sidebar-conversations-search", in: hosting).accessibilityTextValue()
            let field = try DesktopAccessibilityDriver.type(question, into: "chat-input", in: hosting)
            XCTAssertEqual(
                try DesktopAccessibilityDriver.element("sidebar-conversations-search", in: hosting).accessibilityTextValue(),
                sidebarDraft,
                "Typing into the composer must not change the adjacent conversation search"
            )
            phase = .sendEnabled
            try await wait { try DesktopAccessibilityDriver.element("chat-send", in: hosting).isAccessibilityEnabled() }
            phase = .editorProof
            XCTAssertTrue(field.window === window && field.isDescendant(of: hosting), "The named composer owns the edited native field")
            let editor = try XCTUnwrap(field.currentEditor() as? NSTextView)
            XCTAssertEqual(editor.string, question)
            XCTAssertTrue(observed(.editorOwned, window.firstResponder === editor && editor.isFieldEditor && editor.window === window))
            let before = try await observedStatus(fixture.status())
            XCTAssertEqual(before.sends, 0, "Typing a draft cannot send it automatically")
            XCTAssertTrue(before.messages.isEmpty)
            XCTAssertEqual(before.unauthorized, 0)
            guard before.sends == 0 else { throw FixtureFailure.autoSubmittedDraft }
            XCTAssertTrue(observed(.contextCurrent, store.apiContext === context && context.isCurrent))
            let observedEpoch = store.apiContextEpoch
            facts[.epochMatches] = observedEpoch == epoch
            XCTAssertEqual(observedEpoch, epoch)

            phase = .returnDispatch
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
            facts[.eventReturned] = true
            // The fixture acknowledges the POST before streaming the answer. Wait for its
            // saved reply before forcing synchronous layout, then poll only the window.
            phase = .sendReceived
            try await wait {
                let status = try await self.observedStatus(fixture.status())
                return status.sends > 0 && status.messages.last?.role == "assistant"
            }
            phase = .completedAnswer
            try await wait {
                let elements = try DesktopAccessibilityDriver.elements(in: hosting)
                let reference = "Example reference: PROJECT-42"
                return elements.contains {
                    ($0.accessibilityLabel() ?? "").contains(reference) || ($0.accessibilityTextValue() ?? "").contains(reference)
                } && !elements.contains { $0.accessibilityIdentifier() == "chat-stop" }
            }
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("The fictional", in: hosting))
            let completed = try await observedStatus(fixture.status())
            XCTAssertEqual(completed.creates, 1)
            XCTAssertEqual(completed.sends, 1)
            XCTAssertEqual(completed.cancels, 0)
            XCTAssertEqual(completed.unauthorized, 0)
            XCTAssertEqual(completed.messages.filter {
                $0.role == "user" && $0.parts.contains { $0.text == question }
            }.count, 1)
            XCTAssertTrue(store.apiContext === context && context.isCurrent)
            XCTAssertEqual(store.apiContextEpoch, epoch)
        } catch {
            observeFailure()
            await closePresentation()
            throw error
        }
        phase = .presentationRetirement
        await closePresentation()
        phase = .streamsRetired
        do {
            try await wait { try await self.observedStatus(fixture.status()).streams == 0 }
            phase = .finalStatus
            let final = try await observedStatus(fixture.status())
            XCTAssertEqual(final.sends, 1, "Completion and retirement cannot duplicate the Return submission")
            XCTAssertEqual(final.cancels, 0)
            XCTAssertEqual(final.unauthorized, 0)
        } catch {
            observeFailure()
            throw error
        }
    }
}
