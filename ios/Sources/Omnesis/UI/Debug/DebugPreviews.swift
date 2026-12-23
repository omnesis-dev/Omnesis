// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Every Debug screen over the invented answers of `DebugSamples`.
enum DebugPreview: String, CaseIterable {
    case hub, health, calendarWeek, calendarMonth, calendarEntry, sql, sqlRow, sqlHistory, data, table, jobs, performance
    case brain, brainUnsupported, brainUnreachable, runs, run, transcript, knowledge, page, observations, observation
    case tasks, task, retiredTask, pendingWork, backlog
    case maintenance, batch, decisions, history, spend, interest, calibration, notes, morningBrief, wouldPush, watches, watch, graphStart,
         graph

    @MainActor
    var screen: some View {
        NavigationStack { content }.environment(AppStore.preview())
    }

    @MainActor
    @ViewBuilder
    private var content: some View {
        switch self {
        case .hub: DebugHubView(previewSections: DebugSection.allCases)
        case .health:
            DebugHealthView(doctor: loaded("doctor"), fleet: loaded("fleet"), previewOwnerActions: true)
        case .calendarWeek: calendar(.week)
        case .calendarMonth: calendar(.month)
        case .calendarEntry:
            let entries: [DatesFound.Entry] = DebugSamples.read("calendar")
            CalendarEntrySheet(entry: entries[0], among: entries)
        case .sql:
            DebugSqlView(editor: SqlEditor(
                store: .sqlite,
                sql: "SELECT title, author, created_at FROM documents LIMIT 3",
                result: DebugSamples.read("sql")
            ))
        case .sqlRow:
            let result: Database.Result = DebugSamples.read("sql")
            RowSheet(number: 1, columns: result.columns, cells: result.rows[0])
        case .sqlHistory: SqlHistorySheet(editor: savedQueries)
        case .data: DebugDataView(tables: loaded("tables"))
        case .table:
            DebugTableView(database: .sqlite, name: "documents", table: loaded("table"), activity: loaded("tableActivity"))
        case .jobs:
            let answer: GatewayActivity.Jobs = DebugSamples.read("jobs")
            DebugActivityView(jobs: DebugLoader(answer.jobs.sortedForAttention, error: URLError(.notConnectedToInternet)))
        case .performance:
            DebugActivityView(tab: .performance, performance: DebugLoader(PerformanceReading(
                metrics: DebugSamples.read("metrics"),
                scheduler: DebugSamples.read("scheduler"),
                vitals: DebugSamples.read("vitals")
            )))
        case .watches: DebugWatchesView(report: loaded("watchReport"), watches: loaded("watches"))
        case .watch:
            DebugWatchView(
                id: "w1",
                watch: loaded("watch"),
                live: loaded("watchState"),
                history: loaded("watchHistory"),
                judge: loaded("judge")
            )
        case .graphStart:
            DebugGraphView(starts: DebugLoader([
                .person("p1", name: "Maya Reeves"),
                .document("d1", title: "Boat hire for the regatta", sourceId: "notes:local"),
            ]))
        case .graph:
            DebugConnectionsView(explorer: GraphExplorer(
                start: .document("d1", title: nil, sourceId: nil),
                graph: DebugSamples.read("graph")
            ))
        default: brain
        }
    }

    @MainActor
    @ViewBuilder
    private var brain: some View {
        let kinds: [Brain.RunKind] = DebugSamples.read("runKinds")
        switch self {
        case .brainUnsupported: BrainOverviewView(pulse: DebugLoader(error: GatewayClient.Error.notFound))
        case .brainUnreachable: BrainOverviewView(pulse: DebugLoader(error: URLError(.cannotConnectToHost)))
        case .runs:
            let pulse: Brain.Pulse = DebugSamples.read("pulse")
            BrainRunsView(runs: DebugPager(pulse.recentSettledRuns, nextCursor: "next"), kinds: kinds)
        case .run: BrainRunView(id: "r1", detail: loaded("run"), kinds: kinds)
        case .transcript: BrainTranscriptView(fileName: "r1", transcript: loaded("transcript"))
        case .knowledge: BrainKnowledgeView(items: DebugPager(DebugSamples.read("knowledge")))
        case .page:
            KnowledgePageView(
                id: "k1",
                page: loaded("page"),
                connections: DebugPager(DebugSamples.read("connections")),
                history: loaded("revisions")
            )
        case .observations: BrainObservationsView(items: DebugPager(DebugSamples.read("observations")))
        case .observation: BrainObservationView(id: "o1", detail: loaded("observation"))
        case .maintenance:
            BrainMaintenanceView(status: loaded("knowledgeStatus"), batches: DebugPager(DebugSamples.read("batches")))
        case .tasks, .task, .retiredTask, .pendingWork, .backlog: tasks
        case .batch:
            let batches: [Knowledge.Batch] = DebugSamples.read("batches")
            BrainBatchView(id: "b1", batch: DebugLoader(batches[0]))
        case .decisions:
            let run: Brain.RunDetail = DebugSamples.read("run")
            BrainDecisionsView(items: DebugPager(run.knowledgeDecisions))
        case .history:
            BrainHistoryView(status: loaded("bootstrap"), timeline: loaded("timeline"), previewOwnerActions: true)
        case .spend:
            BrainSpendView(spend: DebugLoader(SpendReading(rows: DebugSamples.read("spend"), budget: DebugSamples.read("budget"))))
        case .interest:
            BrainInterestView(interest: loaded("interest"), lookup: loaded("lookup"), previewOwnerActions: true)
        case .calibration: BrainCalibrationView(report: loaded("calibration"))
        case .morningBrief: BrainMorningBriefView(brief: loaded("morningBrief"))
        case .wouldPush: BrainWouldPushView(entries: loaded("wouldPush"))
        case .notes: BrainNotesView(notes: loaded("notes"))
        default: BrainOverviewView(pulse: loaded("pulse"), kinds: kinds)
        }
    }

    @MainActor
    @ViewBuilder
    private var tasks: some View {
        switch self {
        case .task:
            let observations: [Brain.Observation] = DebugSamples.read("observations")
            BrainTaskView(
                id: "l1",
                detail: loaded("brainTask"),
                page: loaded("page"),
                observations: DebugPager(Array(observations.prefix(1))),
                scheduled: DebugPager(DebugSamples.read("taskScheduled")),
                ledger: DebugPager(DebugSamples.read("taskLedger"), nextCursor: "next")
            )
        case .retiredTask: RetiredTaskView(id: "retired-loop:l9", task: loaded("retired"))
        case .pendingWork:
            let status: Knowledge.Status = DebugSamples.read("knowledgeStatus")
            PendingWorkView(group: status.work[0], items: DebugPager(DebugSamples.read("pendingWork")))
        case .backlog:
            BrainHistoryView(
                status: loaded("countingBootstrap"),
                timeline: loaded("timeline"),
                backlog: loaded("backlog"),
                previewOwnerActions: true
            )
        default: BrainKnowledgeView(items: DebugPager(DebugSamples.read("taskPages")), kind: "loop")
        }
    }

    @MainActor
    private func calendar(_ zoom: CalendarZoom) -> DebugCalendarView {
        let day = Date(timeIntervalSince1970: 1_799_841_600) // 13 January 2027, noon UTC
        return DebugCalendarView(
            zoom: zoom,
            anchor: day,
            loader: DebugLoader(CalendarWindow(entries: DebugSamples.read("calendar"), mentionsHidden: true)),
            now: { day }
        )
    }

    /// An editor whose queries are kept apart from the ones of the app itself.
    @MainActor
    private var savedQueries: SqlEditor {
        let suite = "debug-preview"
        let defaults = UserDefaults(suiteName: suite) ?? .standard
        defaults.removePersistentDomain(forName: suite)
        let books = QueryBooks(defaults: defaults)
        var book = QueryBook()
        book.save("SELECT title FROM documents WHERE title LIKE '%regatta%'", as: "Regatta")
        book.ran("SELECT count(*) FROM documents")
        books.write(book, for: .sqlite)
        return SqlEditor(store: .sqlite, books: books)
    }

    @MainActor
    private func loaded<T: Decodable>(_ name: String) -> DebugLoader<T> {
        DebugLoader(DebugSamples.read(name))
    }
}

#Preview("Debug") { DebugPreview.hub.screen }
#Preview("Health") { DebugPreview.health.screen }
#Preview("Calendar") { DebugPreview.calendarWeek.screen }
#Preview("SQL") { DebugPreview.sql.screen }
#Preview("Table") { DebugPreview.table.screen }
#Preview("Performance") { DebugPreview.performance.screen }
#Preview("Brain") { DebugPreview.brain.screen }
#Preview("Watch") { DebugPreview.watch.screen }
#Preview("Graph") { DebugPreview.graph.screen }
#endif
