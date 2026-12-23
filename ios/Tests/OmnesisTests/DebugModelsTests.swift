// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class DebugModelsTests: XCTestCase {
    private func json(_ text: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    }

    // MARK: - Queries

    func testAQueryRunAgainMovesToTheTopAndTheOldestIsForgotten() {
        var book = QueryBook()
        for number in 1 ... 60 {
            book.ran("SELECT \(number)")
        }
        book.ran(" SELECT 30 ")
        XCTAssertEqual(book.recent.count, QueryBook.maxRecent)
        XCTAssertEqual(book.recent.first, "SELECT 30")
        XCTAssertEqual(book.recent.filter { $0 == "SELECT 30" }, ["SELECT 30"])
        let before = book
        book.ran("  ")
        XCTAssertEqual(book, before)
    }

    func testSavingUnderANameReplacesWhatItHeldAndSurvivesARestart() throws {
        let suite = "debug-queries-\(UUID().uuidString)"
        let books = try QueryBooks(defaults: XCTUnwrap(UserDefaults(suiteName: suite)))
        defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
        var book = books.read(.sqlite)
        book.save("SELECT 1", as: "Notes")
        book.save("SELECT 2", as: "Notes")
        book.save("SELECT 3", as: " ")
        books.write(book, for: .sqlite)
        XCTAssertEqual(books.read(.sqlite).saved, [SavedQuery(name: "Notes", sql: "SELECT 2")])
        XCTAssertEqual(books.read(.analytics), QueryBook())
        book.forget("Notes")
        XCTAssertEqual(book.saved, [])
    }

    func testCsvQuotesWhatWouldBreakALine() throws {
        let result = Database.Result(
            columns: ["name", "note"],
            rows: [[.string("Reeves, Maya"), .string("said \"hi\"\r\nbye")], [.null, .int(3)]]
        )
        XCTAssertEqual(result.csv, "name,note\r\n\"Reeves, Maya\",\"said \"\"hi\"\"\r\nbye\"\r\n,3\r\n")
        XCTAssertEqual(try json(result.json).elements.last, .object(["name": .null, "note": .int(3)]))
    }

    func testANameIsQuotedOnlyWhenItHasToBe() {
        XCTAssertEqual(SqlText.identifier("documents"), "documents")
        XCTAssertEqual(SqlText.identifier("Heart Rate"), "\"Heart Rate\"")
        XCTAssertEqual(SqlText.appending("documents", to: "SELECT * FROM"), "SELECT * FROM documents")
        XCTAssertEqual(SqlText.appending("documents", to: ""), "documents")
    }

    // MARK: - Runs

    func testARunReadsAsWhereItStands() {
        let now = Date(timeIntervalSince1970: 100)
        let before = WireInstant(Date(timeIntervalSince1970: 50))
        let after = WireInstant(Date(timeIntervalSince1970: 200))
        func state(_ run: Brain.Run) -> BrainRunState {
            run.state(now: now)
        }
        XCTAssertEqual(state(.init(id: "a", status: "completed", gateVerdict: "skip")), .gated)
        XCTAssertEqual(state(.init(id: "a", status: "completed", gateVerdict: "run")), .completed)
        XCTAssertEqual(state(.init(id: "a", status: "pending", running: true)), .running)
        XCTAssertEqual(state(.init(id: "a", status: "pending", fireAt: after)), .scheduled)
        XCTAssertEqual(state(.init(id: "a", status: "pending", attempts: 1, nextAttemptAt: after)), .retrying)
        XCTAssertEqual(state(.init(id: "a", status: "pending", nextAttemptAt: before)), .queued)
        XCTAssertEqual(state(.init(id: "a", status: "parked")), .unknown)
    }

    func testATranscriptJoinsItsTextAndPairsEachCallWithItsResult() throws {
        let events = try json("""
        [
          {"type":"agent.user.message","payload":{"text":"prompt"}},
          {"type":"agent.thinking.delta","payload":{"delta":"Let me "}},
          {"type":"agent.thinking.delta","payload":{"delta":"look."}},
          {"type":"agent.tool.start","payload":{"toolCallId":"1","tool":"search_documents","args":{"q":"tent"},"argsSummary":"tent"}},
          {"type":"agent.tool.start","payload":{"toolCallId":"2","tool":"fetch_document","args":{}}},
          {"type":"agent.tool.result","payload":{"toolCallId":"1","result":{"kind":"search"}}},
          {"type":"agent.from.the.future","payload":{"x":1}},
          "not an event",
          {"type":"agent.text.delta","payload":{"delta":"Do"}},
          {"type":"agent.text.delta","payload":{"delta":"ne"}},
          {"type":"agent.error","payload":{"message":"The model stopped answering"}}
        ]
        """)
        XCTAssertEqual(TranscriptStep.steps(events.elements), [
            .thought("Let me look."),
            .called(.init(
                id: "1",
                tool: "search_documents",
                summary: "tent",
                arguments: .object(["q": .string("tent")]),
                result: .object(["kind": .string("search")])
            )),
            .called(.init(id: "2", tool: "fetch_document")),
            .said("Done"),
            .failed("The model stopped answering"),
        ])
    }

    func testClaimTagsLeaveThePageText() {
        XCTAssertEqual(
            KnowledgeText.withoutClaimTags("<claim id=\"a\" refs=\"source:1#x\">The tent is **booked**.</claim>"),
            "The tent is **booked**."
        )
    }

    func testOnlyWaitingWorkIsCountedMostPressingFirst() {
        let work = [
            Knowledge.Work(status: "pending", tier: "routine", reason: "review", count: 4),
            Knowledge.Work(status: "completed", tier: "immediate", reason: "change", count: 9),
            Knowledge.Work(status: "pending", tier: "immediate", reason: "change", count: 1),
            Knowledge.Work(status: "pending", tier: "immediate", reason: "change", count: 2, readiness: "derivation"),
            Knowledge.Work(status: "pending", tier: "someday", reason: "review", count: 5),
        ].waiting
        XCTAssertEqual(work.map(\.tier), ["immediate", "immediate", "routine", "someday"])
        XCTAssertEqual(work.map(\.count), [1, 2, 4, 5])
    }

    func testADeadlineReadsHoweverTheAgentWroteIt() {
        let day = DebugFormat.plainDate("2027-01-20", parts: 3)
        XCTAssertEqual(BrainDeadline(.string("2027-01-20")), BrainDeadline(day: day))
        XCTAssertEqual(
            BrainDeadline(.object(["type": .string("by"), "at": .string("2027-01-20T09:00:00.000Z"), "note": .string("early")])),
            BrainDeadline(kind: "by", day: day, note: "early")
        )
        XCTAssertEqual(BrainDeadline(.object(["kind": .string("any_time"), "note": .string(" ")])), BrainDeadline(kind: "any_time"))
        XCTAssertEqual(BrainDeadline(.object(["type": .string("by"), "date": .string("soon")])), BrainDeadline(kind: "by"))
        XCTAssertNil(BrainDeadline(.null))
        XCTAssertNil(BrainDeadline(nil))
    }

    func testTasksAreOrderedByWhatTheReaderAsksFor() {
        func task(_ id: String, _ updated: Double, _ fields: [String: JSONValue]) -> Knowledge.Item {
            Knowledge.Item(id: id, updatedAt: WireInstant(Date(timeIntervalSince1970: updated)), canonicalFields: .object(fields))
        }
        let tasks = [
            task("a", 1, ["importance": .double(0.9)]),
            task("b", 3, ["deadline": .string("2027-02-01"), "importance": .double(0.2)]),
            task("c", 2, ["deadline": .object(["type": .string("by"), "date": .string("2027-01-20")])]),
        ]
        XCTAssertEqual(tasks.ordered(by: .updated).map(\.id), ["b", "c", "a"])
        XCTAssertEqual(tasks.ordered(by: .deadline).map(\.id), ["c", "b", "a"])
        XCTAssertEqual(tasks.ordered(by: .importance).map(\.id), ["a", "b", "c"])
    }

    func testThePaceIsStatedOnlyWhileReadingGoesOn() {
        var reading = BrainReport.Bootstrap(
            state: "running",
            settings: BrainReport.BootstrapSettings(maxRunsPerDay: 200, maxRuns: 5000),
            totalEnqueued: 4500
        )
        XCTAssertEqual(reading.daysToRead(201), 2)
        // The runs still allowed end the reading before the documents do.
        XCTAssertEqual(reading.daysToRead(9000), 3)
        XCTAssertNil(reading.daysToRead(0))
        reading.state = "off"
        XCTAssertNil(reading.daysToRead(201))
        XCTAssertTrue(reading.countsBacklog)
        reading.mode = "knowledge"
        XCTAssertFalse(reading.countsBacklog)
    }

    func testACountIsTakenAgainOnceItIsStale() {
        let now = Date(timeIntervalSince1970: 1000)
        XCTAssertTrue(BrainReport.Backlog().canRecount(now: now))
        XCTAssertTrue(BrainReport.Backlog(staleAfter: WireInstant(now)).canRecount(now: now))
        XCTAssertFalse(BrainReport.Backlog(staleAfter: WireInstant(now + 1)).canRecount(now: now))
    }

    func testPagesNarrowByTextAndByReview() {
        let pages = [
            Knowledge.Item(id: "a", title: "Boat hire", plainText: "Deposit due", validity: "current"),
            Knowledge.Item(id: "b", title: "Crew list", plainText: "One name open", validity: "stale"),
        ]
        XCTAssertEqual(pages.matching(" ", onlyReview: false).map(\.id), ["a", "b"])
        XCTAssertEqual(pages.matching("DEPOSIT", onlyReview: false).map(\.id), ["a"])
        XCTAssertEqual(pages.matching("", onlyReview: true).map(\.id), ["b"])
        XCTAssertEqual(pages.matching("boat", onlyReview: true), [])
    }

    func testSignalsNarrowByTextAndByDirection() {
        let signals = [
            BrainReport.Signal(polarity: 1, text: "Sailing news"),
            BrainReport.Signal(polarity: -1, text: "Parking receipts", note: "Never sailing"),
        ]
        XCTAssertEqual(signals.matching("sailing", interested: nil).count, 2)
        XCTAssertEqual(signals.matching("sailing", interested: false).map(\.text), ["Parking receipts"])
        XCTAssertEqual(signals.matching("", interested: true).map(\.text), ["Sailing news"])
    }

    func testABriefDayMovesAcrossMonths() {
        XCTAssertEqual(BriefDay.moved("2027-03-01", by: -1), "2027-02-28")
        XCTAssertEqual(BriefDay.moved("2026-12-31", by: 1), "2027-01-01")
        XCTAssertNil(BriefDay.moved("someday", by: 1))
    }

    func testSpendAddsUpByWorkAndByDay() {
        let rows = [
            BrainReport.SpendRow(day: "2027-01-02", mechanism: "worth-gate", promptTokens: 10, completionTokens: 1),
            BrainReport.SpendRow(
                day: "2027-01-01",
                mechanism: "synthesis",
                mechanismLabel: "Knowledge",
                runs: 2,
                promptTokens: 100,
                completionTokens: 5
            ),
            BrainReport.SpendRow(day: "2027-01-02", mechanism: "synthesis", runs: 1, promptTokens: 50, completionTokens: 5),
        ]
        XCTAssertEqual(rows.byWork.map(\.label), ["Knowledge", "Worth gate"])
        XCTAssertEqual(rows.byWork.map(\.tokens), [160, 11])
        XCTAssertEqual(rows.byDay.map(\.day), ["2027-01-01", "2027-01-02"])
        XCTAssertEqual(rows.byDay.map(\.tokens), [105, 66])
    }

    // MARK: - Formats

    func testTextThatIsNoDateIsLeftAlone() {
        XCTAssertEqual(DebugFormat.month(text: "undated"), "undated")
        XCTAssertEqual(DebugFormat.day(text: "2027-13-01"), "2027-13-01")
        XCTAssertNotEqual(DebugFormat.month(text: "2026-12"), "2026-12")
        XCTAssertNotEqual(DebugFormat.day(text: "2027-01-11"), "2027-01-11")
        XCTAssertEqual(DebugFormat.instant(nil), "—")
        XCTAssertEqual(DebugFormat.humanized("near-duplicate"), "Near duplicate")
    }

    func testADurationIsWrittenInItsLargestUnit() {
        let sizes: [Double] = [1, 1000, 60000, 3_600_000, 86_400_000]
        for size in sizes {
            XCTAssertEqual(DebugFormat.durationUnit(ms: size).ms, size)
        }
        XCTAssertEqual(DebugFormat.duration(ms: nil), "—")
        XCTAssertTrue(DebugFormat.duration(ms: 7200).contains("7"))
    }

    func testALongSeriesKeepsItsHighestValues() {
        let series = (0 ..< 601).map { $0 == 333 ? 9.0 : 1.0 }.downsampled()
        XCTAssertLessThanOrEqual(series.count, 60)
        XCTAssertEqual(series.max(), 9)
        XCTAssertEqual([1.0, 2.0].downsampled(), [1.0, 2.0])
    }

    // MARK: - Activity and data

    func testWhatNeedsAttentionLeads() {
        let jobs = [
            GatewayActivity.Job(id: "off", displayName: "A", observation: .init(state: "disabled")),
            GatewayActivity.Job(id: "idle", displayName: "B", observation: .init(state: "idle")),
            GatewayActivity.Job(id: "busy", displayName: "C", observation: .init(state: "idle", inFlight: true)),
            GatewayActivity.Job(id: "bad", displayName: "D", observation: .init(state: "idle", lastError: .init(message: "x"))),
        ]
        XCTAssertEqual(jobs.sortedForAttention.map(\.id), ["bad", "busy", "idle", "off"])
        let tables = [
            Database.Table(tableName: "b"),
            Database.Table(tableName: "a"),
            Database.Table(tableName: "c", displayName: "Heart rate", recordCount: 5),
        ].sortedForReading
        XCTAssertEqual(tables.map(\.tableName), ["c", "a", "b"])
        XCTAssertEqual(tables.matching(" HEART ").map(\.tableName), ["c"])
    }

    // MARK: - Watches

    func testAWatchDefinitionReadsAsItsSteps() throws {
        let steps = try WatchStep.steps(of: json("""
        {"watch":{"nodes":[{"id":"mail","type":"source.document"},
          {"id":"paid","type":"judge","inputs":{"mail":{"role":"arm"}}},{"type":"no id"}]}}
        """))
        XCTAssertEqual(steps.map(\.id), ["mail", "paid"])
        XCTAssertEqual(steps[1].inputs, ["mail"])
        XCTAssertEqual(WatchStep.steps(of: .string("else")), [])
        XCTAssertEqual(WatchStep.steps(of: nil), [])
    }

    func testAWatchIsBehindByWhatItHasNotRead() {
        XCTAssertEqual(WatchEngine.Watch(id: "w", live: .init(cursorSeq: 10)).behind(journalHead: 15), 5)
        XCTAssertEqual(WatchEngine.Watch(id: "w", live: .init(cursorSeq: 20)).behind(journalHead: 15), 0)
        XCTAssertEqual(WatchEngine.Watch(id: "w").behind(journalHead: 15), 0)
    }

    // MARK: - Graph

    private func document(_ id: String, depth: Int = 0, type: String = "email") -> ConnectionGraph.Vertex {
        .init(id: id, kind: "document", depth: depth, documentId: id, documentType: type)
    }

    private func person(_ id: String) -> ConnectionGraph.Vertex {
        .init(id: id, kind: "person", depth: 1, personId: id)
    }

    private var graph: ConnectionGraph {
        ConnectionGraph(
            seeds: ["a"],
            vertices: [
                document("a"), document("b", depth: 1), document("copy", depth: 2), document("file", depth: 1, type: "attachment"),
                person("maya"), person("jamie"), person("david"),
            ],
            edges: [
                .init(from: "a", to: "b", type: "references", directed: true),
                .init(from: "copy", to: "a", type: "references", directed: true),
                .init(from: "b", to: "copy", type: "duplicate-content"),
                .init(from: "b", to: "maya", type: "sender"),
                .init(from: "maya", to: "copy", type: "sender"),
                .init(from: "a", to: "jamie", type: "mentioned"),
                .init(from: "file", to: "david", type: "recipient"),
                .init(from: "a", to: "file", type: "attachment"),
            ]
        )
    }

    func testDuplicatesFoldIntoTheNearestOneWithAllTheirConnections() {
        let shown = graph.shown(GraphOptions())
        XCTAssertNil(shown.vertices["copy"])
        XCTAssertEqual(shown.merged["b"]?.map(\.id), ["copy"])
        let neighbours = Dictionary(uniqueKeysWithValues: shown.neighbours(of: "b").map { ($0.type, $0.items) })
        XCTAssertEqual(neighbours["sender"]?.count, 1)
        XCTAssertEqual(neighbours["references"]?.map(\.outgoing), [false, true])
    }

    func testTheStartIsNeverFoldedAway() {
        var graph = graph
        graph.seeds = ["copy"]
        let shown = graph.shown(GraphOptions())
        XCTAssertEqual(shown.seeds, ["copy"])
        XCTAssertNotNil(shown.vertices["copy"])
        XCTAssertNil(shown.vertices["b"])
    }

    func testHidingAConnectionHidesThePeopleOnlyItLedTo() {
        XCTAssertNil(graph.shown(GraphOptions(showMentions: false)).vertices["jamie"])
        let hidden = graph.shown(GraphOptions(hideAttachmentPeople: true))
        XCTAssertNil(hidden.vertices["david"])
        XCTAssertNotNil(hidden.vertices["maya"])
    }

    func testAStartIsReadAsAnIdAnAddressOrWords() {
        let id = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d"
        XCTAssertEqual(GraphQuery(" \(id) "), .document(id))
        XCTAssertEqual(GraphQuery("https://example.com/x"), .address("https://example.com/x"))
        XCTAssertEqual(GraphQuery("boat trip"), .words("boat trip"))
        XCTAssertNil(GraphQuery("  "))
    }
}
