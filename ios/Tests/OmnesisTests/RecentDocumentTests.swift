// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A recent item carries the files attached to it, from a gateway that puts them there.
final class RecentDocumentTests: XCTestCase {
    private func decode(_ json: String) throws -> RecentDocument {
        try JSONDecoder().decode(RecentDocument.self, from: Data(json.utf8))
    }

    func testAttachmentsComeInsideTheirDocument() throws {
        let chat = try decode("""
        {"id":"chat","sourceId":"chat:local","externalId":"chat","title":"Trail crew",
         "sourceCreatedAt":"2026-01-01T08:00:00Z","latestAt":"2026-01-01T12:00:00Z","attachmentCount":30,
         "attachments":[{"id":"plan","externalId":"chat/att/plan","title":"Plan.pdf","attachmentId":"plan",
                         "mimeType":"application/pdf","pages":3}]}
        """)
        XCTAssertEqual(chat.latestAt, "2026-01-01T12:00:00Z")
        XCTAssertEqual(chat.attachments.map(\.title), ["Plan.pdf"])
        XCTAssertEqual(chat.otherAttachments, 29)
        let without = chat.removingAttachment(id: "plan")
        XCTAssertEqual(without.attachments, [])
        XCTAssertEqual(without.otherAttachments, 29)
        XCTAssertEqual(chat.removingAttachment(id: "elsewhere"), chat)
    }

    func testADocumentWithoutReadableAttachmentsHasNone() throws {
        // A gateway that lists attachments on their own sends none inside.
        for attachments in ["", #","attachments":"unreadable""#] {
            let note = try decode("""
            {"id":"note","sourceId":"chat:local","externalId":"note","title":"Note",
             "sourceCreatedAt":"2026-01-01T07:00:00Z"\(attachments)}
            """)
            XCTAssertEqual(note.attachments, [])
            XCTAssertEqual(note.otherAttachments, 0)
            XCTAssertNil(note.latestAt)
        }
    }
}
