// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// A document, and its timeline, that the library could not give at first and gives when asked again. Every document
/// here is invented.
@MainActor
final class DesktopTryAgainTests: XCTestCase {
    private let document = "GET /documents/doc-7", trail = "GET /documents/doc-7/trail"
    private let unavailable = PortalFixture.Reply.status(503, #"{"error":"unavailable"}"#)
    private let found = DesktopGalleryDocumentTests.document(content: DesktopGalleryDocumentTests.budget)

    private func open(
        _ name: String, _ answers: DesktopGalleryLibrary.Answers,
        then act: @MainActor (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        let hit = DesktopGallerySearchAnswers.hit("doc-7", "mail:maya", "email", "Q4 budget review", "Opened from here.", day: "2026-11-30")
        var library: DesktopGalleryLibrary?
        try await DesktopGallery.photograph(name) {
            let opened = try await DesktopGalleryLibrary(
                ["POST /search": DesktopGallerySearchAnswers.results([hit])].merging(answers) { $1 }
            )
            library = opened
            return opened.at(.search)
        } prepare: { page in
            try await page.type("budget", into: "library-search-input")
            try await page.press("library-search-submit")
            try await page.press("search-document-doc-7")
            try await act(page, XCTUnwrap(library))
        }
    }

    func testADocumentThatDidNotOpenIsReadAgain() async throws {
        try await open("document-tried-again", [document: unavailable]) { page, library in
            try await page.shows(id: "chat-document-error")
            library.answer(document, found)
            try await page.press("document-retry")
            try await page.shows("reviews it on Friday")
            try await page.waits(for: "the failure to leave") { try !page.enabled("document-retry") }
        }
    }

    func testATimelineThatWasNotBuiltIsBuiltAgainAndLeadsToItsDocuments() async throws {
        let answers = DesktopGalleryDocumentTests.connected.merging([
            trail: unavailable, "GET /documents/doc-4": DesktopGalleryDocumentTests.document(
                "doc-4", source: "notes:local", title: "Planning meeting notes", content: "David Lin asked for the figures.", type: "note"
            ),
        ]) { $1 }
        try await open("timeline-tried-again", answers) { page, library in
            try await page.press(titled: "Timeline")
            try await page.shows("timeline could not be built")
            library.answer(trail, DesktopGalleryDocumentTests.trail)
            try await page.press("document-timeline-retry")
            try await page.shows(id: "chat-document-doc-4")
            XCTAssertFalse(try page.enabled("chat-document-doc-7"), "The document being read opens nothing")
            try await page.press("chat-document-doc-4")
            try await page.shows("David Lin asked for the figures.")
        }
    }
}
