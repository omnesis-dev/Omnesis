// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Renders every library page (Search, the reader, People, Tell Omnesis, Devices, Assistants and
/// Audit) populated and empty, in Light and Dark, with invented data only.
@MainActor
final class DesktopLibraryRenderTests: XCTestCase {
    private let size = CGSize(width: 1080, height: 740)
    /// Read when a test first asks for it: XCTest creates every test before running the first one, and a
    /// long run would reach these with their requests already expired.
    private lazy var now = Int64(Date().timeIntervalSince1970 * 1000)

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func render(_ view: some View, _ name: String, store: DesktopStore? = nil,
                        validate: ((NSView) throws -> Void)? = nil) async throws {
        try await DesktopSnapshotRenderer.render(
            NavigationStack { view }.environment(store ?? DesktopStore.preview()), name: name, size: size, validate: validate
        )
    }

    private func assertNoRawCopy(_ hosting: NSView) throws {
        for forbidden in ["gateway", "collector", "Check Again", "Refresh", "device id"] {
            XCTAssertFalse(try DesktopAccessibilityDriver.contains(forbidden, in: hosting), "\(forbidden) must not reach the page")
        }
    }

    // MARK: Search

    func testThumbnailDecodePreservesAspectAndRejectsBrokenImages() async throws {
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 160, pixelsHigh: 80,
                                                   bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                                   isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let result = await DesktopPreviewDecoder.decode(png, limit: 64)
        XCTAssertEqual(result?.width, 64)
        XCTAssertEqual(result?.height, 32)
        let broken = await DesktopPreviewDecoder.decode(Data(), limit: 64)
        XCTAssertNil(broken)
    }

    func testPreviewScopeAndRecapture() async throws {
        typealias Preview = DesktopPreview<Image, EmptyView>
        let path = "/documents/doc-1/preview"
        XCTAssertTrue(Preview.validPath(path))
        for unsafe in ["https://other.example.org" + path, "/documents/../preview", path + "?x", "/admin/devices"] {
            XCTAssertFalse(Preview.validPath(unsafe))
        }
        let fixture = try PortalFixture { _ in .json("image bytes") }
        defer { fixture.cleanup() }
        for capture in ["revision-one", "revision-one", "revision-two"] {
            let preview = DocumentPreview(url: path, contentType: "image/png", width: 96, height: 48, capturedAt: capture)
            _ = try await fixture.api.previews.imageData(for: preview)
        }
        XCTAssertEqual(fixture.requests.map { $0.url?.path }, [path, path])
        XCTAssertEqual(fixture.requests.first?.value(forHTTPHeaderField: "Authorization"), "Bearer invented-token")
    }

    func testSearchManySourcesUsesPicker() async throws {
        let store = DesktopStore.preview()
        store.sources = try (0 ..< 56).map { index in
            try decode(DesktopSource.self, """
            {"id":"source-\(index)","type":"collection-\(index)","accountId":"a","enabled":true,"deviceId":"d"}
            """)
        }
        let sources = store.sources.map { store.sourceIdentity(type: $0.type) }
        XCTAssertEqual(DesktopSearchSourcePicker.matches(sources, filter: " COLLECTION-55 ").map(\.type), ["collection-55"])
        XCTAssertEqual(DesktopSearchSourcePicker.matches(sources, filter: " "), sources)
        XCTAssertTrue(DesktopSearchSourcePicker.matches(sources, filter: "missing").isEmpty)
        try await render(DesktopSearchView(), "library-search-many-filters", store: store) { view in
            _ = try DesktopAccessibilityDriver.element("library-search-sources", in: view)
        }
    }

    func testSearchPopulated() async throws {
        let header = #"# Q4 budget review\n\n**Category:** Plan\n**Folder:** Drafts\n\n---\n\n"#
        let results = try decode([SearchResultItem].self, """
        [{"documentId":"doc-1","sourceId":"notes-1","documentType":"note","title":"Q4 budget review","sourceCreatedAt":"2026-11-30T09:15:00Z",
          "chunkText":"\(header)Maya Reeves shared the Q4 budget review with the planning group before Friday.","score":0.9},
         {"documentId":"doc-2","sourceId":"mail-1","documentType":"email","title":"Marathon entry form","sourceCreatedAt":"2026-10-02T18:40:00Z",
          "author":"jamie@example.com","chunkText":"Your entry for the Riverside half marathon budget is confirmed.","score":0.7}]
        """)
        let store = DesktopStore.preview()
        var gaps: [CGFloat] = []
        for name in ["library-search-results", "library-search-one-filter"] {
            let view = DesktopSearchView(initialQuery: "budget", initialCompletedQuery: "budget", initialResults: results)
            try await render(view, name, store: store) { hosting in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Q4 budget review", in: hosting))
                try self.assertNoRawCopy(hosting)
                let submit = try DesktopAccessibilityDriver.element("library-search-submit", in: hosting)
                let first = try DesktopAccessibilityDriver.element("search-document-doc-1", in: hosting)
                let spoken = try XCTUnwrap(first.accessibilityTextValue())
                XCTAssertTrue(spoken.hasPrefix("Maya Reeves shared the Q4 budget review"))
                XCTAssertFalse(spoken.contains("**"))
                gaps.append(submit.accessibilityFrame().minY - first.accessibilityFrame().maxY)
            }
            if store.sources.isEmpty {
                store.sources = try decode([DesktopSource].self, """
                [{"id":"notes-1","type":"notes","accountId":"a1","enabled":true,"deviceId":"d1"}]
                """)
            }
        }
        XCTAssertEqual(gaps.count, 4)
        for (plain, filtered) in zip(gaps.prefix(2), gaps.suffix(2)) {
            XCTAssertGreaterThan(filtered - plain, 0)
            XCTAssertLessThan(filtered - plain, 90, "A single row of filters should not reserve the full scrolling height.")
        }
    }

    func testSearchSnippetPreservesMatchesInTheHeaderAndLeavesOrdinaryTextAlone() {
        let header = "# Field notes\r\n\r\n**Section:** Garden\r\n**Folder:** Summer\r\n---\r\n"
        let chunk = header + "The   seeds\nare ready."
        XCTAssertEqual(DesktopHighlight.snippet(chunk, terms: []), "The seeds are ready.")
        XCTAssertEqual(DesktopHighlight.snippet(chunk, terms: ["garden", "seeds"]), "Section: Garden · The seeds are ready.")
        XCTAssertEqual(DesktopHighlight.snippet(chunk, terms: ["notes"]), "Field notes · The seeds are ready.")
        XCTAssertEqual(DesktopHighlight.snippet(header, terms: []), "Field notes · Section: Garden · Folder: Summer")
        let plain = "# Example\n**Important:** keep this\nordinary line\n---\nC#  and  #tags"
        XCTAssertEqual(DesktopHighlight.snippet(plain, terms: []), "# Example **Important:** keep this ordinary line --- C# and #tags")
        XCTAssertEqual(DesktopHighlight.snippet("  \n  ", terms: ["seeds"]), "")
    }

    func testSearchSnippetFindsTheLatePhraseAndHighlightsWithTheSameAccentRules() throws {
        let context = String(repeating: "🌱 Garden notes. ", count: 25)
        let terms = DesktopHighlight.terms(#""garden cafe" source:example"#)
        let snippet = DesktopHighlight.snippet(context + "Garden Café opens today. " + context, terms: terms)
        XCTAssertTrue(snippet.hasPrefix("…"))
        XCTAssertTrue(snippet.hasSuffix("…"))
        XCTAssertLessThanOrEqual(snippet.count, 242)
        XCTAssertTrue(snippet.prefix(80).contains("Garden Café opens today."))
        let highlighted = DesktopHighlight.attributed(snippet, terms: terms)
        let match = try XCTUnwrap(highlighted.range(of: "Café"))
        XCTAssertEqual(highlighted[match].inlinePresentationIntent, .stronglyEmphasized)
    }

    func testSearchNoResults() async throws {
        try await render(DesktopSearchView(initialQuery: "zebra", initialCompletedQuery: "zebra"), "library-search-none")
    }

    // MARK: Reader

    func testDocumentReader() async throws {
        let document = try decode(DocumentDetail.self, """
        {"id":"doc-1","provider_id":"example","source_id":"notes-1","external_id":"n1","title":"Q4 budget review",
         "content":"## Summary\\n\\nThe planning group agreed the Q4 budget. Maya Reeves owns the first draft and David Lin reviews it on Friday.\\n\\n- Travel stays flat\\n- Two new laptops","content_hash":"h","metadata":{},
         "source_created_at":"2026-11-30T09:15:00Z"}
        """)
        let people = try decode([PersonMention].self, """
        [{"personId":"p1","canonicalName":"Maya Reeves","role":"from","isSelf":false,"aliases":[]},
         {"personId":"p2","canonicalName":"David Lin","role":"to","isSelf":false,"aliases":[]}]
        """)
        let attachment = DocumentAttachment(id: "att-1", externalId: "a1", title: "budget.pdf", attachmentId: "a1", mimeType: "application/pdf",
                                            sizeBytes: 182_000, pages: 4, truncated: nil, sourceUrl: nil, appUrl: nil)
        let content = DesktopDocumentContent(document: document, people: people, attachments: [attachment])
        try await render(DesktopDocumentView(
            selection: DesktopDocumentSelection(id: "doc-1", title: "Q4 budget review", originalURL: nil),
            preloaded: content
        ), "library-reader") {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("budget.pdf", in: $0))
        }
    }

    // MARK: People

    func testPeoplePopulatedAndPerson() async throws {
        let people = try decode([PersonSummary].self, """
        [{"id":"p0","canonicalName":"Alex Example","source":"auto","isSelf":true,"aliasCount":3,"documentCount":812,"lastSeen":"2026-12-05T10:00:00Z"},
         {"id":"p1","canonicalName":"Maya Reeves","source":"auto","isSelf":false,"aliasCount":2,"documentCount":148,"lastSeen":"2026-12-04T10:00:00Z"},
         {"id":"p2","canonicalName":"David Lin","source":"auto","isSelf":false,"aliasCount":1,"documentCount":37,"lastSeen":"2026-11-20T10:00:00Z"},
         {"id":"p3","canonicalName":"Sarah Mendez","source":"auto","isSelf":false,"aliasCount":4,"documentCount":9}]
        """)
        let stats = try decode(PeopleStats.self, """
        {"totalPeople":4,"totalAliases":10,"totalLinks":20,"selfDetected":true,"pendingMergeCandidates":2,"mergeRules":0}
        """)
        try await render(DesktopPeopleView(model: DesktopPeopleModel(people: people, stats: stats, loaded: true)), "library-people")
        try await render(DesktopPeopleView(model: DesktopPeopleModel(loaded: true)), "library-people-empty")
        let aliases = try decode([PersonAlias].self, """
        [{"id":"a1","aliasType":"email","alias":"maya@example.com","sourceId":"mail-1"},
         {"id":"a2","aliasType":"phone","alias":"+1 (555) 010-0142","sourceId":"messages-1"}]
        """)
        let person = PersonDetail(id: "p1", canonicalName: "Maya Reeves", source: "auto", isSelf: false, firstSeen: "2024-02-01T09:00:00Z",
                                  lastSeen: "2026-12-04T10:00:00Z", aliases: aliases, aliasesOwn: nil, inboundCount: 90, outboundCount: 58,
                                  interactionScore: nil, interactionScoreRecent: nil, inboundScoreRecent: nil, outboundScoreRecent: nil)
        let documents = [
            DesktopPersonDocument(id: "doc-1", title: "Q4 budget review", sourceId: "notes-1", roles: ["from"]),
            DesktopPersonDocument(id: "doc-3", title: "Studio Northstar invoice", sourceId: "mail-1", roles: ["to"]),
        ]
        try await render(DesktopPersonView(selection: DesktopPersonSelection(id: "p1", name: "Maya Reeves"),
                                           model: DesktopPersonModel(person: person, documents: documents)), "library-person")
    }

    func testTheOwnersPageSaysYouAndListsEveryIdentityAndSource() async throws {
        let aliases = try decode([PersonAlias].self, """
        [{"id":"a1","aliasType":"phone","alias":"+1 (555) 010-0177","sourceId":"messages-1"},
         {"id":"a2","aliasType":"email","alias":"alex@example.com","sourceId":"messages-1"},
         {"id":"a3","aliasType":"email","alias":"alex@example.org","sourceId":"mail-1"},
         {"id":"a4","aliasType":"name","alias":"Alex Example","sourceId":null},
         {"id":"a5","aliasType":"lid","alias":"4471000000000","sourceId":"messages-1"}]
        """)
        let person = PersonDetail(id: "p0", canonicalName: "Alex Example", source: "auto", isSelf: true, firstSeen: "2024-02-01T09:00:00Z",
                                  lastSeen: "2026-12-04T10:00:00Z", aliases: aliases, aliasesOwn: nil, inboundCount: 0, outboundCount: 0,
                                  interactionScore: nil, interactionScoreRecent: nil, inboundScoreRecent: nil, outboundScoreRecent: nil)
        // The calendar names the owner only through its documents: an alias keeps the source it was first seen in.
        let documents = [DesktopPersonDocument(id: "doc-9", title: "Q4 budget review", sourceId: "calendar-1", roles: ["attendee"])]
        let identities = DesktopPersonIdentities(person: person, documents: documents) {
            DesktopSourceIdentity(type: $0, name: $0, art: DesktopIdentityArt(symbol: "tray"))
        }
        XCTAssertEqual(identities.kinds.map(\.title), ["Email addresses", "Phone numbers", "Names", "Other identifiers"])
        XCTAssertEqual(identities.kinds.first?.values, ["alex@example.com", "alex@example.org"])
        XCTAssertEqual(identities.sources.map(\.type), ["messages-1", "mail-1", "calendar-1"])

        try await render(DesktopPersonView(selection: DesktopPersonSelection(id: "p0", name: "Alex Example"),
                                           model: DesktopPersonModel(person: person, documents: documents)), "library-person-self") {
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("person-you", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Aliases", in: $0))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("How they appear", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("alex@example.org", in: $0))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("person-seen-in", in: $0))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("person-change-owner", in: $0), "The owner can change who they are")
        }
    }

    // MARK: Who you are

    private func ownerDefaults() throws -> UserDefaults {
        try XCTUnwrap(UserDefaults(suiteName: "omnesis-owner-\(UUID().uuidString)"))
    }

    private func peopleWithoutOwner() throws -> DesktopPeopleModel {
        let people = try decode([PersonSummary].self, """
        [{"id":"p1","canonicalName":"Maya Reeves","source":"auto","isSelf":false,"aliasCount":2,"documentCount":148,"lastSeen":"2026-12-04T10:00:00Z"},
         {"id":"p2","canonicalName":"David Lin","source":"auto","isSelf":false,"aliasCount":1,"documentCount":37,"lastSeen":"2026-11-20T10:00:00Z"},
         {"id":"p3","canonicalName":"Sarah Mendez","source":"auto","isSelf":false,"aliasCount":4,"documentCount":9}]
        """)
        let stats = try decode(PeopleStats.self, """
        {"totalPeople":3,"totalAliases":7,"totalLinks":12,"selfDetected":false,"pendingMergeCandidates":0,"mergeRules":0}
        """)
        return DesktopPeopleModel(people: people, stats: stats, loaded: true)
    }

    func testPeopleAsksWhoTheOwnerIsWithTheSuggestedAddress() async throws {
        let owner = try DesktopOwnerQuestion(state: .asking(candidate: "maya@example.com"), defaults: ownerDefaults())
        try await render(DesktopPeopleView(model: peopleWithoutOwner(), owner: owner), "library-owner-question") {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Is maya@example.com you?", in: $0))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("owner-question-yes", in: $0))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("owner-question-choose", in: $0), "A wrong suggestion is never a dead end")
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("owner-question-later", in: $0))
            try self.assertNoRawCopy($0)
        }
    }

    func testPeopleAsksWhoTheOwnerIsWhenNoAddressCanBeSuggested() async throws {
        let owner = try DesktopOwnerQuestion(state: .asking(candidate: nil), defaults: ownerDefaults())
        try await render(DesktopPeopleView(model: peopleWithoutOwner(), owner: owner), "library-owner-question-choose") {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Who are you in your library?", in: $0))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("owner-question-choose", in: $0))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("owner-question-yes", in: $0))
        }
    }

    func testAnOwnerWhoAnsweredSeesTheirPageReadsYou() async throws {
        let owner = try DesktopOwnerQuestion(state: .saved(personId: "p1", name: "Maya Reeves"), defaults: ownerDefaults())
        try await render(DesktopPeopleView(model: peopleWithoutOwner(), owner: owner), "library-owner-saved") {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Saved: you are Maya Reeves", in: $0))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("owner-question-open", in: $0))
        }
    }

    func testChoosingWhoTheOwnerIsOffersPeopleAndAnAddress() async throws {
        let owner = try DesktopOwnerQuestion(state: .asking(candidate: "maya@example.com"), defaults: ownerDefaults())
        try await render(DesktopOwnerChooserView(question: owner, people: peopleWithoutOwner()) { _, _ in }, "library-owner-chooser") {
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("owner-typed", in: $0))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("person-p2", in: $0))
            try self.assertNoRawCopy($0)
        }
    }

    func testSetupAsksWhoTheOwnerIs() async throws {
        let owner = try DesktopOwnerQuestion(state: .asking(candidate: "maya@example.com"), defaults: ownerDefaults())
        try await render(DesktopSetupChecklist(loadStatus: false, owner: owner), "setup-owner-question") {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Is maya@example.com you?", in: $0))
        }
    }

    func testPuttingOffTheSuggestionKeepsAWayToAnswer() throws {
        let defaults = try ownerDefaults()
        let owner = DesktopOwnerQuestion(state: .asking(candidate: "maya@example.com"), defaults: defaults)
        XCTAssertTrue(owner.showsCard)
        owner.deferSuggestion()
        XCTAssertFalse(owner.showsCard)
        XCTAssertTrue(owner.needsOwner, "People still offers Who Are You?")
        XCTAssertFalse(DesktopOwnerQuestion(state: .asking(candidate: "maya@example.com"), defaults: defaults).showsCard)
        XCTAssertTrue(DesktopOwnerQuestion(state: .asking(candidate: "jamie@example.com"), defaults: defaults).showsCard,
                      "A different suggestion is asked again")
        XCTAssertFalse(DesktopOwnerQuestion(state: .answered, defaults: defaults).needsOwner)
    }

    func testWhatTheOwnerTypesIsReadAsAnAddressOrANumber() {
        XCTAssertEqual(DesktopOwnerQuestion.Choice.typed(" maya@example.com "), .email("maya@example.com"))
        XCTAssertEqual(DesktopOwnerQuestion.Choice.typed("+1 555 010 0100"), .phone("+1 555 010 0100"))
        for invalid in ["name@", "@example.org", "a@@example.org", "name@example", "a b@example.org", "Room 42", "1"] {
            XCTAssertNil(DesktopOwnerQuestion.Choice.typed(invalid))
        }
        XCTAssertNil(DesktopOwnerQuestion.Choice.typed("Maya"))
        XCTAssertNil(DesktopOwnerQuestion.Choice.typed("  "))
    }

    // MARK: Tell Omnesis

    func testNotesPopulatedAndEmpty() async throws {
        let iso = ISO8601DateFormatter()
        let today = iso.string(from: Date().addingTimeInterval(-3600))
        let day = String(today.prefix(10))
        let receipt = try decode(NoteAgentResult.self, """
        {"state":"done","receipt":{"text":"Added the marathon on 12 April to your calendar notes.","changes":[]}}
        """)
        let notes = [
            NoteEntry(id: "n1", day: day, capturedAt: today, updatedAt: today, text: "Marathon entry confirmed for 12 April.",
                      surface: "macos-app", deviceId: nil, agent: receipt),
            NoteEntry(id: "n2", day: day, capturedAt: today, updatedAt: today, text: "Ask David Lin about the Q4 budget draft.",
                      surface: "ios-app", deviceId: nil),
        ]
        try await render(DesktopNotesView(model: DesktopNotesModel(notes: notes, loaded: true)), "library-notes")
        try await render(DesktopNotesView(model: DesktopNotesModel(loaded: true)), "library-notes-empty")
        let unavailable = DesktopNotesModel(loaded: true)
        unavailable.failure = "Your notes could not be loaded."
        unavailable.draft = "Unfinished draft"
        try await render(DesktopNotesView(model: unavailable), "library-notes-retry") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Try Again", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your notes could not be loaded.", in: view))
        }
        let history = DesktopNotesModel(notes: notes, loaded: true, nextCursor: "earlier")
        history.draft = "Check the garden gate tomorrow."
        history.saveFailure = "Your library can’t be reached right now."
        try await render(DesktopNotesView(model: history), "library-notes-history-retry") { view in
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("notes-load-more", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Try Again", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Show older notes", in: view))
        }
    }

    // MARK: Devices

    func testDeviceChooserSizesAllFiveCardsEquallyBesideTheSidebar() async throws {
        // The sidebar consumes about 216 points of the window before the page margins.
        for (width, columns) in [(1000, 5), (864, 3), (644, 3), (420, 2)] {
            try await DesktopSnapshotRenderer.render(
                NavigationStack { DesktopAddDeviceView() }.environment(DesktopStore.preview()),
                name: "library-device-options-\(width)",
                size: CGSize(width: CGFloat(width), height: 900)
            ) { view in
                let tiles = try DesktopAddDeviceView.offered.map { kind in
                    try DesktopAccessibilityDriver.element("connect-device-\(kind.rawValue)", in: view).accessibilityFrame()
                }
                let first = try XCTUnwrap(tiles.first)
                XCTAssertGreaterThan(first.height, 0)
                for (index, tile) in tiles.enumerated() {
                    XCTAssertEqual(tile.height, first.height, accuracy: 1)
                    XCTAssertEqual(tile.width, first.width, accuracy: 1)
                    XCTAssertEqual(tile.minX, tiles[index % columns].minX, accuracy: 1)
                    XCTAssertEqual(tile.minY, tiles[index / columns * columns].minY, accuracy: 1)
                    if index % columns > 0 { XCTAssertGreaterThan(tile.minX, tiles[index - 1].maxX) }
                    if index >= columns { XCTAssertFalse(tile.intersects(tiles[index - columns])) }
                }
            }
        }
    }

    func testDeviceRenameMatchesGatewayLimits() {
        let full = String(repeating: "🌱", count: 32)
        XCTAssertEqual(DesktopDeviceRow.renameValue("  " + full + "  "), full)
        XCTAssertNil(DesktopDeviceRow.renameValue(full + "x"))
        XCTAssertNil(DesktopDeviceRow.renameValue("   "))
        XCTAssertNil(DesktopDeviceRow.renameValue("Desk\u{7}top"))
        XCTAssertEqual(DesktopDeviceRow.renameValue("Lab 👩‍💻"), "Lab 👩‍💻")
    }

    func testDocumentRelationshipLabels() {
        XCTAssertNil(DesktopDocumentConnections.relationship("references"))
        XCTAssertEqual(DesktopDocumentConnections.relationship("part-of-thread"), "Part of thread")
        XCTAssertEqual(DesktopDocumentConnections.relationship("related_item"), "Related item")
    }

    func testDevicesPopulatedAndAddDevice() async throws {
        let devices = try decode([DesktopDeviceRow].self, """
        [{"id":"d1","name":"Maya’s iPhone","kind":"ios","online":true,"pairedAt":1700000000000,"lastSeenAt":\(now)},
         {"id":"d2","name":"Studio laptop","kind":"collector","online":false,"needsPairing":true,"revokedAt":1},
         {"id":"d3","name":"Chrome extension","kind":"browser","online":false,"lastSeenAt":\(now - 86_400_000 * 3)},
         {"id":"d4","name":"Old tablet","kind":"android","revokedAt":1}]
        """)
        try await render(DesktopDevicesView(model: DesktopDevicesModel(devices: devices, loaded: true)), "library-devices") {
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("d2", in: $0), "Device ids never reach the page")
            try self.assertNoRawCopy($0)
        }
        try await render(DesktopAddDeviceView(), "library-add-device") { view in
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Other connections", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Connect an assistant", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("connect-device-cli", in: view))
            for kind in DesktopAddDeviceView.offered {
                XCTAssertNoThrow(try DesktopAccessibilityDriver.element("connect-device-\(kind.rawValue)", in: view))
            }
        }
        try await render(DesktopCodePairingView(kind: .collector), "library-pair-computer") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Sign in to Omnesis", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("same Omnesis account", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Get Omnesis", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("pairing-without-app", in: view))
            try self.assertNoRawCopy(view)
        }
        let computer = try XCTUnwrap(devices.first { $0.kind == "collector" })
        try await render(DesktopCodePairingView(kind: .collector, repairing: computer, pairing: DesktopCodePairing(code: PendingPairing(
            pairingCode: "K7Q-42M", expiresAt: now + 540_000
        ))), "library-reconnect-computer") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Sign In Again", in: view))
            XCTAssertNotNil(try DesktopAccessibilityDriver.element("pairing-code", in: view))
        }
    }

    func testDevicesListThisMacOnceAndNeverTheAppOrFirstStartCredentials() throws {
        let devices = try decode([DesktopDeviceRow].self, """
        [{"id":"mac","name":"Maya’s MacBook Air","kind":"collector","online":true},
         {"id":"app","name":"Omnesis on Maya’s MacBook Air","kind":"cli","online":false},
         {"id":"boot","name":"bootstrap","kind":"cli","online":false},
         {"id":"term","name":"Studio terminal","kind":"cli","online":false},
         {"id":"phone","name":"Maya’s iPhone","kind":"ios","online":true}]
        """)
        let model = DesktopDevicesModel(devices: devices, loaded: true)
        XCTAssertEqual(Set(model.people(appDeviceId: "app", thisMac: "mac").map(\.id)), ["mac", "term", "phone"])
        XCTAssertEqual(Set(model.people(appDeviceId: "app", thisMac: nil).map(\.id)), ["mac", "term", "phone"])
        // On a library-only Mac, the current device is the app itself.
        XCTAssertTrue(model.people(appDeviceId: "app", thisMac: "app").contains { $0.id == "app" })
    }

    // MARK: Assistants

    func testTheAssistantListAndSetupMatchThePortal() throws {
        XCTAssertEqual(DesktopAssistantKind.allCases.map(\.title), [
            "Claude Code", "Codex", "ChatGPT", "Claude apps", "Grok bot", "Muse", "Antigravity", "OpenClaw", "Hermes", "Another assistant",
        ])
        XCTAssertEqual(DesktopAssistantKind.allCases.filter(\.isChatApp), [.chatgpt, .claude, .grok, .muse])
        XCTAssertEqual(DesktopAssistantKind.codex.mark, .provider("openai"))
        XCTAssertEqual(DesktopAssistantKind.grok.mark, .provider("xai"))
        XCTAssertEqual(DesktopAssistantKind.muse.mark, .provider("meta"))
        XCTAssertEqual(DesktopAssistantKind.hermes.mark, .bundled("hermes.png"))
        XCTAssertEqual(DesktopAssistantKind.reported("Claude Code"), .claudeCode)
        XCTAssertEqual(DesktopAssistantKind.reported("claude-ai"), .claude)
        XCTAssertEqual(DesktopAssistantKind.reported("openai-mcp"), .chatgpt)
        XCTAssertEqual(DesktopAssistantKind.reported("Hermes Agent"), .hermes)
        XCTAssertNil(DesktopAssistantKind.reported("Maya's research helper"))
        // A name the owner gave a connection never picks a mark; only what the assistant reported does.
        XCTAssertNil(DesktopAssistantBrand.kind(for: PrivacyExternalAgent(displayName: "Claude notes", integrationSlug: nil, source: .principal)))
        XCTAssertEqual(DesktopAssistantBrand.kind(for: PrivacyExternalAgent(displayName: "Claude notes", integrationSlug: "chatgpt", source: .principal)), .chatgpt)

        let mcp = try XCTUnwrap(URL(string: "https://g-example.relay.example.com/mcp"))
        let gateway = try XCTUnwrap(URL(string: "https://g-example.relay.example.com"))
        XCTAssertEqual(DesktopAssistantKind.codex.commands(mcp: mcp, gateway: gateway, code: nil).first?.value,
                       "codex mcp add omnesis --url \(mcp.absoluteString) --oauth-resource \(mcp.absoluteString)")
        XCTAssertEqual(DesktopAssistantKind.antigravity.commands(mcp: mcp, gateway: gateway, code: nil).map(\.value),
                       ["agy mcp add omnesis \(mcp.absoluteString)"])
        XCTAssertEqual(DesktopAssistantKind.openclaw.commands(mcp: mcp, gateway: gateway, code: "ABCD-1234").map(\.value), [
            "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --openclaw --gateway-url \(gateway.absoluteString) --code ABCD-1234",
            "omnesis connect openclaw --gateway-url \(gateway.absoluteString) --code ABCD-1234",
        ])
        XCTAssertTrue(DesktopAssistantKind.hermes.commands(mcp: mcp, gateway: nil, code: "ABCD-1234").isEmpty)
        XCTAssertEqual(DesktopAssistantKind.muse.commands(mcp: mcp, gateway: gateway, code: nil).first?.kind, .message)
        XCTAssertTrue(DesktopAssistantKind.chatgpt.commands(mcp: mcp, gateway: gateway, code: nil).isEmpty)
        XCTAssertEqual(DesktopAssistantKind.shellQuote("it's"), #"'it'\''s'"#)
    }

    func testAuditMenuBoundsLogosWithoutChangingTheSharedImage() throws {
        let shape = #"<svg xmlns="http://www.w3.org/2000/svg" width="96" height="48"><rect width="96" height="48"/></svg>"#
        let uri = "data:image/svg+xml;base64," + Data(shape.utf8).base64EncodedString()
        let original = try XCTUnwrap(DesktopIdentityImageCache.image(for: uri))
        let size = original.size
        let menu = try XCTUnwrap(auditMenuImage(DesktopIdentityArt(image: uri, template: true)))
        XCTAssertEqual(menu.size, NSSize(width: 16, height: 8))
        XCTAssertTrue(menu.isTemplate)
        XCTAssertEqual(original.size, size)
        XCTAssertFalse(menu === original)
        XCTAssertEqual(DesktopAssistantKind.reported("Claude Code 12")?.mark, .provider("anthropic"))
        XCTAssertEqual(DesktopAssistantKind.reported("Muse 15")?.mark, .provider("meta"))
        XCTAssertNil(DesktopAssistantKind.reported("Muse studio"))
    }

    func testAssistantMarksAndAPluginAgentsSteps() async throws {
        let marks = DesktopAssistantMarks.shared
        let shape = ##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="#D97757"/></svg>"##
        marks.store(.bundled("claude.svg"), data: Data(shape.utf8))
        marks.store(.provider("openai"), data: Data(shape.replacingOccurrences(of: "#D97757", with: "currentColor").utf8))
        XCTAssertTrue(marks.art(.provider("openai")).template, "Provider logos are drawn in the page's ink")
        XCTAssertFalse(marks.art(.bundled("claude.svg")).template, "Bundled marks keep their colours")
        XCTAssertNotNil(DesktopAssistantBrand.art(for: "Claude").image)
        XCTAssertNil(DesktopAssistantBrand.art(for: "Maya's research helper").image)

        func watchArt(_ client: String?) -> DesktopIdentityArt {
            let agent = PrivacyExternalAgent(displayName: "Example", integrationSlug: nil, source: .principal, clientName: client)
            let event = WatchAgentActivity(
                id: "activity", at: 1, connection: WatchActivityConnection(externalAgent: agent),
                detail: .call(method: "example", outcome: "ok", subject: nil, webhookHost: nil)
            )
            return DesktopAuditEntryRow.art(for: .activity(event))
        }
        XCTAssertEqual(watchArt("ChatGPT 2"), marks.art(.provider("openai")))
        XCTAssertEqual(watchArt(nil).symbol, "bell")

        let mcp = try XCTUnwrap(URL(string: "https://g-example.relay.example.com/mcp"))
        let gateway = try XCTUnwrap(URL(string: "https://g-example.relay.example.com"))
        try await render(ScrollView {
            DesktopAssistantSteps(
                steps: ["On the computer that runs OpenClaw, run one of these commands."],
                address: mcp,
                commands: DesktopAssistantKind.openclaw.commands(mcp: mcp, gateway: gateway, code: "ABCD-1234"),
                codeEnds: Date(timeIntervalSince1970: 1_800_000_000)
            ).padding(24)
        }, "library-assistant-openclaw-steps") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("assistant-copy-install", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("assistant-copy-connect", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Copy Address", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Keep this page open: the code works until", in: view))
        }
    }

    func testAssistantsPopulatedAndEmpty() async throws {
        let overview = try decode(AccessOverview.self, """
        {"principals":[
          {"id":"pr1","name":"ChatGPT","kind":"interactive","revokedAt":null,"grants":[{"id":"g1","name":"ChatGPT","revision":1,"rules":[],
            "credentials":[{"id":"c1","label":"ChatGPT","status":"active","revokedAt":null,"lastUsedAt":\(now - 7_200_000),"clientName":"ChatGPT"}],
            "expiresAt":null,"revokedAt":null,"levelId":"l1"}]},
          {"id":"pr2","name":"Claude on the studio Mac","kind":"interactive","revokedAt":null,"grants":[{"id":"g2","name":"Claude","revision":1,"rules":[],
            "credentials":[{"id":"c2","label":"Claude","status":"pending","revokedAt":null,"clientName":"Claude"}],
            "expiresAt":null,"revokedAt":null,"levelId":"l1"}]}],
         "sources":[],"policyFamilies":[],"levels":[{"id":"l1","name":"Reviewed answers","revision":1,"rules":[],"connectionCount":2,"createdAt":1,"updatedAt":1}]}
        """)
        let connections = DesktopConnections()
        connections.overview = overview
        let store = DesktopStore.preview()
        let agent = PrivacyExternalAgent(displayName: "ChatGPT", integrationSlug: "chatgpt", source: .principal)
        store.approvals.apply(answers: [PrivacyApprovalSummary(
            id: "ap1", taskId: "t1", workflowId: "w1", conversationId: "c1", workflowName: "Answer", externalAgent: agent,
            status: .pending, createdAt: now - 120_000, expiresAt: now + 3_000_000, resolvedAt: nil
        )], connections: [AccessPendingRequest(id: "r1", clientName: "Claude", createdAt: now - 60000, expiresAt: now + 540_000)])
        try await render(DesktopAssistantsView(context: nil, connections: connections), "library-assistants", store: store) {
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("assistant-connect", in: $0))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("assistant-policies", in: $0))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Developer tools and other assistants", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Waiting for you", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Access levels", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Reviewed answers", in: $0))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Your assistants", in: $0))
            try self.assertNoRawCopy($0)
        }
        let empty = DesktopConnections()
        empty.overview = try decode(AccessOverview.self, #"{"principals":[],"sources":[],"policyFamilies":[]}"#)
        try await render(DesktopAssistantsView(context: nil, connections: empty), "library-assistants-empty") { view in
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("assistant-connect", in: view))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("assistant-policies", in: view))
        }
        try await render(DesktopAssistantPicker(context: nil), "library-assistant-picker", store: store) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Developer tools and other assistants", in: view))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("connect-assistant-chatgpt", in: view))
            XCTAssertNoThrow(try DesktopAccessibilityDriver.element("connect-assistant-claudeCode", in: view))
        }
        let detail = PrivacyApprovalDetail(
            id: "ap1", taskId: "t1", workflowId: "w1", conversationId: "c1", workflowName: "Answer", externalAgent: agent, status: .pending,
            createdAt: now - 120_000, expiresAt: now + 3_000_000, resolvedAt: nil, workflowPurpose: "Answer",
            question: "When is my next dentist appointment?",
            candidateAnswer: "Your next appointment is on **14 January at 9:30**. [Directions](https://maps.example.com/riverside).",
            candidateCitations: [
                AnswerCitation(documentId: "d1", sourceType: "calendar", title: "Dentist appointment", timestamp: "2026-12-01T10:00:00Z",
                               sourceUrl: "https://calendar.example.com/event/d1"),
                AnswerCitation(documentId: "d2", sourceType: "mail"),
            ],
            review: PrivacyReviewRecord(recipeVersion: "1", provider: nil, model: nil, confidence: nil, policyRevision: "1", findings: [],
                                        rationale: "Mentions a health appointment.")
        )
        try await render(DesktopHeldAnswerView(approval: store.approvals.answers[0], model: DesktopHeldAnswerModel(detail: detail)),
                         "library-held-answer", store: store) { view in
            for shown in ["https://maps.example.com/riverside", "Sources it would receive", "Dentist appointment",
                          "https://calendar.example.com/event/d1", "Untitled"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(shown, in: view), shown)
            }
        }
        try await render(DesktopPrivacyPoliciesView(model: DesktopPrivacyPoliciesModel(loaded: true)), "library-policies-empty")
    }

    // MARK: Audit

    func testAuditPopulatedAndEmpty() async throws {
        let agent = PrivacyExternalAgent(displayName: "ChatGPT", integrationSlug: "chatgpt", source: .principal)
        func exchange(_ id: String, _ question: String, _ outcome: PrivacyExchangeOutcome, answer: String?, reductions: [String] = [],
                      ago: Int64) -> PrivacyExchangePresentation {
            PrivacyExchangePresentation(
                taskId: id, conversationId: "c", workflowId: "w", externalAgent: agent, workflow: PrivacyExchangeWorkflow(name: "Answer", purpose: "Answer"),
                question: question, status: .released, outcome: outcome, createdAt: now - ago, resolvedAt: nil, sharedAt: answer == nil ? nil : now - ago,
                sharedAnswer: answer, pendingCandidate: nil, reductions: reductions, approval: nil, userDecision: nil, review: nil
            )
        }
        let exchanges = [
            exchange("e1", "What did Maya say about the Q4 budget?", .shared, answer: "Maya Reeves said travel stays flat.", ago: 600_000),
            exchange("e2", "What is my home address?", .notShared, answer: nil, ago: 3_600_000),
            exchange("e3", "Summarise my week", .sharedWithReductions, answer: "You had four meetings.", reductions: ["A phone number"], ago: 90_000_000),
        ]
        let session = try JSONDecoder().decode(DirectAuditSessionSummary.self, from: Data(#"""
        {"id":"s1","ownerId":"o","principalId":"p","principalName":"Research assistant","credentialId":"c","grantId":"g",
        "heuristicKey":"h","createdAt":\#(now - 7_200_000),"lastEventAt":\#(now - 7_000_000),"eventCount":2,"clientName":"Claude"}
        """#.utf8))
        let populated = AuditTimelineModel(loaders: .init(
            answers: { _ in .init(items: exchanges, nextCursor: "older") },
            direct: { _ in [session] }
        ))
        await populated.refresh()
        try await render(DesktopAuditView(timeline: populated), "library-audit")
        try await render(DesktopAuditExchangeView(exchange: exchanges[2]), "library-audit-exchange")
        let empty = AuditTimelineModel(loaders: .init(answers: { _ in .init(items: [], nextCursor: nil) }, direct: { _ in [] }))
        await empty.refresh()
        try await render(DesktopAuditView(timeline: empty), "library-audit-empty")
        let events = try JSONDecoder().decode([DirectAuditEventSummary].self, from: Data(#"""
        [{"sequence":1,"id":"e1","sessionId":"s1","tool":"search","outcome":"ok","requestId":"r1",
        "display":{"title":"Searched for “Q4 budget”","text":"5 results"},"payloadTruncated":false,"payloadBytes":120,
        "originalPayloadBytes":120,"createdAt":\#(now - 7_200_000)},
        {"sequence":2,"id":"e2","sessionId":"s1","tool":"read_document","outcome":"refused","requestId":"r2",
        "display":{"title":"Read “Budget notes”"},"payloadTruncated":false,"payloadBytes":80,"originalPayloadBytes":80,
        "createdAt":\#(now - 7_000_000)}]
        """#.utf8))
        try await render(DesktopDirectSessionView(session: session, model: DesktopDirectSessionModel(events: events, loaded: true)),
                         "library-audit-direct")
    }
}
