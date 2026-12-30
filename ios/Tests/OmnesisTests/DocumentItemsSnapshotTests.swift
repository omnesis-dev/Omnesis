// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import UIKit
import XCTest

/// Renders the document screen for documents that declare items.
extension PreviewSnapshotTests {
    private func itemsPage(_ document: DocumentDetail, highlight: String? = nil, readOnly: Bool = false) -> some View {
        NavigationStack {
            DocumentDetailView(
                previewDocument: document,
                readOnly: readOnly,
                highlightItemId: highlight,
                timeZone: PreviewMocks.itemsTimeZone
            )
        }
        .environment(AppStore.preview())
        .environment(\.timeZone, PreviewMocks.itemsTimeZone)
        .environment(\.locale, Locale(identifier: "en_US"))
    }

    func testDocumentItemsChatDay() throws {
        let layout = try XCTUnwrap(DocumentBodyLayout.make(
            content: PreviewMocks.itemsChatDay.content,
            items: PreviewMocks.itemsChatDay.items
        ))
        XCTAssertEqual(layout.blocks.count, 9)
        // The system line and the attachment keep their whole block; every other message has a byline.
        XCTAssertEqual(layout.blocks.filter { $0.whole != nil }.map(\.item.id), ["chat-1", "chat-7"])
        XCTAssertEqual(PreviewMocks.itemsChatDay.itemNoun, "message")
        snapshot(itemsPage(PreviewMocks.itemsChatDay), name: "31a-document-items-chat", size: CGSize(width: 393, height: 1000))
    }

    func testDocumentItemsVoiceNotes() throws {
        let items = try XCTUnwrap(PreviewMocks.itemsVoiceNotes.items)
        XCTAssertEqual(items.filter(\.isTranscribed).map(\.id), ["voice-2", "voice-3"])
        snapshot(itemsPage(PreviewMocks.itemsVoiceNotes), name: "31l-document-items-voice-notes", size: CGSize(width: 393, height: 700))
    }

    func testDocumentItemsOpenedAtAnItem() {
        snapshot(
            itemsPage(PreviewMocks.itemsChatDay, highlight: PreviewMocks.itemsChatFocusId),
            name: "31b-document-items-chat-highlight",
            size: CGSize(width: 393, height: 1000)
        )
    }

    func testDocumentItemsChatDayLargestText() {
        snapshot(
            itemsPage(PreviewMocks.itemsChatDay).environment(\.dynamicTypeSize, .accessibility3),
            name: "31c-document-items-chat-large-text",
            size: CGSize(width: 393, height: 2400)
        )
    }

    func testDocumentItemsChatDayReadOnly() {
        snapshot(
            itemsPage(PreviewMocks.itemsChatDay, readOnly: true),
            name: "31d-document-items-chat-read-only",
            size: CGSize(width: 393, height: 1000)
        )
    }

    func testDocumentItemsNotesDay() {
        snapshot(itemsPage(PreviewMocks.itemsNotesDay), name: "31e-document-items-notes")
    }

    func testDocumentItemsCallLog() {
        snapshot(itemsPage(PreviewMocks.itemsCallLog), name: "31f-document-items-calls")
    }

    func testDocumentItemsAgentConversation() {
        snapshot(itemsPage(PreviewMocks.itemsAgentConversation), name: "31g-document-items-agent")
    }

    func testDocumentItemsCrossDocumentReply() {
        snapshot(itemsPage(PreviewMocks.itemsCrossDocumentReply), name: "31h-document-items-cross-document")
    }

    func testDocumentItemsSplitDocument() {
        snapshot(itemsPage(PreviewMocks.itemsSplitDocument), name: "31i-document-items-split")
    }

    /// A declaration that does not fit the body leaves the body as it is
    /// drawn for a document without items.
    func testDocumentItemsInvalidRangesRenderTheBodyWhole() {
        XCTAssertNotNil(PreviewMocks.itemsInvalidRanges.items)
        XCTAssertNil(DocumentBodyLayout.make(
            content: PreviewMocks.itemsInvalidRanges.content,
            items: PreviewMocks.itemsInvalidRanges.items
        ))
        snapshot(itemsPage(PreviewMocks.itemsInvalidRanges), name: "31j-document-items-invalid-ranges")
    }

    /// The same screen for a document that declares no items.
    func testDocumentWithoutItemsRendersTheBodyWhole() {
        XCTAssertNil(PreviewMocks.documentDetail.items)
        snapshot(itemsPage(PreviewMocks.documentDetail), name: "31k-document-without-items")
    }
}
