// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class DocumentItemsDecodeTests: XCTestCase {
    /// A document response with `extra` appended to the fields every gateway serves.
    private func document(_ extra: String = "") throws -> DocumentDetail {
        let fields = """
        "id":"doc-1","provider_id":"chat","source_id":"chat:example","external_id":"day-1",
        "title":"Studio Northstar crew","content":"**08:16** Maya: On my way","content_hash":"sha256:x",
        "metadata":"{}","source_created_at":"2026-03-14T08:16:00Z"
        """
        return try JSONDecoder().decode(DocumentDetail.self, from: Data("{\(fields)\(extra)}".utf8))
    }

    private func items(_ json: String) throws -> [DocumentItem]? {
        try document(",\"items\":\(json)").items
    }

    private let instant = Date(timeIntervalSince1970: 1_773_476_160)

    // MARK: - Presence

    func testDocumentWithoutItemsDecodesAsBefore() throws {
        let doc = try document()
        XCTAssertNil(doc.items)
        XCTAssertNil(doc.continuation)
        XCTAssertEqual(doc.content, "**08:16** Maya: On my way")
    }

    func testEmptyItemListIsKeptAsEmpty() throws {
        XCTAssertEqual(try items("[]"), [])
    }

    func testDecodesEveryServedField() throws {
        let decoded = try XCTUnwrap(try items("""
        [{"id":"m1","at":"2026-03-14T08:16:00.000Z","start":0,"end":25,"textStart":16,"textEnd":25,"transcribed":true,
          "flags":["edited","mentionsSelf","repliesToSelf","fromSelf","automated","system"],
          "author":{"name":"Maya","personId":"p-1","personName":"Maya Reeves","isSelf":true,"kind":"agent"},
          "parent":{"id":"m0","documentId":"doc-0","title":"Yesterday","at":"2026-03-13T21:00:00Z","authorName":"David Lin"}}]
        """))
        XCTAssertEqual(decoded, [DocumentItem(
            id: "m1",
            at: instant,
            start: 0,
            end: 25,
            textRange: 16 ..< 25,
            isTranscribed: true,
            flags: Set(DocumentItemFlag.allCases),
            author: DocumentItemAuthor(name: "Maya", personId: "p-1", personName: "Maya Reeves", isSelf: true, isAgent: true),
            parent: DocumentItemParent(
                id: "m0",
                documentId: "doc-0",
                title: "Yesterday",
                at: Date(timeIntervalSince1970: 1_773_435_600),
                authorName: "David Lin"
            )
        )])
    }

    func testMinimalItemHasNoOptionalFacts() throws {
        let decoded = try XCTUnwrap(try items(#"[{"id":"m1","at":"2026-03-14T08:16:00Z","start":0,"end":5,"flags":[]}]"#))
        XCTAssertEqual(decoded, [DocumentItem(id: "m1", at: instant, start: 0, end: 5)])
        XCTAssertFalse(decoded[0].isFromSelf)
        XCTAssertFalse(decoded[0].isAutomated)
        XCTAssertFalse(decoded[0].isTranscribed)
    }

    func testInstantsParseWithAndWithoutFractionalSeconds() {
        XCTAssertEqual(DocumentItem.instant(fromISO: "2026-03-14T08:16:00Z"), instant)
        XCTAssertEqual(DocumentItem.instant(fromISO: "2026-03-14T08:16:00.000Z"), instant)
        XCTAssertEqual(DocumentItem.instant(fromISO: "2026-03-14T08:16:00.250Z"), instant.addingTimeInterval(0.25))
        XCTAssertNil(DocumentItem.instant(fromISO: "yesterday"))
        XCTAssertNil(DocumentItem.instant(fromISO: ""))
    }

    // MARK: - Tolerance

    func testUnknownFlagsAndKeysAreIgnored() throws {
        let decoded = try XCTUnwrap(try items("""
        [{"id":"m1","at":"2026-03-14T08:16:00Z","start":0,"end":5,"flags":["edited","pinned",7,null,{"x":1}],
          "reactions":[{"emoji":"👍"}],"author":{"name":"Maya","kind":"robot","verified":true},
          "parent":{"id":"m0","depth":3}}]
        """))
        XCTAssertEqual(decoded.count, 1)
        XCTAssertEqual(decoded[0].flags, [.edited])
        XCTAssertEqual(decoded[0].author, DocumentItemAuthor(name: "Maya"))
        XCTAssertEqual(decoded[0].parent, DocumentItemParent(id: "m0"))
    }

    func testItemsOfTheWrongShapeReadAsAbsentAndTheDocumentStillDecodes() throws {
        for json in [#"{"m1":{}}"#, #""none""#, "7", "null", "true"] {
            let doc = try document(",\"items\":\(json)")
            XCTAssertNil(doc.items, json)
            XCTAssertEqual(doc.id, "doc-1")
        }
    }

    func testAMalformedItemIsDroppedWithoutLosingItsNeighbours() throws {
        let decoded = try XCTUnwrap(try items("""
        [{"id":"a","at":"2026-03-14T08:16:00Z","start":0,"end":5,"flags":[]},
         {"id":"no-range","at":"2026-03-14T08:16:00Z","flags":[]},
         {"id":"text-offsets","at":"2026-03-14T08:16:00Z","start":"0","end":"5"},
         {"id":"bad-time","at":"soon","start":5,"end":6},
         {"at":"2026-03-14T08:16:00Z","start":5,"end":6},
         {"id":7,"at":"2026-03-14T08:16:00Z","start":5,"end":6},
         "not an item", 12, null, [],
         {"id":"b","at":"2026-03-14T08:16:00Z","start":6,"end":9}]
        """))
        XCTAssertEqual(decoded.map(\.id), ["a", "b"])
    }

    func testOptionalFactsOfTheWrongShapeReadAsAbsent() throws {
        let decoded = try XCTUnwrap(try items("""
        [{"id":"a","at":"2026-03-14T08:16:00Z","start":0,"end":5,"flags":"edited","author":"Maya","parent":"m0"},
         {"id":"b","at":"2026-03-14T08:16:00Z","start":5,"end":9,"author":{"name":7,"personId":null,"isSelf":"yes"},
          "parent":{"documentId":"doc-0"}},
         {"id":"c","at":"2026-03-14T08:16:00Z","start":9,"end":9,
          "parent":{"id":"m0","at":"long ago","title":3,"authorName":["Maya"]}},
         {"id":"d","at":"2026-03-14T08:16:00Z","start":9,"end":9,"parent":{"id":"m0","authorName":""}}]
        """))
        XCTAssertEqual(decoded.count, 4)
        XCTAssertEqual(decoded[3].parent, DocumentItemParent(id: "m0"))
        XCTAssertEqual(decoded[0].flags, [])
        XCTAssertNil(decoded[0].author)
        XCTAssertNil(decoded[0].parent)
        XCTAssertEqual(decoded[1].author, DocumentItemAuthor())
        XCTAssertNil(decoded[1].parent)
        XCTAssertEqual(decoded[2].parent, DocumentItemParent(id: "m0"))
    }

    func testTextRangeNeedsBothEndsInOrder() throws {
        let decoded = try XCTUnwrap(try items("""
        [{"id":"only-start","at":"2026-03-14T08:16:00Z","start":0,"end":5,"textStart":2},
         {"id":"only-end","at":"2026-03-14T08:16:00Z","start":5,"end":9,"textEnd":7},
         {"id":"reversed","at":"2026-03-14T08:16:00Z","start":9,"end":12,"textStart":11,"textEnd":10},
         {"id":"empty","at":"2026-03-14T08:16:00Z","start":12,"end":14,"textStart":13,"textEnd":13},
         {"id":"wrong-type","at":"2026-03-14T08:16:00Z","start":14,"end":16,"textStart":"14","textEnd":16}]
        """))
        XCTAssertEqual(decoded.map(\.textRange), [nil, nil, nil, 13 ..< 13, nil])
    }

    func testOwnAndAutomatedFollowTheAuthorOrTheFlag() {
        let byAuthor = DocumentItem(id: "a", at: instant, start: 0, end: 1, author: DocumentItemAuthor(isSelf: true))
        let byFlag = DocumentItem(id: "b", at: instant, start: 0, end: 1, flags: [.fromSelf])
        let agent = DocumentItem(id: "c", at: instant, start: 0, end: 1, author: DocumentItemAuthor(isAgent: true))
        let bot = DocumentItem(id: "d", at: instant, start: 0, end: 1, flags: [.automated])
        XCTAssertTrue(byAuthor.isFromSelf)
        XCTAssertTrue(byFlag.isFromSelf)
        XCTAssertFalse(agent.isFromSelf)
        XCTAssertTrue(agent.isAutomated)
        XCTAssertTrue(bot.isAutomated)
        XCTAssertFalse(byAuthor.isAutomated)
    }

    func testAnAuthorGoesByTheSourceNameThenTheResolvedPerson() {
        XCTAssertEqual(DocumentItemAuthor(name: "Maya", personName: "Maya Reeves").displayName, "Maya")
        XCTAssertEqual(DocumentItemAuthor(name: "", personName: "Maya Reeves").displayName, "Maya Reeves")
        XCTAssertEqual(DocumentItemAuthor(personName: "Maya Reeves").displayName, "Maya Reeves")
        XCTAssertNil(DocumentItemAuthor(name: "", personName: "").displayName)
        XCTAssertNil(DocumentItemAuthor(isSelf: true).displayName)
        let named = DocumentItem(id: "a", at: instant, start: 0, end: 1, author: DocumentItemAuthor(name: "Maya"))
        let unnamed = DocumentItem(id: "b", at: instant, start: 0, end: 1, author: DocumentItemAuthor())
        let own = DocumentItem(id: "c", at: instant, start: 0, end: 1, flags: [.fromSelf])
        let agent = DocumentItem(id: "d", at: instant, start: 0, end: 1, author: DocumentItemAuthor(isAgent: true))
        let nobody = DocumentItem(id: "e", at: instant, start: 0, end: 1)
        XCTAssertEqual([named, unnamed, own, agent, nobody].map(\.hasAuthor), [true, true, true, true, false])
    }

    // MARK: - Item noun

    func testDecodesTheItemNounWhenServed() throws {
        XCTAssertEqual(try document(#","itemNoun":"message""#).itemNoun, "message")
        XCTAssertEqual(try document(#","items":[],"itemNoun":"コメント""#).itemNoun, "コメント")
    }

    func testAMissingOrMalformedItemNounReadsAsAbsentAndTheDocumentStillDecodes() throws {
        XCTAssertNil(try document().itemNoun)
        for json in ["\"\"", "7", "null", "[\"message\"]", "{\"one\":\"message\"}"] {
            let doc = try document(",\"itemNoun\":\(json)")
            XCTAssertNil(doc.itemNoun, json)
            XCTAssertEqual(doc.id, "doc-1")
        }
    }

    // MARK: - Continuation

    func testDecodesContinuationAndItsNeighbours() throws {
        let doc = try document("""
        ,"continuation":{"part":2,"parts":3,"documents":[{"id":"d3","part":3},{"id":"d1","part":1},{"id":"doc-1","part":2}]}
        """)
        let continuation = try XCTUnwrap(doc.continuation)
        XCTAssertEqual(continuation.part, 2)
        XCTAssertEqual(continuation.parts, 3)
        XCTAssertEqual(continuation.documents.map(\.id), ["d1", "doc-1", "d3"])
        XCTAssertEqual(continuation.previous, DocumentContinuation.Part(id: "d1", part: 1))
        XCTAssertEqual(continuation.next, DocumentContinuation.Part(id: "d3", part: 3))
    }

    func testAPartThisDeviceMayNotReadHasNoNeighbourLink() throws {
        let doc = try document("""
        ,"continuation":{"part":2,"parts":4,"documents":[{"id":"doc-1","part":2},{"id":"d4","part":4},{"part":3},"x"],"total":9}
        """)
        let continuation = try XCTUnwrap(doc.continuation)
        XCTAssertEqual(continuation.documents.map(\.part), [2, 4])
        XCTAssertNil(continuation.previous)
        XCTAssertNil(continuation.next)
    }

    func testFirstAndLastPartsHaveOneNeighbour() {
        let parts = [1, 2, 3].map { DocumentContinuation.Part(id: "d\($0)", part: $0) }
        let first = DocumentContinuation(part: 1, parts: 3, documents: parts)
        let last = DocumentContinuation(part: 3, parts: 3, documents: parts)
        XCTAssertNil(first.previous)
        XCTAssertEqual(first.next?.id, "d2")
        XCTAssertEqual(last.previous?.id, "d2")
        XCTAssertNil(last.next)
    }

    func testMalformedContinuationReadsAsAbsentAndTheDocumentStillDecodes() throws {
        for json in [#"{"part":"2","parts":3}"#, #"{"parts":3}"#, "[]", #""part 2""#, "null"] {
            let doc = try document(",\"continuation\":\(json)")
            XCTAssertNil(doc.continuation, json)
            XCTAssertEqual(doc.title, "Studio Northstar crew")
        }
        let withoutList = try document(#","continuation":{"part":1,"parts":2,"documents":"none"}"#)
        XCTAssertEqual(withoutList.continuation, DocumentContinuation(part: 1, parts: 2, documents: []))
    }

    // MARK: - Route

    func testRouteIdentityTellsItemsOfOneDocumentApart() {
        let plain = DocumentRoute(documentId: "doc-1")
        let first = DocumentRoute(documentId: "doc-1", itemId: "m1")
        let second = DocumentRoute(documentId: "doc-1", itemId: "m2", title: "Day")
        XCTAssertEqual(plain.id, "doc-1")
        XCTAssertEqual(Set([plain.id, first.id, second.id]).count, 3)
        XCTAssertNotEqual(first, second)
    }
}
