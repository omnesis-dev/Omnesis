// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window on the Ask page: before a question, and with an answer and what it cites.
@MainActor
final class DesktopGalleryAskTests: XCTestCase {
    private typealias Library = DesktopGalleryLibrary
    private typealias Ask = DesktopGalleryAskAnswers

    private static let question = "When does the marathon training start?"

    private func photograph(
        _ name: String, _ extra: DesktopGalleryLibrary.Answers = [:], prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-ask-" + name) {
            try await Library(extra).at(.ask)
        } prepare: { page in
            try await prepare(page)
        }
    }

    /// Opens the budget conversation, whose answer cites six documents of five sources.
    private func budget(
        _ name: String, size: CGSize = DesktopGallery.size, _ extra: DesktopGalleryLibrary.Answers = [:],
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-ask-" + name, size: size) {
            let library = try await Library([Ask.open: Ask.budget].merging(Library.colours) { $1 }.merging(extra) { $1 })
            library.store.askChat(for: library.store.apiContext).show(conversation: "conversation-1", in: library.store.apiContext)
            return library.at(.ask)
        } prepare: { page in
            try await page.shows("confirm the figures for travel")
            try await prepare(page)
        }
    }

    // MARK: Before a question

    func testBeforeAQuestion() async throws {
        try await photograph("no-source", ["GET /admin/sources": .json(#"{"items":[],"pendingRemovals":[]}"#)]) { page in
            try await page.shows(id: "chat-empty-title")
            try await page.shows("first source")
        }
        try await photograph("confidential", ["GET /agent/model": .json("""
        {"providerId":"example-private","providerLabel":"Example Private AI","modelName":"fictional-chat","available":true,"configured":true,
         "confidential":true}
        """)]) { page in
            try await page.shows(id: "chat-model")
        }
        try await photograph("typed") { page in
            try await page.type(Self.question, into: "chat-input")
            try await page.waits(for: "Send") { try page.enabled("chat-send") }
        }
    }

    func testAModelThatCannotAnswer() async throws {
        try await photograph("choose-model", Library.withoutModel) { page in
            try await page.shows("Choose an AI model to get answers")
        }
        try await photograph("model-silent", ["GET /agent/model": .json("""
        {"providerId":"home","providerLabel":"Home server","modelName":"fictional-chat","available":false,"configured":true}
        """)]) { page in
            try await page.shows("fictional-chat from Home server isn’t responding.")
        }
        try await photograph("model-unreachable", ["GET /agent/model": .status(502, #"{"error":"unavailable"}"#)]) { page in
            try await page.shows("reach your AI model")
        }
    }

    func testDeepResearchIsChosen() async throws {
        try await photograph("commands") { page in
            try await page.type("/deep", into: "chat-input")
            try await page.shows(id: "chat-commands")
        }
        try await photograph("deep-research-chosen") { page in
            try await page.type("/deep", into: "chat-input")
            try await page.press("chat-send")
            try await page.shows(id: "chat-deep-research")
            try await page.type("Compare the venues for the spring concert", into: "chat-input")
        }
    }

    func testStartingAConversation() async throws {
        try await photograph("starting", [Ask.open: .held]) { page in
            try await page.type(Self.question, into: "chat-input")
            try await page.press("chat-send")
            try await page.shows(id: "chat-working")
        }
        try await photograph("not-started", [Ask.open: .status(500, #"{"error":"unavailable"}"#)]) { page in
            try await page.type(Self.question, into: "chat-input")
            try await page.press("chat-send")
            try await page.shows("start the conversation")
        }
    }

    // MARK: An answer and its sources

    func testAFinishedAnswer() async throws {
        let table = """
        The plan runs for **eight weeks** and starts on 4 January.

        | Weeks | Long run | Pace |
        | --- | --- | --- |
        | 1–2 | 12 km | Easy |
        | 3–5 | 16 km | Steady |
        | 6–7 | 20 km | Race pace |
        | 8 | 8 km | Easy |

        The race is on **28 February**. The route is on [the organiser’s page](https://example.com/run).
        """
        let conversation = Ask.conversation(
            "conversation-2", "Marathon training plan", messages: [Ask.question(Self.question), Ask.answer(table)]
        )
        for (name, copies) in [("finished", false), ("copied", true)] {
            try await DesktopGallery.photograph("gallery-ask-" + name) {
                let library = try await Library([Ask.open: conversation])
                library.store.askChat(for: library.store.apiContext).show(conversation: "conversation-2", in: library.store.apiContext)
                return library.at(.ask)
            } prepare: { page in
                try await page.shows("The race is on")
                if copies { try await page.press(titled: "Copy answer") }
            }
        }
    }

    func testTheSourcesOfAnAnswer() async throws {
        try await budget("sources") { page in
            try await page.shows(id: "chat-document-doc-4")
            try await page.shows(id: "chat-document-source-doc-7")
        }
        try await budget("sources-timeline") { page in
            try await page.shows("Yes, they are in the budget.")
            try await page.reveal("chat-document-doc-12")
        }
        try await budget("source-opened", [
            "GET /documents/doc-7": DesktopGalleryDocumentTests.document(content: DesktopGalleryDocumentTests.budget),
        ]) { page in
            try await page.press("chat-document-doc-7")
            try await page.shows("reviews it on Friday")
            try await page.shows(id: "chat-document-original")
        }
    }

    func testTheSourcesInANarrowWindow() async throws {
        let narrow = CGSize(width: 860, height: 632)
        try await budget("sources-closed", size: narrow) { page in
            try await page.shows(id: "chat-evidence")
            try await page.reveal("chat-citations")
        }
        try await budget("sources-narrow", size: narrow) { page in
            try await page.press("chat-citations")
            try await page.shows(id: "chat-document-doc-4")
            try await page.shows(id: "chat-sources-close")
        }
    }
}
