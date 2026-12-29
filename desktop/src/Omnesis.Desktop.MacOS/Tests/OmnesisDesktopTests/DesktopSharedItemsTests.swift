// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Documents, links and quotations sent from a phone's share sheet, shown with their note.
@MainActor
final class DesktopSharedItemsTests: XCTestCase {
    private typealias Item = DesktopSharedReceipt.Item

    private func item(_ fields: String) throws -> Item {
        try JSONDecoder().decode(Item.self, from: Data("{\(fields)}".utf8))
    }

    private func note(_ text: String, surface: String = "ios-share", id: String = "n1") -> NoteEntry {
        let now = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-3600))
        return NoteEntry(id: id, day: String(now.prefix(10)), capturedAt: now, updatedAt: now, text: text, surface: surface, deviceId: nil)
    }

    func testEachItemSaysHowFarTheLibraryIs() throws {
        let cases: [(String, String?)] = [
            (#""kind":"file","name":"a.pdf","status":"pending""#, "Processing…"),
            (#""kind":"url","name":"a","status":"pending""#, "Fetching content…"),
            (#""kind":"file","name":"a.pdf","status":"ready""#, nil),
            (#""kind":"file","name":"a.pdf""#, nil),
            (#""kind":"file","name":"a.pdf","status":"no-text""#, "No text found"),
            (#""kind":"file","name":"a.pdf","status":"failed""#, "Couldn’t be processed"),
            (#""kind":"url","name":"a","status":"blocked""#, "Private or restricted link"),
            (#""kind":"url","name":"a","status":"ready","refreshState":"failed""#, "Refresh failed · Saved copy kept"),
            (#""kind":"url","name":"a","status":"ready","refreshState":"unchanged""#, "No changes"),
        ]
        for (fields, label) in cases {
            XCTAssertEqual(try item(fields).progress?.label, label, fields)
        }
    }

    func testALinkOpensOnlyInABrowserAndOffersWhatIsLeftToFetch() throws {
        let page = #""kind":"url","name":"a","url":"https://example.com/story""#
        XCTAssertEqual(try item(page + #","status":"ready","enrich":"off""#).fetchTitle, "Enrich Link")
        XCTAssertEqual(try item(page + #","status":"ready","enrich":"metadata""#).fetchTitle, "Fetch Full Content")
        XCTAssertEqual(try item(page + #","status":"ready","enrich":"full""#).fetchTitle, "Refresh Content")
        XCTAssertEqual(try item(page + #","status":"failed","enrich":"full""#).fetchTitle, "Try Again")
        XCTAssertNil(try item(page + #","status":"pending","enrich":"full""#).fetchTitle)
        XCTAssertNil(try item(page + #","status":"blocked","enrich":"full""#).fetchTitle)
        XCTAssertEqual(try item(page + #","status":"ready""#).detail, "example.com")
        for url in ["file:///private/a", "javascript:alert(1)", "https:", ""] {
            XCTAssertNil(try item(#""kind":"url","name":"a","status":"ready","url":"\#(url)""#).link, url)
        }
    }

    func testAPlaceholderIsNotShownAsWhatThePersonWrote() {
        XCTAssertNil(note("Shared item").annotation)
        XCTAssertNil(note("Shared 3 items", surface: "android-share").annotation)
        XCTAssertNil(note("").annotation)
        XCTAssertEqual(note("Shared items for the studio").annotation, "Shared items for the studio")
        XCTAssertEqual(note("Shared item", surface: "macos-app").annotation, "Shared item")
    }

    func testANoteShowsItsItemsWithTheirProgress() async throws {
        let receipt = #"""
        {"id":"n1","status":"pending","items":[
         {"kind":"file","name":"lease.pdf","title":"Studio Northstar lease","status":"ready","size":182000,"mimeType":"application/pdf","documentId":"doc-1"},
         {"kind":"url","name":"story","title":"How paper is made","url":"https://example.com/story","status":"pending","enrich":"full"},
         {"kind":"file","name":"scan.png","status":"no-text","size":90000,"mimeType":"image/png"}]}
        """#
        let library = try SourceRenderFixtures.library(routes: ["/notes/share/n1": receipt])
        // The page goes on asking while an item is pending, so its library stays open with it.
        addTeardownBlock { SourceRenderLibrary.unregister(library.api.connection.url.host ?? "") }
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = library.api
        let context = try XCTUnwrap(store.apiContext)
        context.notes.notes = [
            note("Keep this for the move."),
            note("Ask David Lin about the Q4 budget draft.", surface: "ios-app", id: "n2"),
        ]
        context.notes.loaded = true
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopSharedItems(noteID: "n1", context: context).padding() }.environment(store),
            name: "library-notes-shared-items", size: CGSize(width: 640, height: 280)
        ) { view in
            for words in ["Studio Northstar lease", "How paper is made", "Fetching content…", "scan.png", "No text found"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(words, in: view), words)
            }
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("notes-shared-0", in: view))
        }
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopNoteRow(note: context.notes.notes[0], context: context, canEdit: true, edit: {}, delete: {}) }
                .environment(store),
            name: "library-notes-shared-row", size: CGSize(width: 760, height: 320)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Keep this for the move.", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Studio Northstar lease", in: view))
        }
        store.api = nil
    }

    func testAnItemWhosePictureCannotBeReadIsStillShown() throws {
        let read = try item(#""kind":"file","name":"a.png","documentId":"harbour","preview":{"url":7}"#)
        XCTAssertNil(read.preview)
        XCTAssertEqual(read.documentId, "harbour")
    }

    func testASharedPictureShowsItsSmallCopyOnlyWithImageUnderstanding() async throws {
        let receipt = #"""
        {"status":"ready","items":[
         {"kind":"file","name":"IMG_2041.png","title":"Boats at anchor","status":"ready","size":90000,"mimeType":"image/png","documentId":"harbour",
          "preview":{"url":"/documents/harbour/preview","contentType":"image/png","width":480,"height":320,"capturedAt":"2026-11-20T10:00:00Z"}},
         {"kind":"file","name":"lease.pdf","title":"Studio Northstar lease","status":"ready","size":182000,"mimeType":"application/pdf","documentId":"lease"}]}
        """#
        let picture = DrawnPicture.harbour.png
        for understands in [true, false] {
            let fixture = try PortalFixture { request in
                switch request.url?.path {
                case "/notes/share/n1": .json(receipt)
                case "/documents/harbour/preview": .picture(picture)
                default: .status(404)
                }
            }
            let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
            store.api = fixture.api
            store.approvals.features.imageUnderstanding = understands
            let page = DesktopSharedItems(noteID: "n1", context: store.apiContext).padding()
            try await DrawnPage.draw(
                page, store, "library-notes-shared-picture" + (understands ? "" : "-off"), width: 640, height: 200
            ) { view in
                let asked = fixture.requests.contains { $0.url?.path == "/documents/harbour/preview" }
                return try DesktopAccessibilityDriver.contains("Boats at anchor", in: view) && asked == understands
            }
            store.api = nil
        }
    }

    func testItemsThatCannotBeReadCanBeAskedForAgain() async throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = library.api
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopSharedItems(noteID: "n1", context: store.apiContext).padding() }.environment(store),
            name: "library-notes-shared-unavailable", size: CGSize(width: 640, height: 160)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Shared items couldn’t be loaded", in: view))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("notes-shared-retry", in: view))
        }
        store.api = nil
    }
}
