// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class DebugClientTests: XCTestCase {
    private let session = AdminStubSession()
    private var debug: DebugClient {
        AdminClient(baseURL: AdminStubSession.base, token: "omn_t", session: session).debug
    }

    private var path: String? {
        session.requests.last?.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.percentEncodedPath }
    }

    private func query(_ name: String) -> String? {
        session.requests.last?.url
            .flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems }?
            .first { $0.name == name }?.value
    }

    func testCalendarReadsEitherWayOfWritingAnInstant() async throws {
        session.respond("""
        {"items":[
          {"id":"a","label":"Marathon entry closes","origin":"projection","kind":"deadline","precision":"day",
           "start":"2027-03-01T00:00:00.000Z","endExclusive":1803945600000,"allDay":true,"projection":{"documentId":"d1"}},
          {"id":"b","origin":"something-new","label":null,"start":"whenever","surprise":{"x":1}}
        ],"nextCursor":"c2"}
        """)
        let page = try await debug.calendarPage(
            from: Date(timeIntervalSince1970: 1),
            to: Date(timeIntervalSince1970: 2),
            timeZone: "Europe/Lisbon",
            kinds: ["deadline", "expiry"]
        )
        XCTAssertEqual(page.items[0].start?.date, Date(timeIntervalSince1970: 1_803_859_200))
        XCTAssertEqual(page.items[0].endExclusive?.date, Date(timeIntervalSince1970: 1_803_945_600))
        XCTAssertEqual(page.items[1].origin, "something-new")
        XCTAssertEqual(page.items[1].label, "")
        XCTAssertNil(try XCTUnwrap(page.items[1].start).date)
        XCTAssertEqual(page.nextCursor, "c2")
        XCTAssertEqual(path, "/temporal/window")
        XCTAssertEqual(query("from"), "1000")
        XCTAssertEqual(query("kinds"), "deadline,expiry")
        XCTAssertEqual(query("timeZone"), "Europe/Lisbon")
        XCTAssertNil(query("cursor"))
    }

    func testQueryKeepsEveryCellAsItCame() async throws {
        session.respond(#"{"columns":["a","b"],"rows":[[1,null],["x",2.5]],"rowCount":2,"truncated":true,"rowCap":2}"#)
        let result = try await debug.query(.analytics, sql: "SELECT 1")
        XCTAssertEqual(result.rows, [[.int(1), .null], [.string("x"), .double(2.5)]])
        XCTAssertEqual(result.rowCap, 2)
        XCTAssertEqual(path, "/analytics/sql")
        XCTAssertEqual(session.requests.last?.httpMethod, "POST")
        XCTAssertEqual(session.lastBody as? [String: String], ["sql": "SELECT 1"])
    }

    func testJobsAndMetricsReadWithAlmostNothingInThem() async throws {
        session.respond(#"{"jobs":[{"id":"j1"}]}"#)
        let jobs = try await debug.backgroundJobs()
        XCTAssertEqual(jobs.first?.standing, .unknown)
        session.respond("{}")
        let metrics = try await debug.metrics(window: 300)
        XCTAssertEqual(metrics.writerQueue.peakDepth, 0)
        XCTAssertEqual(query("window"), "300")
        session.respond(#"{"perRunner":null}"#)
        let scheduler = try await debug.schedulerMetrics(window: 300)
        XCTAssertEqual(scheduler.perRunner, [])
        session.respond(#"{"cpu":{"current":null}}"#)
        let vitals = try await debug.processVitals(window: 300)
        XCTAssertNil(vitals.cpu.current)
    }

    func testRunsSendTheirFiltersAndReadTheNextCursor() async throws {
        session.respond("""
        {"items":[{"id":"r1","kind":"synthesis","status":"pending","enqueuedAt":"2027-01-11T08:00:00Z",
          "trigger":{"type":"email","documentId":"d1"}}],"pageInfo":{"hasMore":true,"nextCursor":"n"}}
        """)
        let page = try await debug.brainRuns(kind: "synthesis", status: nil, cursor: "a+b")
        XCTAssertEqual(page.items.first?.trigger?.type, "email")
        XCTAssertNotNil(page.items.first?.enqueuedAt?.date)
        XCTAssertEqual(page.nextCursor, "n")
        XCTAssertEqual(query("kind"), "synthesis")
        XCTAssertNil(query("status"))
        XCTAssertTrue(try XCTUnwrap(session.requests.last?.url?.absoluteString).contains("cursor=a%2Bb"))
    }

    func testCursorBesideTheItemsReadsTheSame() async throws {
        session.respond(#"{"items":[],"nextCursor":"n"}"#)
        let page = try await debug.knowledgeConnections(id: "page", cursor: nil)
        XCTAssertEqual(page.nextCursor, "n")
    }

    func testBothDecisionLedgersReadAsOne() async throws {
        session.respond("""
        {"run":{"id":"r1"},
         "decisions":[{"id":"1","purpose":"worth","verdict":"skip","request":{"q":1},
           "subjectDoc":{"id":"d","title":"Parking receipt"}}],
         "knowledgeDecisions":[{"id":"2","purpose":"discovery","recommendation":"inspect",
           "input":{"availability":"available","request":{"q":2}}}]}
        """)
        let detail = try await debug.brainRun(id: "r1")
        XCTAssertEqual(detail.decisions.first?.outcome, "skip")
        XCTAssertEqual(detail.decisions.first?.title, "Parking receipt")
        XCTAssertEqual(detail.knowledgeDecisions.first?.outcome, "inspect")
        XCTAssertEqual(detail.knowledgeDecisions.first?.judgedInput, .object(["q": .int(2)]))
    }

    func testHistoryMonthsReadFromBothGatewayGenerations() async throws {
        session.respond("""
        {"mode":"knowledge","months":[{"month":"2026-12",
          "interpretation":{"considered":3,"gated":1,"deferred":1,"failed":1,"pending":4}}]}
        """)
        let current = try await debug.bootstrapTimeline(cachedOnly: true)
        XCTAssertEqual(current.months.first?.read, 4)
        XCTAssertEqual(current.months.first?.remaining, 6)
        XCTAssertEqual(query("cached"), "1")

        session.respond(#"{"months":[{"month":"2026-11","reviewed":5,"gated":2,"failed":1,"owed":3,"unscanned":4}]}"#)
        let older = try await debug.bootstrapTimeline(cachedOnly: false)
        XCTAssertEqual(older.months.first?.read, 7)
        XCTAssertEqual(older.months.first?.remaining, 8)
        XCTAssertNil(query("cached"))
    }

    func testOwnerActionsOnTheHistorySendOnlyWhatTheyChange() async throws {
        try await debug.setBootstrapEnabled(false)
        XCTAssertEqual(session.requests.last?.httpMethod, "PATCH")
        XCTAssertEqual(path, "/admin/config")
        XCTAssertEqual(session.lastBody as? [String: [String: [String: Bool]]], ["brain": ["bootstrap": ["enabled": false]]])
        try await debug.startBootstrap()
        XCTAssertEqual(session.requests.last?.httpMethod, "POST")
        XCTAssertEqual(path, "/admin/brain/bootstrap/start")
    }

    func testWatchStateToleratesWhatItDoesNotKnow() async throws {
        session.respond("""
        {"asOf":{"at":1799686800000,"journalHead":9},
         "nodes":[{"id":"n","type":"condition.future","instances":[{"state":"armed","new":1}]}]}
        """)
        let state = try await debug.watchState(id: "a/b")
        XCTAssertEqual(state.nodes.first?.instances.first?.state, "armed")
        XCTAssertEqual(state.timers, [])
        XCTAssertEqual(path, "/admin/watch/watches/a%2Fb/state")
    }

    func testABriefReadsWithAnObservationThatIsGone() async throws {
        session.respond(#"""
        {"sent": {"day": "2027-01-13", "sentAt": "2027-01-13T07:30:00.000Z"},
         "items": [{"rank": 1, "observationId": "o1", "observation": {"id": "o1", "summary": "Deposit due"}},
                   {"rank": 2, "observationId": "o7", "observation": null}]}
        """#)
        let brief = try await debug.morningBrief(day: "2027-01-13")
        XCTAssertEqual(brief.sent?.day, "2027-01-13")
        XCTAssertEqual(brief.items.map(\.observation?.summary), ["Deposit due", nil])
        XCTAssertEqual(path, "/admin/brain/morning-brief")
        XCTAssertEqual(query("day"), "2027-01-13")

        session.respond(#"{"sent": null, "items": []}"#)
        let none = try await debug.morningBrief(day: nil)
        XCTAssertNil(none.sent)
        XCTAssertNil(query("day"))
    }

    func testBatchesSendTheFiltersThatAreSet() async throws {
        session.respond(#"{"items": [], "pageInfo": {}}"#)
        _ = try await debug.knowledgeBatches(status: "active", tier: "soon", reason: nil, cursor: nil)
        XCTAssertEqual(query("status"), "active")
        XCTAssertEqual(query("tier"), "soon")
        XCTAssertNil(query("reason"))
    }

    func testATaskReadsItsPartsFromTheirOwnRoutes() async throws {
        session.respond("""
        {"loop":{"id":"l 1","title":"Send the crew list","deadline":{"type":"by","date":"2027-01-20"},
          "actors":[{"id":"p1","name":null}],"docs":[{"id":"d1","title":null}],"blockedBy":["l2"],
          "createdAt":"2027-01-11T09:00:00.000Z"},"provenance":{"workflow":null}}
        """)
        let detail = try await debug.brainTask(id: "l 1")
        XCTAssertEqual(detail.loop.title, "Send the crew list")
        XCTAssertNil(detail.loop.actors[0].name)
        XCTAssertNil(detail.loop.docs[0].title)
        XCTAssertNil(detail.provenance?.workflow)
        XCTAssertEqual(path, "/admin/brain/loops/l%201")

        session.respond(#"{"items":[{"seq":3,"runId":"r1","note":"Created"}],"pageInfo":{"nextCursor":"n"}}"#)
        let ledger = try await debug.brainTaskLedger(id: "l1", cursor: "c")
        XCTAssertEqual(ledger.items.first?.note, "Created")
        XCTAssertEqual(path, "/admin/brain/loops/l1/ledger")
        XCTAssertEqual(query("cursor"), "c")
        session.respond(#"{"items":[]}"#)
        _ = try await debug.brainTaskObservations(id: "l1", cursor: nil)
        XCTAssertEqual(path, "/admin/brain/loops/l1/observations")
        session.respond(#"{"items":[]}"#)
        _ = try await debug.brainTaskScheduled(id: "l1", cursor: nil)
        XCTAssertEqual(path, "/admin/brain/loops/l1/scheduled")
    }

    func testWaitingWorkIsAskedForByWhatItWaitsFor() async throws {
        session.respond("""
        {"items":[{"id":"w1","nodeId":"p1","subjectRef":null,"dueAt":1799830800000,"decisions":{"items":[],"truncated":true}}]}
        """)
        var group = Knowledge.Work(tier: "soon", reason: "change", readiness: "derivation")
        let page = try await debug.pendingWork(group, cursor: nil)
        XCTAssertNil(page.items[0].subjectRef)
        XCTAssertTrue(page.items[0].decisions.truncated)
        XCTAssertEqual(path, "/admin/brain/knowledge/pending-work")
        XCTAssertEqual(query("readiness"), "derivation")
        group.readiness = nil
        session.respond(#"{"items":[]}"#)
        _ = try await debug.pendingWork(group, cursor: nil)
        XCTAssertNil(query("readiness"))
    }

    func testTheBacklogIsReadFromTheLastCountOrTakenAgain() async throws {
        session.respond(#"{"pending":true}"#)
        let none = try await debug.bootstrapBacklog(cachedOnly: true)
        XCTAssertTrue(none.pending)
        XCTAssertNil(none.remaining)
        XCTAssertEqual(query("cached"), "1")
        session.respond(#"{"pending":false,"remaining":12}"#)
        let count = try await debug.bootstrapBacklog(cachedOnly: false)
        XCTAssertEqual(count.remaining, 12)
        XCTAssertNil(query("cached"))
    }

    func testTheLibraryNarrowsByStatus() async throws {
        session.respond(#"{"items":[{"id":"retired-loop:l9","libraryType":"retired-loop","validity":null}],"pageInfo":{}}"#)
        let page = try await debug.knowledge(kind: "loop", status: "retired", cursor: nil)
        XCTAssertEqual(page.items[0].validity, "")
        XCTAssertEqual(query("status"), "retired")
        session.respond(#"{"id":"retired-loop:l9"}"#)
        _ = try await debug.retiredTask(id: "retired-loop:l9")
        XCTAssertEqual(path, "/admin/brain/knowledge/library/retired-loop%3Al9")
    }

    func testBehavioralNotesReadAsTheTextTheyAre() async throws {
        session.respond(#"{"content":"- Keep it short"}"#)
        let notes = try await debug.brainNotes()
        XCTAssertEqual(notes.content, "- Keep it short")
        XCTAssertEqual(path, "/admin/brain/notes")
    }

    func testAnAddressReadsAsEveryDocumentCapturedFromIt() async throws {
        session.respond(#"{"matches":{"https://example.com/a":["d1","d2","d1"]}}"#)
        let ids = try await debug.documentIds(url: "https://example.com/a")
        XCTAssertEqual(ids, ["d1", "d2"])
        XCTAssertEqual(session.lastBody as? [String: [String]], ["urls": ["https://example.com/a"]])
    }

    func testARouteTheGatewayLacksIsNotFoundAndAnotherShapeIsADecodingFailure() async {
        session.respond(status: 404, #"{"error":"not found"}"#)
        do {
            _ = try await debug.watchReport()
            XCTFail("a missing route must fail")
        } catch {
            XCTAssertEqual(error as? GatewayClient.Error, .notFound)
        }
        session.respond("[]")
        do {
            _ = try await debug.brainPulse()
            XCTFail("another shape must fail")
        } catch {
            guard case .decoding = error as? GatewayClient.Error else { return XCTFail("\(error)") }
        }
    }
}
