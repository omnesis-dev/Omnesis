// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Every page of Debug, against a live gateway.
final class GatewayLiveE2EDebugTests: GatewayLiveE2ECase {
    private static let hour = 3600

    private var debug: DebugClient {
        admin.debug
    }

    /// Runs `body` with the Brain and Tasks on, and puts both back as they were.
    private func withBrain(_ body: () async throws -> Void) async throws {
        let before = try await admin.getLab().features.filter { ["brain", "tasks"].contains($0.id) }
        for feature in before {
            _ = try await admin.setLabFeature(feature.id, enabled: true)
        }
        let result: Result<Void, Error>
        do {
            try await body()
            result = .success(())
        } catch {
            result = .failure(error)
        }
        for feature in before {
            _ = try await admin.setLabFeature(feature.id, enabled: feature.enabled)
        }
        try result.get()
    }

    private var tasks: TasksClient {
        TasksClient(baseURL: baseURL, token: token, session: session)
    }

    private func createTask(_ title: String) async throws -> String {
        let data = try await tasks.dispatch(method: "POST", path: "/tasks", body: JSONEncoder().encode(["title": title]))
        return try XCTUnwrap(JSONDecoder().decode(TaskMutation.self, from: data).task).id
    }

    func testTheGatewayExaminesItself() async throws {
        let report = try await debug.gatewayDoctor()
        XCTAssertEqual(report.checks.first { $0.id == "gateway.reachable" }?.status, .pass)
        XCTAssertTrue(report.checks.allSatisfy { !$0.section.isEmpty && !$0.message.isEmpty })
        XCTAssertEqual(report.ok, report.summary.errors == 0)
    }

    func testTheCalendarShowsAndOpensDates() async throws {
        // The corpus sits in 2025; the gateway answers at most 400 days at a time.
        let from = Date(timeIntervalSince1970: 1_746_057_600)
        let to = from.addingTimeInterval(300 * 86400)
        let page = try await debug.calendarPage(from: from, to: to, timeZone: "Europe/Rome")
        let dated = page.items.filter { $0.origin == "projection" }
        XCTAssertFalse(dated.isEmpty)
        XCTAssertTrue(dated.allSatisfy { isComplete($0) && $0.projection?.documentId != nil && $0.projection?.sourceId != nil })
        let first = try XCTUnwrap(dated.first)
        let narrowed = try await debug.calendarPage(from: from, to: to, timeZone: "Europe/Rome", kinds: [first.kind])
        XCTAssertEqual(Set(narrowed.items.map(\.kind)), [first.kind])
        // A date a document's own fields carry has no page of its own; the entry already says everything.
        let projection = try await refusal { try await debug.calendarItem(id: first.id, timeZone: "Europe/Rome") }
        XCTAssertEqual(projection.status, 404)

        // The gateway leaves out the mentions it judged to be noise, so the first few may not open.
        let rows = try await debug.query(.sqlite, sql: "SELECT id FROM document_extracted_dates ORDER BY id LIMIT 30").rows
        var opened: DatesFound.Entry?
        for case .int(let number)? in rows.map(\.first) where opened == nil {
            let id = "dm_" + String(format: "%016lld", number)
            opened = try? await debug.calendarItem(id: id, timeZone: "Europe/Rome").item
        }
        let mention = try XCTUnwrap(opened)
        XCTAssertEqual(mention.origin, "mention")
        XCTAssertTrue(isComplete(mention))
        XCTAssertEqual(mention.mention?.text?.isEmpty, false)
    }

    private func isComplete(_ entry: DatesFound.Entry) -> Bool {
        guard let start = entry.start?.date, let end = entry.endExclusive?.date else { return false }
        return !entry.label.isEmpty && !entry.kind.isEmpty && start <= end
    }

    func testBothDatabasesAnswerReadsAndRefuseWrites() async throws {
        let documents = try await debug.query(.sqlite, sql: "SELECT id, title FROM documents LIMIT 2")
        XCTAssertEqual(documents.columns, ["id", "title"])
        XCTAssertEqual(documents.rows.count, 2)
        XCTAssertEqual(documents.rowCount, 2)
        let one = try await debug.query(.analytics, sql: "SELECT 1 AS one")
        XCTAssertEqual(one.rows, [[.int(1)]])
        let write = try await refusal { try await debug.query(.sqlite, sql: "DELETE FROM documents") }
        XCTAssertEqual(write.status, 400)

        for store in DebugStore.allCases {
            let table = try await required(debug.catalog(store).first { ($0.recordCount ?? 0) > 0 })
            XCTAssertFalse(table.columns.isEmpty || table.exampleQueries.isEmpty)
            let detail = try await debug.table(store, name: table.tableName)
            XCTAssertEqual(detail.catalog.tableName, table.tableName)
            XCTAssertEqual(detail.sampleRows.first?.count, detail.sampleColumns.count)
            _ = try await debug.tableActivity(store, name: table.tableName)
        }
        let activity = try await debug.tableActivity(.sqlite, name: "documents")
        XCTAssertTrue(activity.points.contains { $0.count >= 1 })
    }

    func testTheGatewayReportsItsWork() async throws {
        let jobs = try await debug.backgroundJobs()
        XCTAssertTrue(jobs.allSatisfy { !$0.displayName.isEmpty && !$0.cadence.mode.isEmpty && !$0.observation.state.isEmpty })
        XCTAssertTrue(jobs.contains { $0.observation.lastTickAt?.date != nil })
        let metrics = try await debug.metrics(window: Self.hour)
        XCTAssertTrue(metrics.routes.contains { !$0.route.isEmpty && $0.count >= 1 && $0.totalP95 > 0 })
        XCTAssertFalse(metrics.writerQueue.samples.isEmpty)
        let scheduler = try await debug.schedulerMetrics(window: Self.hour)
        XCTAssertGreaterThan(scheduler.userSla.budgetMs, 0)
        XCTAssertTrue(scheduler.perRunner.contains { $0.runner == "writer" })
        XCTAssertTrue(scheduler.perTask.contains { !$0.name.isEmpty && $0.count >= 1 })
        let vitals = try await debug.processVitals(window: Self.hour)
        XCTAssertGreaterThan(vitals.memory.current?.rssBytes ?? 0, 0)
        XCTAssertFalse(vitals.eventLoop.samples.isEmpty || vitals.cpu.samples.isEmpty)
    }

    func testADocumentIsConnectedToItsPeople() async throws {
        let jane = try await required(search.listPeople(query: "Jane Doe", limit: 1).first)
        let known = try await required(search.getPersonDocuments(id: jane.id).first)
        let graph = try await debug.documentGraph(id: known.id, depth: 2, fanout: 10)
        XCTAssertEqual(graph.seeds.count, 1)
        XCTAssertEqual(graph.vertices.first { $0.id == graph.seeds.first }?.title?.isEmpty, false)
        XCTAssertTrue(graph.vertices.contains { $0.personId != nil && $0.canonicalName?.isEmpty == false })
        XCTAssertTrue(graph.edges.allSatisfy { !$0.from.isEmpty && !$0.to.isEmpty && !$0.type.isEmpty })
        let row = try await debug.query(
            .sqlite,
            sql: "SELECT id, source_url FROM documents WHERE source_url LIKE 'https://%' LIMIT 1"
        ).rows.first
        guard case .string(let id) = row?.first, case .string(let url) = row?.last else { return XCTFail("\(String(describing: row))") }
        let matches = try await debug.documentIds(url: url)
        XCTAssertTrue(matches.contains(id))
        let nothing = try await debug.documentIds(url: "https://example.com/nowhere")
        XCTAssertTrue(nothing.isEmpty)
    }

    func testTheWatchEngineExplainsAWatch() async throws {
        let id = try XCTUnwrap(fixture.watchId)
        let report = try await debug.watchReport()
        XCTAssertGreaterThanOrEqual(report.health.active, 1)
        XCTAssertNotNil(report.health.liveness.lastEvaluatedAt?.date)
        let listed = try await debug.watches().watches.first { $0.id == id }
        XCTAssertEqual(listed?.name, "file-new-invoices")
        let watch = try await debug.watch(id: id)
        XCTAssertEqual(watch.id, id)
        XCTAssertNotNil(watch.dsl)
        let state = try await debug.watchState(id: id)
        XCTAssertEqual(state.nodes.first { $0.id == "mail" }?.type, "source.document_event")
        let forced = try await debug.watchHistory(id: id).first { $0.nodes.first?.nodeId == "mail" && $0.outcome == "fired" }
        XCTAssertEqual(forced?.firings.count, 1)
        let exchanges = try await debug.judgeExchanges(id: id)
        XCTAssertTrue(exchanges.isEmpty)
    }

    func testTheBrainShowsItsRuns() async throws {
        try await withBrain {
            let runs = try await eventually("a finished run") {
                try await debug.brainRuns(kind: nil, status: "completed", cursor: nil).items
            } until: { !$0.isEmpty }
            let kinds = try await debug.brainRunKinds()
            XCTAssertTrue(kinds.contains { $0.kind == runs.first?.kind && !$0.label.isEmpty })
            let pulse = try await debug.brainPulse()
            XCTAssertFalse(pulse.recentSettledRuns.isEmpty)
            let compile = try await required(debug.brainRuns(kind: "subscription_compile", status: nil, cursor: nil).items.first)
            let detail = try await debug.brainRun(id: compile.id)
            XCTAssertEqual(detail.run.kind, "subscription_compile")
            XCTAssertNotNil(detail.run.completedAt?.date)
            XCTAssertGreaterThan(detail.run.usage?.promptTokens ?? 0, 0)
            let fileName = try XCTUnwrap(detail.transcripts.first).fileName
            let transcript = try await debug.brainTranscript(fileName: fileName)
            XCTAssertFalse(transcript.prompt.isEmpty || transcript.finalText.isEmpty || transcript.events.isEmpty)
            XCTAssertEqual(transcript.outcome, "completed")
        }
    }

    func testTheBrainReportsItsSpending() async throws {
        try await withBrain {
            let budget = try await debug.brainBudget()
            let spend = try await debug.brainSpend(days: 14)
            // The budget counts today alone, and midnight may have passed since the run.
            let today = Date().formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
            if spend.contains(where: { $0.day == today }) {
                XCTAssertGreaterThan(budget.usedTokens, 0)
            }
            XCTAssertTrue(spend.contains { $0.promptTokens > 0 && $0.mechanismLabel?.isEmpty == false })
            let calibration = try await debug.brainCalibration()
            XCTAssertTrue(calibration.families.allSatisfy { !$0.family.isEmpty && !$0.bins.isEmpty })
            _ = try await debug.brainNotes()
            // The scripted model observes nothing, so there is no brief either.
            let observations = try await debug.brainObservations(state: nil, cursor: nil)
            XCTAssertTrue(observations.items.isEmpty)
            let pushes = try await debug.wouldPush()
            XCTAssertTrue(pushes.isEmpty)
            let brief = try await debug.morningBrief(day: nil)
            XCTAssertNil(brief.sent)
            let missing = try await refusal { try await debug.brainObservation(id: "missing") }
            XCTAssertEqual(missing.status, 404)
        }
    }

    func testATaskHasABrainRecord() async throws {
        try await withBrain {
            let title = "Return the fictional projector"
            let id = try await createTask(title)
            let record = try await debug.brainTask(id: id).loop
            XCTAssertEqual(record.title, title)
            XCTAssertEqual(record.state, "open")
            let ledger = try await debug.brainTaskLedger(id: id, cursor: nil)
            XCTAssertEqual(ledger.items.map(\.note), ["Created"])
            let observations = try await debug.brainTaskObservations(id: id, cursor: nil)
            XCTAssertTrue(observations.items.isEmpty)
            let scheduled = try await debug.brainTaskScheduled(id: id, cursor: nil)
            XCTAssertTrue(scheduled.items.isEmpty)
            let interest = try await debug.brainInterest()
            XCTAssertTrue(interest.signals.contains { $0.text == title && $0.polarity == 1 })
            _ = try await debug.interestLookup("projector")

            let listed = try await eventually("the task's page") {
                try await debug.knowledge(kind: "loop", status: "open", cursor: nil).items.first { $0.id == id }
            } until: { $0 != nil }
            XCTAssertEqual(listed?.kind, "loop")
            let found = try await eventually("the task's node") { try? await debug.knowledgeNode(id: id) } until: { $0 != nil }
            let node = try XCTUnwrap(found)
            XCTAssertEqual(node.title, title)
            XCTAssertEqual(node.validity, "current")
            let history = try await debug.knowledgeHistory(id: id)
            XCTAssertTrue(history.contains { $0.revision >= 1 })
            _ = try await debug.knowledgeConnections(id: id, cursor: nil)
            _ = try await tasks.perform(.delete, on: id)
            let page = try await debug.knowledge(kind: "loop", status: "retired", cursor: nil)
            let retired = try XCTUnwrap(page.items.first { $0.title == title })
            XCTAssertEqual(retired.libraryType, "retired-loop")
            let kept = try await debug.retiredTask(id: retired.id)
            XCTAssertEqual(kept.title, title)
            let gone = try await refusal { try await debug.brainTask(id: id) }
            XCTAssertEqual(gone.status, 404)
        }
    }

    func testReadingTheHistoryIsStartedPausedAndResumed() async throws {
        try await withBrain {
            try await debug.startBootstrap()
            try await debug.setBootstrapEnabled(false)
            let paused = try await debug.bootstrap()
            XCTAssertNotEqual(paused.state, "running")
            try await debug.setBootstrapEnabled(true)
            let running = try await debug.bootstrap()
            XCTAssertEqual(running.state, "running")
            let counted = try await debug.bootstrapTimeline(cachedOnly: false)
            XCTAssertFalse(counted.months.isEmpty)
            XCTAssertTrue(counted.months.allSatisfy { $0.month.count == 7 })
            let cached = try await debug.bootstrapTimeline(cachedOnly: true)
            XCTAssertFalse(cached.pending)

            let status = try await eventually("work to wait") {
                try await debug.knowledgeStatus()
            } until: { $0.work.contains { $0.status == "pending" } }
            let group = try XCTUnwrap(status.work.first { $0.status == "pending" })
            let waiting = try await debug.pendingWork(group, cursor: nil)
            XCTAssertFalse(waiting.items.isEmpty)
            XCTAssertTrue(waiting.items.allSatisfy { !$0.nodeId.isEmpty })
            // The scripted model settles nothing, so the first batch may never form.
            for listed in try await debug.knowledgeBatches(status: "all", tier: nil, reason: nil, cursor: nil).items.prefix(1) {
                let batch = try await debug.knowledgeBatch(id: listed.id)
                XCTAssertFalse(batch.reasons.isEmpty || batch.frontier.isEmpty)
            }
            // No decision model is assigned, so nothing was judged.
            let decisions = try await debug.knowledgeDecisions(cursor: nil)
            XCTAssertTrue(decisions.items.isEmpty)
            let missing = try await refusal { try await debug.knowledgeDecision(id: "missing") }
            XCTAssertEqual(missing.status, 404)
        }
    }
}
