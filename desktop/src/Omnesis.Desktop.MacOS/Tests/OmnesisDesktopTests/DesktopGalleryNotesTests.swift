// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window on Tell Omnesis: writing a note, and the notes told before.
@MainActor
final class DesktopGalleryNotesTests: XCTestCase {
    private typealias Reply = PortalFixture.Reply

    private static let list = "GET /notes/history", saving = "POST /notes", shared = "GET /notes/share/n1"
    private static let refused = Reply.status(500, #"{"error":"unavailable"}"#)
    private static let read = #"{"state":"done","receipt":{"text":"Omnesis will remember this.","changes":[]}}"#

    private static func note(
        _ id: String, _ text: String, day: String = "2026-03-01", from surface: String = "macos-app", agent: String = read
    )
        -> String {
        #"""
        {"id":"\#(id)","day":"\#(day)","capturedAt":"\#(day)T14:30:00Z","updatedAt":"\#(day)T14:30:00Z","text":"\#(text)",
         "surface":"\#(surface)","agent":\#(agent)}
        """#
    }

    private nonisolated static func page(_ notes: [String], next: String? = nil) -> Reply {
        let info = next.map { #"{"hasMore":true,"nextCursor":"\#($0)"}"# } ?? #"{"hasMore":false}"#
        return .json(#"{"entries":[\#(notes.joined(separator: ","))],"pageInfo":\#(info)}"#)
    }

    private static let paint = note("n1", "Two tins of blue paint for the hallway")
    private static let plumber = note("n2", "The plumber comes on Thursday", from: "portal")

    /// Opens the page on `notes`, with `draft` being written.
    private func photograph(
        _ name: String, _ notes: Reply = page([]), draft: String = "", _ extra: DesktopGalleryLibrary.Answers = [:],
        prepare: @MainActor (DesktopGalleryPage, DesktopNotesModel) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-notes-" + name) {
            try await DesktopGalleryLibrary([Self.list: notes].merging(extra) { $1 }).at(.notes)
        } prepare: { page in
            let model = try XCTUnwrap(page.store.apiContext).notes
            try await page.waits(for: "the notes") { model.loaded }
            model.draft = draft
            try await prepare(page, model)
        }
    }

    // MARK: Writing

    func testWritingANote() async throws {
        try await photograph("empty") { page, _ in
            try await page.shows("No notes yet")
        }
        try await photograph("written", draft: "The spare key is in the drawer") { page, _ in
            try await page.waits(for: "Save") { try page.enabled("notes-save") }
        }
        let saved = Self.note("n1", "The spare key is in the drawer", agent: #"{"state":"pending"}"#)
        try await photograph("saved", draft: "The spare key is in the drawer", [Self.saving: .json(saved)]) { page, _ in
            try await page.press("notes-save")
            try await page.shows("Saved")
            try await page.shows("Waiting")
        }
    }

    func testANoteThatWasNotSaved() async throws {
        let failing = [Self.saving: Self.refused]
        try await photograph("not-saved", draft: "Call the plumber", failing) { page, _ in
            try await page.press("notes-save")
            try await page.shows("Your note was not saved. Try again.")
        }
        try await photograph("previous", draft: "Call the plumber", failing) { page, model in
            try await page.press("notes-save")
            try await page.shows("Your note was not saved. Try again.")
            model.draft = "Buy paint"
            try await page.shows("The previous note may not have saved")
        }
        try await photograph("discard-previous", draft: "Call the plumber", failing) { page, model in
            try await page.press("notes-save")
            try await page.shows("Your note was not saved. Try again.")
            model.draft = "Buy paint"
            try await page.press("notes-discard-previous")
            try await page.shows("Discard the previous note from this Mac?")
        }
    }

    func testANoteThatIsTooLongIsNotSent() async throws {
        let line = "Notes from the planning meeting, copied whole. "
        let long = String(String(repeating: line, count: 200).prefix(DesktopNotesModel.limit)) + "x"
        try await photograph("too-long", draft: long) { page, model in
            try await page.shows("A note can have 8,192 characters. This one has 8,193.")
            XCTAssertFalse(try page.enabled("notes-save"))
            try await model.save(context: XCTUnwrap(page.store.apiContext))
            XCTAssertNil(model.previousFailure)
            XCTAssertEqual(model.draft, long, "The note stays to be shortened")
        }
    }

    // MARK: Told before

    func testNotesByDay() async throws {
        try await photograph("days", Self.page([
            Self.paint,
            Self.note("n2", "Ask David Lin about the Q4 budget draft", from: "ios-app", agent: #"{"state":"failed"}"#),
            Self.note("n3", "The marathon entry closes on 12 April", day: "2026-02-27", from: "ios-siri"),
        ])) { page, _ in
            try await page.shows("Not read")
            try await page.shows("The marathon entry closes")
        }
        try await photograph(
            "reading",
            Self.page([Self.note("n1", "Two tins of blue paint for the hallway", agent: #"{"state":"running"}"#)])
        ) {
            page, _ in
            try await page.shows("Reading")
        }
    }

    /// A voice note has no words until they are written down, and only this Mac's own notes are "This Mac".
    func testAVoiceNoteBeingWrittenDown() async throws {
        let voice = #"{"id":"n1","day":"2026-03-01","capturedAt":"2026-03-01T14:30:00Z","updatedAt":"2026-03-01T14:30:00Z","text":"","#
            + #""surface":"ios-app","transcription":"pending","agent":{"state":"pending"}}"#
        try await photograph("voice-pending", Self.page([voice])) { page, _ in
            try await page.shows("Voice note")
        }
        func note(from device: String?) -> NoteEntry {
            NoteEntry(
                id: "n1", day: "2026-03-01", capturedAt: "2026-03-01T14:30:00Z", updatedAt: "2026-03-01T14:30:00Z", text: "Paint",
                surface: "macos-app", deviceId: device
            )
        }
        let connection = try JSONDecoder().decode(
            DesktopConnection.self, from: Data(#"{"url":"http://localhost","token":"t","deviceId":"d1","collectorDeviceId":"d2"}"#.utf8)
        )
        XCTAssertEqual(["d1", "d2"].map { DesktopNoteRow.origin(note(from: $0), connection: connection) }, ["This Mac", "This Mac"])
        for other in ["d3", nil] {
            XCTAssertNotEqual(DesktopNoteRow.origin(note(from: other), connection: connection), "This Mac")
        }
    }

    func testALongNoteOpensToItsEnd() async throws {
        let steps = "Open the lid slowly, check the filter, and wipe the seal with a dry cloth before you close it again. "
        let long = Self.page([
            Self.note(
                "n1",
                #"How to look after the coffee machine\n"# + String(repeating: steps, count: 9) + "Then run it once with water."
            ),
            Self.plumber,
        ])
        try await photograph("long", long) { page, _ in
            try await page.shows("Show More")
            XCTAssertFalse(try page.enabled("notes-note-n2"), "A note that fits has nothing to open")
        }
        try await photograph("long-open", long) { page, _ in
            try await page.press("notes-note-n1")
            try await page.shows("Show Less")
        }
    }

    func testChangingANote() async throws {
        let notes = Self.page([Self.paint, Self.plumber])
        try await photograph("editing", notes) { page, model in
            try await page.choose("Edit…", from: "Note actions")
            try await page.shows(id: "notes-edit-save")
            XCTAssertEqual(model.editing, "n1")
        }
        try await photograph("edit-not-saved", notes, ["PATCH /notes/n1": Self.refused]) { page, model in
            try await page.choose("Edit…", from: "Note actions")
            model.editText = "Three tins of blue paint for the hallway"
            try await page.press("notes-edit-save")
            try await page.shows("Your change was not saved. Try again.")
            try await page.shows(id: "notes-change-failed")
            XCTAssertNil(model.failure, "The notes themselves are fine")
            model.editing = nil
            try await page.hides("Your change was not saved. Try again.")
            try await page.choose("Edit…", from: "Note actions")
            try await page.press("notes-edit-save")
            try await page.shows(id: "notes-change-failed")
        }
        try await photograph("delete", notes) { page, _ in
            try await page.choose("Delete…", from: "Note actions")
            try await page.shows("Delete this note?")
        }
    }

    func testOlderNotes() async throws {
        let notes = Self.page([Self.plumber], next: "older")
        try await photograph("older", notes) { page, _ in
            try await page.shows(id: "notes-load-more")
        }
        try await photograph("older-failed", notes, ["GET /notes/history?limit=25&cursor=older": Self.refused]) { page, _ in
            try await page.press("notes-load-more")
            try await page.shows("Older notes couldn’t be loaded. Try again.")
        }
        try await photograph("failed", Self.refused) { page, _ in
            try await page.shows("Your notes could not be loaded.")
        }
    }

    // MARK: Shared from a phone

    private static let items = Reply.json("""
    {"status":"ready","items":[
     {"kind":"file","name":"route-plan.pdf","status":"ready","mimeType":"application/pdf","size":182000,"documentId":"d1"},
     {"kind":"url","name":"example.com","title":"A walk along the canal","url":"https://example.com/story","status":"ready",
      "enrich":"metadata","documentId":"d2"}]}
    """)

    func testWhatAPhoneShared() async throws {
        let notes = Self.page([Self.note("n1", "Shared 2 items", from: "ios-share"), Self.plumber])
        try await photograph("shared", notes, [Self.shared: Self.items]) { page, _ in
            try await page.shows("A walk along the canal")
        }
        try await photograph("shared-gone", notes, [Self.shared: Self.items]) { page, _ in
            try await page.press("notes-shared-0")
            try await page.shows(id: "document-retry")
        }
        try await photograph("shared-failed", notes, [Self.shared: Self.refused]) { page, _ in
            try await page.shows(id: "notes-shared-retry")
        }
    }
}
