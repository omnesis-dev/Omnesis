// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window with a document open, reached from a search as a person reaches it.
@MainActor
final class DesktopGalleryDocumentTests: XCTestCase {
    private typealias Library = DesktopGalleryLibrary

    /// Opens `id` from a search result, in a library that also answers `extra`.
    static func photograph(
        _ name: String, opening id: String = "doc-7", titled title: String = "Q4 budget review", in source: String = "mail:maya",
        _ extra: DesktopGalleryLibrary.Answers,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        let hit = DesktopGallerySearchAnswers.hit(id, source, "email", title, "Opened from here.", day: "2026-11-30")
        let search = ["POST /search": DesktopGallerySearchAnswers.results([hit])]
        try await DesktopGallery.photograph("gallery-library-" + name) {
            try await Library(search.merging(extra) { $1 }).at(.search)
        } prepare: { page in
            try await page.type("budget", into: "library-search-input")
            try await page.press("library-search-submit")
            try await page.press("search-document-" + id)
            try await page.shows(id: "chat-document-title")
            try await prepare(page)
        }
    }

    // MARK: Documents

    static func document(
        _ id: String = "doc-7", source: String = "mail:maya", title: String = "Q4 budget review", content: String, type: String = "email",
        metadata: String = "", extra: String = ""
    )
        -> PortalFixture.Reply {
        .json("""
        {"id":"\(id)","provider_id":"example","source_id":"\(source)","external_id":"entry-0007","title":"\(title)",
         "content":"\(content)","content_hash":"h","source_created_at":"2026-11-30T09:15:00Z",
         "source_updated_at":"2026-12-01T10:00:00Z","ingested_at":"2026-12-01T10:05:00Z","device_name":"Maya’s MacBook Pro",
         "metadata":{"sourceUrl":"https://mail.example.org/messages/entry-0007","documentType":"\(type)"\(metadata)}\(extra)}
        """)
    }

    static let budget = #"Hello everyone,\n\nThe planning group agreed the Q4 budget. Maya Reeves owns the first draft and David Lin "#
        + #"reviews it on Friday.\n\n- Travel stays flat\n- Two new laptops for the studio\n- Training moves to January\n\nThank you, Maya"#

    private static let ordinary: Library.Answers = ["GET /documents/doc-7": document(content: budget)]

    private static let files = #","extra":{"folder":"Inbox","labels":["work","budget"],"attachments":["#
        + #"{"filename":"budget.pdf","mimeType":"application/pdf","size":182000,"extracted":true,"attachmentId":"a1"},"#
        + #"{"filename":"studio.heic","mimeType":"image/heic","size":4000000,"extracted":false,"reason":"too-large"},"#
        + #"{"filename":"plan.key","extracted":false,"reason":"reference-only","url":"https://files.example.com/plan.key"}]}"#

    private static let attachments = PortalFixture.Reply.json("""
    {"attachments":[{"id":"att-1","externalId":"a1","title":"budget.pdf","attachmentId":"a1","mimeType":"application/pdf",
      "sizeBytes":182000,"pages":4}]}
    """)

    /// Links from and to the document, so that its page shows how it connects.
    static let connected: DesktopGalleryLibrary.Answers = [
        "GET /documents/doc-7": document(content: budget),
        "GET /documents/doc-7/refs/outbound": .json("""
        {"items":[{"linkType":"reference","rawTarget":"doc-9","normalizedTarget":"doc-9","targetDocId":"doc-9",
                   "targetTitle":"Travel policy","targetSourceId":"notes:local"},
                  {"linkType":"url","rawTarget":"https://example.org/rates","normalizedTarget":"https://example.org/rates"}],
         "pageInfo":{"hasMore":false,"limit":25}}
        """),
        "GET /documents/doc-7/refs/inbound": .json("""
        {"items":[{"sourceDocId":"doc-4","sourceTitle":"Planning meeting notes","sourceSourceId":"notes:local","linkType":"reference"}],
         "pageInfo":{"hasMore":false,"limit":25}}
        """),
    ]

    func testOpening() async throws {
        try await Self.photograph("document-loading", ["GET /documents/doc-7": .held]) { page in
            try await page.shows(id: "chat-document-loading")
        }
        try await Self.photograph("document", Self.ordinary) { page in
            try await page.shows("reviews it on Friday")
            try await page.shows(id: "document-inspector")
        }
        try await Self.photograph("document-missing", ["GET /documents/doc-7": .status(404, #"{"error":"not_found"}"#)]) { page in
            try await page.shows(id: "document-retry")
        }
        try await Self.photograph("document-empty", ["GET /documents/doc-7": Self.document(content: "")]) { page in
            try await page.shows("This document has no text.")
        }
    }

    func testALongDocument() async throws {
        let sections = ["Travel", "Equipment", "Training", "Events", "Office"].map { subject in
            "## \(subject)\\n\\nThe planning group went through \(subject.lowercased()) line by line. The figure stays within what was agreed "
                + "in the spring, with a small reserve for the first quarter.\\n\\n- David Lin checks the offers\\n- Sarah Mendez keeps the list\\n\\n"
        }.joined()
        let parts = #","continuation":{"part":1,"parts":3,"documents":[{"id":"doc-7","part":1},{"id":"doc-71","part":2},{"id":"doc-72","part":3}]}"#
        try await Self.photograph("document-long", [
            "GET /documents/doc-7": Self.document(content: sections, extra: parts),
        ]) { page in
            try await page.shows(id: "document-next-part")
        }
    }

    func testRichDetails() async throws {
        var answers = Self.connected
        answers["GET /documents/doc-7"] = Self.document(
            content: Self.budget, metadata: #","relevanceScore":0.82,"tags":["Finance","Q4"]"#
        )
        answers["GET /documents/doc-7/people"] = .json("""
        {"people":[{"personId":"p1","canonicalName":"Maya Reeves","role":"from","isSelf":true,"aliases":[]},
                   {"personId":"p2","canonicalName":"David Lin","role":"to","isSelf":false,"aliases":[]},
                   {"personId":"p3","canonicalName":"Sarah Mendez","role":"cc","isSelf":false,"aliases":[]}]}
        """)
        answers["GET /documents/doc-7/dates"] = .json("""
        {"dates":[{"kind":"point","resolvedStart":"2026-12-04","text":"on Friday"},
                  {"kind":"range","resolvedStart":"2026-10","resolvedEnd":"2026-12","text":"Q4"}]}
        """)
        answers["GET /documents/doc-7/annotations"] = .json("""
        {"annotations":[{"id":"n1","claimType":"fact","claimText":"Maya Reeves owns the Q4 budget draft.","evidenceDocId":"doc-7",
          "evidenceQuote":"Maya Reeves owns the first draft","confidence":0.9,"createdAt":"2026-12-01T10:10:00Z",
          "claimBasis":"quoted","verificationState":"verified"}],"pageInfo":{"hasMore":false,"limit":25}}
        """)
        try await Self.photograph("document-details", answers) { page in
            try await page.shows("David Lin")
            try await page.shows("Maya Reeves owns the Q4 budget draft.")
            try await page.reveal(text: "Maya Reeves owns the Q4 budget draft.")
        }
    }

    func testAttachments() async throws {
        try await Self.photograph("document-attachments", [
            "GET /documents/doc-7": Self.document(content: Self.budget, metadata: Self.files),
            "GET /documents/doc-7/attachments": Self.attachments,
        ]) { page in
            try await page.shows("studio.heic")
            try await page.shows("budget.pdf")
        }
    }

    // MARK: Connections in time

    /// The documents connected to the budget review, from four sources over five days.
    static let trail: PortalFixture.Reply = {
        func event(_ id: String, _ title: String, _ source: String, _ type: String, _ at: String, kind: String = "document") -> String {
            #"{"eventId":"\#(id)","at":"\#(at)","kind":"\#(kind)","doc":{"documentId":"\#(id)","title":"\#(title)","#
                + #""sourceId":"\#(source)","documentType":"\#(type)"},"attachments":[],"people":[],"related":[]}"#
        }
        let events = [
            event("doc-4", "Planning meeting notes", "notes:local", "note", "2026-11-27T14:00:00Z"),
            event("doc-5", "Budget review with the planning group", "calendar:maya", "event", "2026-11-27T15:30:00Z"),
            event("doc-7", "Q4 budget review", "mail:maya", "email", "2026-11-30T09:15:00Z", kind: "seed"),
            event("doc-8", "budget-2027.xlsx", "files:projects", "file", "2026-11-30T16:40:00Z"),
            event("doc-9", "Travel policy", "notes:local", "note", "2026-12-02T11:30:00Z"),
        ]
        return .json(#"{"seeds":["doc-7"],"events":[\#(events.joined(separator: ","))],"truncated":false}"#)
    }()

    func testTheTimeline() async throws {
        var answers = Self.connected.merging(Library.colours) { $1 }
        answers["GET /documents/doc-7/trail"] = Self.trail
        try await Self.photograph("timeline", answers) { page in
            try await page.press(titled: "Timeline")
            try await page.shows("budget-2027.xlsx")
            try await page.reveal("document-timeline")
        }
        answers["GET /documents/doc-7/trail"] = .status(500, #"{"error":"unavailable"}"#)
        try await Self.photograph("timeline-failed", answers) { page in
            try await page.press(titled: "Timeline")
            try await page.shows("timeline could not be built")
            try await page.reveal("document-timeline-retry")
        }
    }

    // MARK: Conversations

    private static func plans(items: Bool) -> PortalFixture.Reply {
        let earlier = items ? #"""
        ,"itemNoun":"message","items":[
          {"id":"m1","start":0,"end":29,"textStart":0,"textEnd":29,"at":"2026-11-28T17:02:00Z","author":{"personId":"p2","name":"David Lin"}},
          {"id":"m2","start":30,"end":59,"textStart":30,"textEnd":59,"at":"2026-11-28T17:05:00Z","author":{"name":"Jamie Lopez"}},
          {"id":"m3","start":60,"end":85,"textStart":60,"textEnd":85,"at":"2026-11-28T17:09:00Z","flags":["fromSelf"]}]
        """# : ""
        return document(
            "doc-20", source: "messages:local", title: "Trail plans, last week",
            content: #"Shall we walk the coast path?\nI can bring the map and lunch\nPerfect, see you at nine."#,
            type: "conversation", extra: earlier
        )
    }

    private static let reply = document(
        "doc-7", source: "messages:local", title: "Trail plans", content: #"Yes\nThe weather looks good"#, type: "conversation", extra: #"""
        ,"itemNoun":"message","items":[
          {"id":"r1","start":0,"end":3,"textStart":0,"textEnd":3,"at":"2026-11-30T09:20:00Z","author":{"name":"Jamie Lopez"},
           "parent":{"id":"m2","documentId":"doc-20","title":"Trail plans, last week"}},
          {"id":"r2","start":4,"end":26,"textStart":4,"textEnd":26,"at":"2026-11-30T09:21:00Z","flags":["fromSelf"]}]
        """#
    )

    func testALinkedItem() async throws {
        for (name, there) in [("document-linked-item", true), ("document-reply-missing", false)] {
            try await Self.photograph(name, titled: "Trail plans", in: "messages:local", [
                "GET /documents/doc-7": Self.reply, "GET /documents/doc-20": Self.plans(items: there),
            ]) { page in
                try await page.press("document-item-other-reply")
                try await page.shows("Trail plans, last week")
                try await page.shows(there ? "bring the map" : "The original entry isn’t available here.")
            }
        }
    }

    // MARK: Deleting

    func testAPageMadeFromNotes() async throws {
        try await Self.photograph("document-notes", titled: "Notes from 30 November", [
            "GET /documents/doc-7": Self.document(
                source: desktopNotesSourceId, title: "Notes from 30 November",
                content: #"Ask Sarah Mendez about the marathon entry form.\n\nBook the studio for Friday morning."#, type: "note"
            ),
        ]) { page in
            try await page.shows("marathon entry form")
            try await page.shows(id: "document-more")
        }
    }

    func testDeleting() async throws {
        try await Self.photograph("document-delete", Self.ordinary) { page in
            try await page.choose("Delete…", from: "document-more")
            try await page.shows("Delete for Good")
        }
        var refused = Self.ordinary
        refused["DELETE /documents/doc-7"] = .status(500, #"{"error":"unavailable"}"#)
        try await Self.photograph("document-delete-failed", refused) { page in
            try await page.choose("Delete…", from: "document-more")
            try await page.press(titled: "Delete for Good")
            try await page.shows("could not be deleted")
        }
    }

    // MARK: Who can read it

    private static func access(_ levels: String) -> PortalFixture.Reply {
        .json("""
        {"documentId":"doc-7","title":"Q4 budget review","sourceId":"mail:maya","sourceName":"Mail",
         "accountLabel":"maya.reeves@example.com","sourceVersion":3,
         "notes":{"answer":"Answers follow your privacy policy before they are shared.","owner":"Only you can see this page."},
         "levels":[\(levels)]}
        """)
    }

    private static let levels = """
    {"id":"work","name":"Work assistants","agents":[{"id":"a1","name":"ChatGPT","kind":"connection","app":"ChatGPT"},
       {"id":"a2","name":"Claude","kind":"connection","app":"Claude"}],
     "answer":{"readable":true,"code":"allowed","text":"Mail is shared with this level."},
     "direct":{"readable":false,"code":"permission-not-granted","text":"This level can’t read original documents."}},
    {"id":"family","name":"Family","agents":[],
     "answer":{"readable":false,"code":"filtered","text":"This level leaves out documents labelled work."},
     "direct":{"readable":false,"code":"permission-not-granted","text":"This level can’t read original documents."}}
    """

    func testWhoCanReadIt() async throws {
        var answers = Self.ordinary
        answers["GET /admin/documents/doc-7/access"] = Self.access(Self.levels)
        answers["GET /admin/documents/doc-7/filter-details"] = .json("""
        {"documentId":"doc-7","sourceVersion":3,"fields":[
          {"field":"label","noun":{"one":"Label","many":"Labels"},"state":"present","stateText":"",
           "items":[{"id":"work","label":"Work","listed":true},{"id":"budget","label":"Budget","listed":true}]},
          {"field":"folder","noun":{"one":"Folder","many":"Folders"},"state":"present","stateText":"",
           "items":[{"id":"inbox","label":"Inbox","listed":true}]}]}
        """)
        try await Self.photograph("access", answers) { page in
            try await page.press("document-access")
            try await page.shows("Work assistants")
        }
        try await Self.photograph("access-details", answers) { page in
            try await page.press("document-access")
            try await page.press(titled: "Filter details")
            try await page.reveal(text: "Budget")
        }
        answers["GET /admin/documents/doc-7/access"] = Self.access("")
        try await Self.photograph("access-none", answers) { page in
            try await page.press("document-access")
            try await page.shows("There are no access levels")
        }
        answers["GET /admin/documents/doc-7/access"] = .status(403, #"{"error":"forbidden"}"#)
        try await Self.photograph("access-owner-only", answers) { page in
            try await page.press("document-access")
            try await page.shows("Only the library owner")
            try await page.shows("Go Back")
            try await page.hides("Try Again")
        }
    }
}
