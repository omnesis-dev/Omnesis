// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The document page: what it reads from the library, how it reads the document's metadata, and
/// what the inspector shows for a rich invented document, beside the text or under it.
@MainActor
final class DesktopDocumentPageTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private let documentJSON = """
    {"id":"doc-7","provider_id":"example","source_id":"mail-1","external_id":"msg-7","title":"Q4 budget review",
     "content":"The planning group agreed the Q4 budget. Maya Reeves owns the first draft.","content_hash":"h",
     "source_created_at":"2026-11-30T09:15:00Z","source_updated_at":"2026-12-01T10:00:00Z","ingested_at":"2026-12-01T10:05:00Z",
     "stream_id":"device-3","device_name":"Studio Mac",
     "metadata":{"sourceUrl":"https://mail.example.org/messages/msg-7","documentType":"email","relevanceScore":0.82,"tags":["Finance","Q4"],
       "people":[{"role":"from","name":"Maya Reeves","emails":["maya@example.com"]},
                 {"role":"to","name":"David Lin","emails":["david@example.org"],"phones":["+1 (555) 010-0142"]},
                 {"role":"to","emails":["team@example.com"]}],
       "extra":{"folder":"Inbox","labels":["work","budget"],"thread":{"messages":3},
         "attachments":[{"filename":"budget.pdf","mimeType":"application/pdf","size":182000,"extracted":true,"attachmentId":"a1"},
                        {"filename":"photo.heic","mimeType":"image/heic","size":4000000,"extracted":false,"reason":"too-large"},
                        {"filename":"plan.key","extracted":false,"reason":"reference-only","url":"https://files.example.com/plan.key"}]}}}
    """

    private func richContent() throws -> DesktopDocumentContent {
        let record = try decode(DesktopDocumentRecord.self, documentJSON)
        let people = try decode([PersonMention].self, """
        [{"personId":"p1","canonicalName":"Maya Reeves","role":"from","isSelf":false,"aliases":[]},
         {"personId":"p0","canonicalName":"Alex Example","role":"cc","isSelf":true,"aliases":[]},
         {"personId":"p2","canonicalName":"David Lin","role":"to","isSelf":false,"aliases":[]},
         {"personId":"p1","canonicalName":"Maya Reeves","role":"author","isSelf":false,"aliases":[]}]
        """)
        let attachment = DocumentAttachment(id: "att-1", externalId: "a1", title: "budget.pdf", attachmentId: "a1", mimeType: "application/pdf",
                                            sizeBytes: 182_000, pages: 4, truncated: nil, sourceUrl: nil, appUrl: nil)
        let outbound = try decode([OutboundRef].self, """
        [{"linkType":"reference","rawTarget":"doc-9","normalizedTarget":"doc-9","targetDocId":"doc-9","targetTitle":"Travel policy","targetSourceId":"notes-1"},
         {"linkType":"url","rawTarget":"https://example.org/rates","normalizedTarget":"https://example.org/rates"}]
        """)
        let inbound = try decode([InboundRef].self, """
        [{"sourceDocId":"doc-4","sourceTitle":"Planning meeting notes","sourceSourceId":"notes-1","linkType":"reference"}]
        """)
        let similar = try decode([NearDupEdge].self, """
        [{"otherDocId":"doc-8","otherTitle":"Q4 budget review (draft)","otherSourceId":"mail-1","otherDocType":"email","jaccard":0.91,
          "pairUniqueDf2":4,"pairUniqueDf5":9,"containmentMin":0.9,"gateFamily":"text"}]
        """)
        let dates = try decode([DesktopExtractedDate].self, """
        [{"kind":"point","resolvedStart":"2026-12-04","text":"by Friday"},
         {"kind":"range","resolvedStart":"2026-10","resolvedEnd":"2026-12","text":"this quarter"}]
        """)
        var content = DesktopDocumentContent(document: record.document, people: people, attachments: [attachment])
        content.deviceName = record.deviceName
        content.streamId = record.streamId
        content.outbound = outbound
        content.inbound = inbound
        content.inboundPage = PageInfo(hasMore: true, limit: 25, nextCursor: "c2")
        content.similar = similar
        content.dates = dates
        content.annotations = [Annotation(id: "n1", claimType: "fact", claimText: "Maya Reeves owns the Q4 budget draft.", evidenceDocId: "doc-7",
                                          evidenceQuote: "Maya Reeves owns the first draft.", confidence: 0.9, createdAt: "2026-12-01T10:10:00Z",
                                          claimBasis: "quoted", verificationState: "verified")]
        return content
    }

    // MARK: Decoding

    func testTheDocumentRecordKeepsTheComputerItWasCollectedOn() throws {
        let record = try decode(DesktopDocumentRecord.self, documentJSON)
        XCTAssertEqual(record.document.id, "doc-7")
        XCTAssertEqual(record.deviceName, "Studio Mac")
        XCTAssertEqual(record.streamId, "device-3")
        let bare = try decode(DesktopDocumentRecord.self, """
        {"id":"d","provider_id":"p","source_id":"s","external_id":"e","title":"T","content":"","content_hash":"h","metadata":"{}","source_created_at":"2026-01-01T00:00:00Z"}
        """)
        XCTAssertNil(bare.deviceName)
        XCTAssertNil(bare.streamId)
        let unpartitioned = documentJSON.replacingOccurrences(of: "device-3", with: "")
            .replacingOccurrences(of: "Studio Mac", with: " ")
        let empty = try decode(DesktopDocumentRecord.self, unpartitioned)
        XCTAssertNil(empty.deviceName)
        XCTAssertNil(empty.streamId)
    }

    func testDatesReadAtTheGranularityTheyWereWrittenIn() throws {
        struct Dates: Decodable { let dates: [DesktopExtractedDate] }
        let dates = try decode(Dates.self, """
        {"dates":[{"kind":"point","resolvedStart":"2026-08-04","resolvedEnd":null,"mod":null,"text":"Aug 4"},
                  {"kind":"range","resolvedStart":null,"resolvedEnd":"2026-08","mod":"before","text":"before August"},
                  {"kind":"range","resolvedStart":"2026","resolvedEnd":"2027","mod":null,"text":"2026 to 2027"}]}
        """).dates
        XCTAssertEqual(dates.count, 3)
        XCTAssertTrue(dates[0].resolvedLabel.contains("2026"))
        XCTAssertTrue(dates[0].resolvedLabel.contains("4"))
        XCTAssertTrue(dates[1].resolvedLabel.hasPrefix("before "))
        XCTAssertEqual(dates[2].resolvedLabel, "2026 – 2027")
        XCTAssertEqual(DesktopExtractedDate.format("not a date"), "not a date")
    }

    // MARK: Metadata

    func testFactsReadEveryMetadataFieldThePortalShows() throws {
        let facts = try DesktopDocumentFacts(decode(DesktopDocumentRecord.self, documentJSON).document)
        XCTAssertEqual(facts.documentType, "email")
        XCTAssertEqual(facts.relevance ?? 0, 0.82, accuracy: 0.0001)
        XCTAssertEqual(facts.tags, ["Finance", "Q4"])
        XCTAssertEqual(facts.listedPeople.map(\.role), ["from", "to"])
        XCTAssertEqual(facts.listedPeople[1].people.map(\.label),
                       ["David Lin <david@example.org> +1 (555) 010-0142", "<team@example.com>"])
        XCTAssertEqual(facts.extras.map(\.key), ["Folder", "Labels", "Thread › Messages"])
        XCTAssertEqual(facts.extras.map(\.value), ["Inbox", "work, budget", "3"])
        XCTAssertEqual(facts.attachmentInfos.map(\.filename), ["budget.pdf", "photo.heic", "plan.key"])
        XCTAssertEqual(facts.attachmentInfos.map { $0.status(hasDocument: false) }, ["Extracted", "Too large", "Link only"])
        XCTAssertEqual(facts.attachmentInfos[0].status(hasDocument: true), "Indexed")
    }

    func testAttachmentDetailsKeepTheParentWithIdentifiersAndFormatFileSize() throws {
        let json = documentJSON.replacingOccurrences(of: #""folder":"Inbox""#, with: """
        "mimeType":"text/plain","originalFilename":"example.txt","parentExternalId":"example-parent","sizeBytes":512
        """)
        let facts = try DesktopDocumentFacts(decode(DesktopDocumentRecord.self, json).document)
        XCTAssertEqual(facts.parentExternalID, "example-parent")
        XCTAssertEqual(facts.extras.map(\.key), ["Labels", "Media type", "Original filename", "Size", "Thread › Messages"])
        XCTAssertEqual(facts.extras.first { $0.key == "Size" }?.value, ByteCountFormatter.string(fromByteCount: 512, countStyle: .file))
    }

    func testAttachmentsMatchTheirDocumentsByIdThenByName() {
        let infos = [
            DesktopAttachmentInfo(filename: "budget.pdf", mimeType: nil, size: nil, extracted: true, reason: nil, attachmentId: "a1", url: nil),
            DesktopAttachmentInfo(filename: "notes.txt", mimeType: nil, size: nil, extracted: true, reason: nil, attachmentId: nil, url: nil),
            DesktopAttachmentInfo(filename: "plan.key", mimeType: nil, size: nil, extracted: false, reason: "too-large", attachmentId: nil, url: nil),
        ]
        let children = [
            DocumentAttachment(id: "c2", externalId: "x2", title: "notes.txt", attachmentId: "zz", mimeType: nil, sizeBytes: nil, pages: nil,
                               truncated: nil, sourceUrl: nil, appUrl: nil),
            DocumentAttachment(id: "c1", externalId: "x1", title: "renamed.pdf", attachmentId: "a1", mimeType: nil, sizeBytes: nil, pages: nil,
                               truncated: nil, sourceUrl: nil, appUrl: nil),
        ]
        let rows = DesktopDocumentFacts.attachmentRows(infos: infos, children: children)
        XCTAssertEqual(rows.map { $0.child?.id }, ["c1", "c2", nil])
        XCTAssertEqual(DesktopDocumentFacts.orderedAttachments(children, infos: infos).map(\.id), ["c1", "c2"])
    }

    func testEachPersonIsListedOnceWithEveryRoleStrongestFirst() throws {
        let people = try DesktopDocumentFacts.people(richContent().people)
        XCTAssertEqual(people.map(\.person.canonicalName), ["Maya Reeves", "Alex Example", "David Lin"])
        XCTAssertEqual(people[0].roles, ["author", "from"])
        XCTAssertEqual(DesktopDocumentPeopleList.roles(people[0]), "Author · Sender")
        XCTAssertEqual(DesktopPersonRole.groupLabel("to"), "Recipients")
        XCTAssertEqual(DesktopPersonRole.label("cc"), "Cc")
    }

    func testPagingOneListLeavesTheOthersAsTheyAre() throws {
        var content = try richContent()
        var next = content
        next.inbound = []
        next.inboundPage = nil
        next.similar = []
        content.adopt(.inbound, from: next)
        XCTAssertTrue(content.inbound.isEmpty)
        XCTAssertNil(content.inboundPage)
        XCTAssertEqual(content.similar.count, 1, "Only the paged list changes")
        XCTAssertEqual(content.linkedDocuments.map(\.targetDocId), ["doc-9"])
        XCTAssertEqual(content.externalLinks.map(\.rawTarget), ["https://example.org/rates"])
    }

    // MARK: Inspector

    func testTheInspectorShowsEverythingAboutARichDocument() async throws {
        let content = try richContent()
        XCTAssertEqual(content.document.sourceUrl, "https://mail.example.org/messages/msg-7",
                       "The rich fixture must carry the gateway's metadata sourceUrl contract")
        let view = DesktopDocumentView(selection: DesktopDocumentSelection(id: "doc-7", title: "Q4 budget review", originalURL: nil),
                                       preloaded: content)
        try await DesktopSnapshotRenderer.render(
            NavigationStack { view }.environment(DesktopStore.preview()), name: "document-inspector-rich", size: CGSize(width: 1180, height: 1600)
        ) { root in
            for identifier in ["document-inspector", "document-details", "document-people", "document-enriched", "document-connections",
                               "document-identifiers", "document-attachments", "document-person-p1", "document-listed-people",
                               "document-connection-doc-9", "document-connection-doc-4", "document-connection-doc-8",
                               "document-more-inbound", "chat-document-original"] {
                XCTAssertNotNil(try? DesktopAccessibilityDriver.element(identifier, in: root), "\(identifier) is shown")
            }
            for text in ["Studio Mac", "Finance", "Sender", "Recipient", "Maya Reeves owns the Q4 budget draft.", "Travel policy",
                         "Planning meeting notes", "91% similar", "Too large", "Link only", "Folder", "Inbox"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(text, in: root), "\(text) is shown")
            }
        }
    }

    func testTheInspectorSitsBesideTheTextWhenWideAndUnderItWhenNarrow() async throws {
        XCTAssertTrue(DesktopDocumentLayout.isWide(1100))
        XCTAssertFalse(DesktopDocumentLayout.isWide(720))
        for (width, wide) in [(CGFloat(1180), true), (CGFloat(720), false)] {
            let view = DesktopDocumentView(selection: DesktopDocumentSelection(id: "doc-7", title: "Q4 budget review", originalURL: nil),
                                           preloaded: try richContent())
            try await DesktopSnapshotRenderer.render(
                NavigationStack { view }.environment(DesktopStore.preview()),
                name: "document-layout-\(Int(width))", size: CGSize(width: width, height: 2400)
            ) { root in
                let body = try DesktopAccessibilityDriver.element("chat-document-content", in: root).accessibilityFrame()
                let inspector = try DesktopAccessibilityDriver.element("document-inspector", in: root).accessibilityFrame()
                XCTAssertFalse(body.intersects(inspector), "The inspector never covers the text")
                if wide {
                    XCTAssertGreaterThanOrEqual(inspector.minX, body.maxX - 1, "Wide: the inspector is a column after the text")
                } else {
                    XCTAssertTrue(inspector.minX < body.maxX && body.minX < inspector.maxX, "Narrow: the inspector is under the text")
                }
            }
        }
    }
}
