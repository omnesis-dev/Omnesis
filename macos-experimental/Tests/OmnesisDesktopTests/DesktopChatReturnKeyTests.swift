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
    // Each fact retains its last original read; fields can come from different polls. The server's counts are
    // read again when the test fails, so the failure line never reports an earlier phase's counts.
    private var facts: [Fact: Bool] = [:]
    private var failureObserved = false
    private let started = ContinuousClock.now
    /// Each distinct state the chat passed through while the answer was awaited, with the time since the test began.
    private var chatStates: [String] = []
    /// Samples the main thread from outside it if the main actor stops making progress after Return.
    private let stallSampler = MainThreadStallSampler(label: "return-key")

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

    private func elapsed() -> String {
        let duration = ContinuousClock.now - started
        return String(format: "%.3fs", Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18)
    }

    private func recordChatState(_ chat: DesktopChat) {
        let state = "busy=\(chat.busy) opening=\(chat.opening) checkingModel=\(chat.checkingModel) " +
            "needsModel=\(chat.needsModel) model=\(chat.model != nil) session=\(chat.sessionId ?? "none") " +
            "failure=\(chat.failure ?? "none") inputLength=\(chat.input.count) turns=\(chat.engine.turns.count) " +
            "answerLength=\(chat.latestAnswerText?.count ?? -1) sendTrace=\(chat.lastSendTrace ?? "none")"
        guard chatStates.last.map({ !$0.hasSuffix(" " + state) }) ?? true else { return }
        chatStates.append(elapsed() + " " + state)
    }

    /// Records the failure with the error the test actually raised, before the window closes: tearing down the
    /// SwiftUI hierarchy throws and catches errors of its own, which XCTest would otherwise report in its place.
    private func observeFailure(_ error: Error, fixture: ScriptedAgentFixture, chat: DesktopChat?) async {
        guard !failureObserved else { return }
        failureObserved = true
        stallSampler.stop()
        let failedPhase = phase
        for fact in [Fact.streamsZero, .streamsOne, .sendsZero, .sendsOne, .unauthorizedZero] {
            facts[fact] = nil
        }
        var statusRead = "fresh"
        do { _ = try await observedStatus(fixture.status()) } catch { statusRead = "failed(\(error))" }
        if let chat { recordChatState(chat) }
        var line = "return-key phase=" + failedPhase.rawValue + " event=failed at=" + elapsed() + " error=\(error)"
        line += " status=" + statusRead
        for fact in Fact.allCases {
            line += " " + fact.rawValue + "=" + (facts[fact].map { String($0) } ?? "unobserved")
        }
        for state in chatStates {
            line += "\nreturn-key chat " + state
        }
        try? FileHandle.standardError.write(contentsOf: Data((line + "\n").utf8))
        XCTFail("Return-key test failed in phase \(failedPhase.rawValue): \(error)")
    }

    private func wait(_ condition: @MainActor () async throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(8)
        while ContinuousClock.now < deadline {
            stallSampler.beat()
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
        // The fixture controls the window size. Avoid remeasuring the whole transcript for
        // window constraints and rendering intermediate animation frames on each stream event.
        let root = DesktopRootView().environment(store).transaction { transaction in
            transaction.animation = nil
            transaction.disablesAnimations = true
        }
        let hosting = NSHostingView(rootView: root)
        hosting.sizingOptions = []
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
            stallSampler.start()
            NSApp.sendEvent(event)
            facts[.eventReturned] = true
            // The fixture acknowledges the POST before streaming the answer. Let the
            // chat consume the reply before forcing synchronous layout on the main actor.
            phase = .sendReceived
            try await wait {
                let chat = store.askChat(for: context)
                self.recordChatState(chat)
                return !chat.busy && chat.latestAnswerText?.contains("Example reference: PROJECT-42") == true
            }
            stallSampler.stop()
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
            // The failure is recorded before the presentation closes; rethrowing afterwards would let XCTest
            // report an error the SwiftUI teardown raised instead of this one.
            await observeFailure(error, fixture: fixture, chat: store.askChat(for: context))
            await closePresentation()
            return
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
            await observeFailure(error, fixture: fixture, chat: nil)
        }
    }
}
