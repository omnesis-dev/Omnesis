// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Which conversations the sidebar marks as being answered.
@MainActor
final class DesktopAnsweringTests: XCTestCase {
    func testAConversationKeepsItsMarkUntilItsAnswerEnds() async {
        let answering = DesktopAnswering()
        answering.note(nil, busy: true)
        XCTAssertEqual(answering.conversations, [])
        for id in ["open", "left", "unsure"] {
            answering.note(id, busy: true)
        }
        var asked: Set<String> = []
        let ended = await answering.check(except: "open") { id in
            asked.insert(id)
            if id == "unsure" { throw URLError(.timedOut) }
            return false
        }
        XCTAssertTrue(ended)
        XCTAssertEqual(asked, ["left", "unsure"], "The conversation on Ask reports its own answer")
        XCTAssertEqual(answering.conversations, ["open", "unsure"], "An unanswered check changes nothing")
        let again = await answering.check(except: "open") { _ in true }
        XCTAssertFalse(again)
        XCTAssertEqual(answering.conversations, ["open", "unsure"])
        answering.note("open", busy: false)
        XCTAssertEqual(answering.conversations, ["unsure"])
    }

    func testTheLibrarySaysWhenAnAnswerLeftBehindEnds() async throws {
        let busy = Locked(true)
        let fixture = try PortalFixture { request in
            switch request.url?.path {
            case "/agent/sessions/going/controls":
                .json(#"{"busy":\#(busy.withLock { $0 }),"queuedMessages":[]}"#)
            case "/agent/sessions/gone/controls": .status(404)
            case "/agent/sessions/down/controls": .status(503)
            default: .json(#"{"conversations":[],"nextCursor":null}"#)
            }
        }
        let context = DesktopAPIContext(api: fixture.api, id: 1), chat = DesktopChat()
        chat.bind(fixture.api, context: context)
        for id in ["going", "gone", "down"] {
            chat.answering.note(id, busy: true)
        }
        await chat.checkAnswering(in: context)
        XCTAssertEqual(chat.answering.conversations, ["going", "down"], "A conversation the library let go of has no answer under way")
        busy.withLock { $0 = false }
        await chat.checkAnswering(in: context)
        XCTAssertEqual(chat.answering.conversations, ["down"])
        XCTAssertTrue(fixture.requests.contains { $0.url?.path == "/agent/conversations" }, "An ended answer can rename its conversation")
    }
}
