// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
import XCTest

/// Narrowing a search, searching conversations, and the dates and days the app
/// reads out of documents and notes.
@MainActor
final class FindingThingsTests: XCTestCase {
    private final class Session: URLSessionLike, @unchecked Sendable {
        var requests: [URLRequest] = []
        var status = 200
        var body = "{}"
        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            requests.append(request)
            return try (
                Data(body.utf8),
                XCTUnwrap(HTTPURLResponse(url: XCTUnwrap(request.url), statusCode: status, httpVersion: nil, headerFields: nil))
            )
        }
    }

    private let session = Session()
    private let base = URL(string: "https://gateway.example.com")!
    private let american = Locale(identifier: "en_US")

    private func client(_ body: String, status: Int = 200) -> SearchClient {
        session.body = body
        session.status = status
        return SearchClient(baseURL: base, token: "test", session: session)
    }

    // MARK: Narrowing results

    private func result(_ id: Int, type: String, source: String) throws -> SearchResultItem {
        try JSONDecoder().decode(SearchResultItem.self, from: Data("""
        {"documentId":"d\(id)","sourceId":"\(source)","documentType":"\(type)","title":"T",
         "sourceCreatedAt":"2026-01-01T12:00:00Z","chunkText":"x","score":0.5}
        """.utf8))
    }

    func testFacetsCountLargestFirstAndKeepTheOrderOfEquals() throws {
        let facets = try SearchFacets([
            result(1, type: "note", source: "b"),
            result(2, type: "email", source: "a"),
            result(3, type: "file", source: "c"),
            result(4, type: "email", source: "c"),
        ])
        XCTAssertEqual(facets.types.map(\.value), ["email", "note", "file"])
        XCTAssertEqual(facets.types.map(\.count), [2, 1, 1])
        XCTAssertEqual(facets.sources.map(\.value), ["c", "b", "a"])
    }

    func testNarrowingAddsAFilterOnce() {
        XCTAssertEqual(SearchFacets.narrowed(" budget ", key: "type", value: "email"), "budget type:email")
        XCTAssertEqual(SearchFacets.narrowed("Type:Email budget", key: "type", value: "email"), "Type:Email budget")
        XCTAssertEqual(SearchFacets.narrowed("type:email-x", key: "type", value: "email"), "type:email-x type:email")
        XCTAssertEqual(SearchFacets.narrowed("", key: "source", value: "files:My Mac"), "source:\"files:My Mac\"")
    }

    // MARK: The help's examples

    private func person(_ name: String, _ aliasType: String, _ alias: String) throws -> PersonDetail {
        try JSONDecoder().decode(PersonDetail.self, from: Data("""
        {"id":"p1","canonicalName":"\(name)","source":"extracted","isSelf":false,
         "aliases":[{"id":"a1","aliasType":"\(aliasType)","alias":"\(alias)"}]}
        """.utf8))
    }

    func testAnchorsNameOnlyAPersonWithAName() throws {
        var anchors = SearchAnchors()
        try anchors.setPerson(person("+15550100001", "phone", "+15550100001"))
        XCTAssertNil(anchors.personName)
        XCTAssertNil(anchors.personEmail)
        try anchors.setPerson(person("jamie.lopez@example.com", "email", "jamie.lopez@example.com"))
        XCTAssertNil(anchors.personName)
        try anchors.setPerson(person("Maya Reeves", "email", "maya.reeves@example.com"))
        XCTAssertEqual(anchors.firstName, "Maya")
        XCTAssertEqual(anchors.personEmail, "maya.reeves@example.com")
    }

    func testAnchorsNameTheBusiestAccountAndASharedProvider() {
        let provider = SerializedDescriptor.Provider(id: "suite", name: "Suite")
        var anchors = SearchAnchors()
        anchors.setSource(
            among: ["notes", "mail:a", "mail:b", "calendar:a"],
            documentsBySource: ["notes": 900, "mail:b": 40, "mail:a": 40],
            label: { $0.capitalized },
            providers: ["mail": provider, "calendar": provider]
        )
        XCTAssertEqual(anchors.sourceId, "mail:a")
        XCTAssertEqual(anchors.sourceLabel, "Mail")
        XCTAssertEqual(anchors.sourceType, "mail")
        XCTAssertEqual(anchors.providerName, "Suite")
        var alone = SearchAnchors()
        alone.setSource(among: ["mail:a", "mail:b"], documentsBySource: [:], label: { $0 }, providers: ["mail": provider])
        XCTAssertNil(alone.providerId)
        var none = SearchAnchors()
        none.setSource(among: ["notes"], documentsBySource: [:], label: { $0 }, providers: [:])
        XCTAssertEqual(none, SearchAnchors())
    }

    // MARK: Whether search by meaning is up

    func testNoticesFollowTheIndexersState() {
        XCTAssertNil(IndexerNotice(nil))
        XCTAssertNil(IndexerNotice(IndexerReadiness(status: "ready")))
        XCTAssertNil(IndexerNotice(IndexerReadiness(status: "a-new-state")))
        XCTAssertEqual(
            IndexerNotice(IndexerReadiness(status: "loading-model", progress: 1.4, stage: "warmup")),
            .warming(percent: 100, stage: "warmup", message: nil)
        )
        XCTAssertEqual(IndexerNotice(IndexerReadiness(status: "failed", reason: "locked")), .failed(reason: "locked"))
        XCTAssertEqual(
            IndexerNotice(IndexerReadiness(
                status: "disabled",
                reason: "Embedder assignment disabled; keyword indexing active",
                keywordIndexingActive: true
            )),
            .needsModel(keywordOnly: true, diagnostic: nil)
        )
        XCTAssertEqual(
            IndexerNotice(IndexerReadiness(status: "disabled", reason: "Model not found: example")),
            .needsModel(keywordOnly: false, diagnostic: "Model not found: example")
        )
        XCTAssertEqual(IndexerNotice(IndexerReadiness(status: "disabled", reason: "off")), .disabled(reason: "off"))
    }

    func testWatchingReadsUntilTheIndexerSettles() async {
        var states = ["spawning", "loading-model", "ready"].map { IndexerReadiness(status: $0) }
        var seen: [String?] = []
        var waits = 0
        await watchIndexer(read: { states.removeFirst() }, sleep: { _ in waits += 1 }, update: { seen.append($0?.status) })
        XCTAssertEqual(seen, ["spawning", "loading-model", "ready"])
        XCTAssertEqual(waits, 2)
    }

    func testWatchingStopsAtOnceWhereTheRouteIsMissingOrRefused() async {
        for error in [GatewayClient.Error.notFound, .forbidden] {
            var updates = 0
            await watchIndexer(
                read: { throw error },
                sleep: { _ in XCTFail("Nothing to wait for") },
                update: { XCTAssertNil($0)
                    updates += 1
                }
            )
            XCTAssertEqual(updates, 1)
        }
    }

    func testReadinessFromAGatewayThatDoesNotReportIt() async throws {
        let missing = try await client("{}").indexerReadiness()
        XCTAssertNil(missing)
        let sparse = try await client(#"{"indexer":{"status":"spawning","extra":{}}}"#).indexerReadiness()
        XCTAssertEqual(sparse, IndexerReadiness(status: "spawning"))
    }

    // MARK: Dates found in a document

    func testFoundDatesAreReadAndWrittenAtTheirOwnPrecision() async throws {
        let dates = try await client("""
        {"dates":[{"kind":"date","resolvedStart":"2026-08-04","text":"next Tuesday"},
         {"kind":"range","mod":"before","resolvedEnd":"2026-08"},
          {"kind":"range","resolvedStart":"2026-08-04","resolvedEnd":"2026-08-06"},{"kind":"a-new-kind"},{}]}
        """).documentDates(id: "a b")
        XCTAssertEqual(session.requests.last?.url?.path(percentEncoded: true), "/documents/a%20b/dates")
        XCTAssertEqual(
            dates.map { $0.label(locale: american) },
            ["Aug 4, 2026", "before Aug 2026", "Aug 4, 2026 – Aug 6, 2026", nil, nil]
        )
        XCTAssertEqual(DocumentFoundDate.format("2026", locale: american), "2026")
        XCTAssertEqual(DocumentFoundDate.format("2026-02-31", locale: american), "2026-02-31")
        XCTAssertEqual(DocumentFoundDate.format("2026-08-04T10:00", locale: american), "2026-08-04T10:00")
    }

    func testAGatewayWithoutDatesFailsTheReadAlone() async {
        do {
            _ = try await client("{}", status: 404).documentDates(id: "d1")
            XCTFail("Reports the missing route")
        } catch GatewayClient.Error.notFound {} catch { XCTFail("\(error)") }
    }

    func testDeviceAndRelevanceShowOnlyWhenTheDocumentCarriesThem() throws {
        func document(_ extra: String, metadata: String = "{}") throws -> DocumentDetail {
            try JSONDecoder().decode(DocumentDetail.self, from: Data("""
            {"id":"d1","provider_id":"p","source_id":"files:a","external_id":"e","title":"T","content":"","content_hash":"h",
             "metadata":\(metadata),"source_created_at":"2026-01-01T12:00:00Z"\(extra)}
            """.utf8))
        }
        let plain = try document("")
        XCTAssertNil(plain.deviceLabel)
        XCTAssertNil(plain.relevancePercent)
        XCTAssertEqual(try document(#","stream_id":"s1","device_name":"Studio laptop""#).deviceLabel, "Studio laptop")
        XCTAssertEqual(try document(#","stream_id":"s1","device_name":null"#).deviceLabel, "s1")
        XCTAssertEqual(try document("", metadata: #"{"relevanceScore":0.856}"#).relevancePercent, 86)
        XCTAssertEqual(try document("", metadata: #"{"relevanceScore":1}"#).relevancePercent, 100)
        XCTAssertNil(try document("", metadata: #"{"relevanceScore":1e300}"#).relevancePercent)
    }

    func testDependentsAreAskedForByStore() async throws {
        let page = try await client("""
        {"items":[{"kind":"loop","id":"l1"}],"pageInfo":{"nextCursor":null,"hasMore":false,"limit":25}}
        """).annotationDependents(store: "doc", id: "a1")
        XCTAssertEqual(page.items, [AnnotationDependent(kind: "loop", id: "l1", title: nil)])
        XCTAssertEqual(session.requests.last?.url?.path(), "/admin/cognition/annotations/doc/a1/dependents")
    }

    // MARK: Conversations

    private func conversation(_ id: String, _ title: String, match: String? = nil) throws -> ConversationSummary {
        let extra = match.map { ",\"match\":\($0)" } ?? ""
        return try JSONDecoder().decode(ConversationSummary.self, from: Data("""
        {"id":"\(id)","title":"\(
            title
        )","model":"m","backend":"b","createdAt":"2026-05-01T09:30:00Z","updatedAt":"2026-05-01T09:30:00Z","messageCount":3\(extra)}
        """.utf8))
    }

    func testAMatchedPassageRidesOnTheSummary() throws {
        let hit = try conversation("c1", "Budget", match: #"{"snippet":"the Q4 budget"}"#)
        XCTAssertEqual(hit.matchSnippet, "the Q4 budget")
        XCTAssertEqual(hit.withPinned(true).matchSnippet, "the Q4 budget")
        XCTAssertNil(try conversation("c2", "Budget", match: "null").matchSnippet)
        XCTAssertNil(try conversation("c3", "Budget", match: "7").matchSnippet)
    }

    func testAGatewayThatIgnoresTheQueryIsSearchedByTitle() throws {
        let all = try [conversation("c1", "Révision du budget"), conversation("c2", "Marathon entry")]
        let older = try [conversation("c1", "Révision du budget"), conversation("c3", "Budget review")]
        XCTAssertEqual(conversationMatches(query: "\"BUDGET\"", answered: all, loaded: older).map(\.sessionId), ["c1", "c3"])
        XCTAssertEqual(conversationMatches(query: "revision budget", answered: all, loaded: older).map(\.sessionId), ["c1"])
        let marked = try [conversation("c2", "Marathon entry", match: #"{"snippet":"a budget"}"#)]
        XCTAssertEqual(conversationMatches(query: "budget", answered: marked, loaded: older).map(\.sessionId), ["c2"])
    }

    func testConversationSearchReportsAFailureAndClears() async throws {
        let model = ConversationSearchModel(debounce: .zero)
        await model.search("budget", loaded: { [] }, fetch: { _ in throw GatewayClient.Error.forbidden })?.value
        XCTAssertNotNil(model.error)
        XCTAssertTrue(model.isActive)
        let found = try [conversation("c1", "Budget"), conversation("c2", "Budget two")]
        await model.search(String(repeating: "b", count: 300), loaded: { [] }, fetch: { _ in [] })?.value
        XCTAssertEqual(model.query.count, ConversationSearchModel.maxQueryLength)
        await model.search("budget", loaded: { found }, fetch: { _ in [] })?.value
        XCTAssertNil(model.error)
        model.pinned(id: "c2", true)
        model.removed(id: "c1")
        XCTAssertEqual(model.results.map(\.pinned), [true])
        XCTAssertNil(model.search("", loaded: { found }, fetch: { _ in found }))
        XCTAssertTrue(model.results.isEmpty)
        XCTAssertFalse(model.isActive)
    }

    // MARK: Notes by day

    private func note(_ id: String, _ day: String) -> NoteEntry {
        NoteEntry(id: id, day: day, capturedAt: "\(day)T10:00:00Z", updatedAt: "\(day)T10:00:00Z", text: "x", surface: nil, deviceId: nil)
    }

    func testNotesAreGroupedByDayAndOnlyTheLastMayBePartial() {
        let days = NoteDay.group([note("a", "2026-06-12"), note("b", "2026-06-12"), note("c", "2026-06-11")], hasMore: true)
        XCTAssertEqual(days.map(\.day), ["2026-06-12", "2026-06-11"])
        XCTAssertEqual(days.map(\.countLabel), ["2 notes", "1 note shown"])
        XCTAssertEqual(days[0].fullDate(locale: american), "Friday, June 12, 2026")
        XCTAssertEqual(NoteDay(day: "someday", notes: [], partial: false).fullDate(), "someday")
    }

    func testTodayAndYesterdayFollowTheZone() throws {
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-06-12T02:00:00Z"))
        let utc = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let west = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        let day = NoteDay(day: "2026-06-11", notes: [], partial: false)
        XCTAssertEqual(day.recent(now: now, timeZone: utc), .yesterday)
        XCTAssertEqual(day.recent(now: now, timeZone: west), .today)
        XCTAssertNil(NoteDay(day: "2026-06-01", notes: [], partial: false).recent(now: now, timeZone: utc))
    }

    func testADaysReferencesAreReadAndAMissingRouteIsNotAskedAgain() async {
        let notes = NotesClient(baseURL: base, token: "test", session: session)
        session.body = #"{"day":"2026-06-12","documentId":"doc-1","mentions":[{"id":"m1","label":"Workshop"}],"annotations":7}"#
        let model = NotesHistoryModel(client: notes)
        await model.loadReferences(day: "2026-06-12")
        XCTAssertEqual(
            model.references,
            ["2026-06-12": NoteDayReferences(documentId: "doc-1", mentions: [.init(id: "m1", kind: nil, label: "Workshop", start: nil)])]
        )
        XCTAssertTrue(session.requests[0].url?.query()?.contains("day=2026-06-12") == true)
        session.status = 500
        await model.loadReferences(day: "2026-06-12")
        XCTAssertEqual(model.references["2026-06-12"]?.documentId, "doc-1")
        session.status = 404
        let old = NotesHistoryModel(client: notes)
        await old.loadReferences(day: "2026-06-12")
        await old.loadReferences(day: "2026-06-11")
        XCTAssertEqual(session.requests.count, 3)
        XCTAssertTrue(old.references.isEmpty)
        XCTAssertNil(old.error)
    }

    func testWhatTheBrainMadeOfADayShowsOnlyWhileItIsOn() throws {
        let references = NoteDayReferences(
            documentId: "doc-1",
            mentions: [.init(id: "m1", kind: "deadline", label: "Entry form due", start: "2026-06-20T00:00:00.000Z")],
            annotations: [.init(id: "a1", kind: "a-new-kind", label: "Workshop", start: nil)],
            loops: [.init(id: "l1", title: "Reserve a room", status: "open")]
        )
        let utc = try XCTUnwrap(TimeZone(identifier: "UTC"))
        XCTAssertEqual(references.rows(showsBrain: false, locale: american, timeZone: utc), [
            NoteReferenceRow(id: "m1", label: "Entry form due", kind: "Date mention · Deadline", detail: "Jun 20, 2026"),
        ])
        let all = references.rows(showsBrain: true, locale: american, timeZone: utc)
        XCTAssertEqual(all.map(\.kind), ["Date mention · Deadline", "Agent interpretation · a-new-kind", "Open loop"])
        XCTAssertEqual(all.map(\.detail), ["Jun 20, 2026", nil, "open"])
    }

    func testADaysRevisionFollowsItsNotes() {
        let before = NoteDay(day: "2026-06-12", notes: [note("a", "2026-06-12")], partial: false)
        let after = NoteDay(day: "2026-06-12", notes: [note("a", "2026-06-12"), note("b", "2026-06-12")], partial: true)
        XCTAssertNotEqual(before.revision, after.revision)
        XCTAssertEqual(before.revision, NoteDay(day: "2026-06-12", notes: before.notes, partial: true).revision)
    }

    // MARK: People on a result

    func testPeopleOnResultsAreAskedForTogether() async throws {
        let people = try await client("""
        {"docs":{"d1":{"people":[{"personId":"p1","canonicalName":"Maya Reeves","role":"sender","isSelf":false}],"total":6},
         "d2":{"people":[]}}}
        """).documentPeople(ids: ["d1", "d2"])
        let request = try XCTUnwrap(session.requests.last)
        XCTAssertEqual(request.url?.path(), "/documents/people-bulk")
        XCTAssertEqual(try JSONDecoder().decode([String: [String]].self, from: XCTUnwrap(request.httpBody)), ["ids": ["d1", "d2"]])
        XCTAssertEqual(people["d1"]?.shown().more, 5)
        XCTAssertEqual(people["d2"]?.shown().people.isEmpty, true)
        let none = try await client("{}").documentPeople(ids: [])
        XCTAssertTrue(none.isEmpty)
        XCTAssertEqual(session.requests.count, 1)
    }

    func testPeopleOnMoreResultsThanOneRequestTakes() async throws {
        _ = try await client(#"{"docs":{}}"#).documentPeople(ids: (0 ..< 210).map { "d\($0)" })
        let asked = try session.requests.map {
            try JSONDecoder().decode([String: [String]].self, from: XCTUnwrap($0.httpBody))["ids"]?.count
        }
        XCTAssertEqual(asked, [200, 10])
    }

    func testPeopleFillFourPlacesAndTheLastCountsTheRest() {
        func people(_ ids: [String], total: Int? = nil) -> DocumentPeople {
            DocumentPeople(people: ids.map { .init(personId: $0, canonicalName: $0, isSelf: nil) }, total: total)
        }
        XCTAssertEqual(people(["a", "b", "a", "c", "d"]).shown().people.map(\.id), ["a", "b", "c", "d"])
        XCTAssertEqual(people(["a", "b", "c", "d"]).shown().more, 0)
        XCTAssertEqual(people(["a", "b", "c", "d", "e"]).shown().people.count, 3)
        XCTAssertEqual(people(["a", "b", "c", "d", "e"], total: 9).shown().more, 6)
    }
}
