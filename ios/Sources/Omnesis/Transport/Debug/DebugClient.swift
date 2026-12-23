// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension AdminClient {
    /// The gateway's diagnostics, for the Debug area.
    var debug: DebugClient {
        DebugClient(admin: self)
    }
}

/// Reads the gateway's diagnostics and takes the few owner actions offered
/// beside them. A gateway that lacks a feature, or has it switched off,
/// answers its routes with `GatewayClient.Error.notFound`.
struct DebugClient: Sendable {
    let admin: AdminClient

    private typealias Query = KeyValuePairs<String, String?>
    private static let pageLimit = "50"

    // MARK: - Health

    /// `GET /admin/doctor` — the checks the gateway runs on itself.
    func gatewayDoctor() async throws -> DoctorReport {
        try await read(["admin", "doctor"])
    }

    // MARK: - Calendar

    func calendarPage(
        from: Date,
        to: Date,
        timeZone: String,
        kinds: [String] = [],
        cursor: String? = nil
    ) async throws
        -> DatesFound.Page {
        try await read(["temporal", "window"], [
            "from": Self.epochMs(from),
            "to": Self.epochMs(to),
            "timeZone": timeZone,
            "kinds": kinds.isEmpty ? nil : kinds.joined(separator: ","),
            "statuses": "active,completed",
            "limit": "100",
            "cursor": cursor,
        ])
    }

    func calendarItem(id: String, timeZone: String) async throws -> DatesFound.Detail {
        try await read(["temporal", "items", id], ["timeZone": timeZone])
    }

    // MARK: - Databases

    /// Runs `sql`. The gateway accepts statements that read, and cancels one that takes too long.
    func query(_ store: DebugStore, sql: String) async throws -> Database.Result {
        try await post(store.sqlPath, ["sql": .string(sql)])
    }

    func catalog(_ store: DebugStore) async throws -> [Database.Table] {
        let catalog: Database.Catalog = try await read([store.rawValue, "catalog"])
        return catalog.tables
    }

    func table(_ store: DebugStore, name: String) async throws -> Database.TableDetail {
        try await read([store.rawValue, "catalog", name])
    }

    func tableActivity(_ store: DebugStore, name: String, days: Int = 14) async throws -> Database.TableActivity {
        try await read([store.rawValue, "activity", name], ["days": "\(days)"])
    }

    // MARK: - Activity

    func backgroundJobs() async throws -> [GatewayActivity.Job] {
        let answer: GatewayActivity.Jobs = try await read(["admin", "background-jobs"])
        return answer.jobs
    }

    func metrics(window: Int) async throws -> GatewayActivity.Metrics {
        try await read(["admin", "metrics"], ["window": "\(window)"])
    }

    func schedulerMetrics(window: Int) async throws -> GatewayActivity.Scheduler {
        try await read(["admin", "scheduler-metrics"], ["window": "\(window)"])
    }

    func processVitals(window: Int) async throws -> ProcessVitals {
        try await read(["admin", "process-vitals"], ["window": "\(window)"])
    }

    // MARK: - Brain

    func brainPulse() async throws -> Brain.Pulse {
        try await brain(["pulse"])
    }

    func brainRunKinds() async throws -> [Brain.RunKind] {
        let page: DebugListPage<Brain.RunKind> = try await brain(["run-kinds"])
        return page.items
    }

    func brainRuns(kind: String?, status: String?, cursor: String?) async throws -> DebugListPage<Brain.Run> {
        try await brain(["runs"], ["kind": kind, "status": status, "limit": Self.pageLimit, "cursor": cursor])
    }

    func brainRun(id: String) async throws -> Brain.RunDetail {
        try await brain(["runs", id])
    }

    func brainTranscript(fileName: String) async throws -> Brain.Transcript {
        let answer: Brain.TranscriptAnswer = try await brain(["transcripts", fileName])
        return answer.transcript
    }

    func brainObservations(state: String?, cursor: String?) async throws -> DebugListPage<Brain.Observation> {
        try await brain(["observations"], ["state": state, "limit": Self.pageLimit, "cursor": cursor])
    }

    func brainObservation(id: String) async throws -> Brain.ObservationDetail {
        try await brain(["observations", id])
    }

    /// The observations urgent enough that the gateway would have pushed them the same day.
    func wouldPush() async throws -> [Brain.WouldPush] {
        let page: DebugListPage<Brain.WouldPush> = try await brain(["observations", "would-push"])
        return page.items
    }

    /// The brief sent on `day`, written `2026-12-23`, or the latest one.
    func morningBrief(day: String?) async throws -> Brain.MorningBrief {
        try await brain(["morning-brief"], ["day": day])
    }

    func brainBudget() async throws -> BrainReport.Budget {
        try await brain(["budget"])
    }

    func brainSpend(days: Int) async throws -> [BrainReport.SpendRow] {
        let answer: BrainReport.Spend = try await read(["admin", "cognition", "spend"], ["days": "\(days)"])
        return answer.rows
    }

    func brainCalibration() async throws -> BrainReport.Calibration {
        try await read(["admin", "cognition", "calibration"])
    }

    /// What the agent has noted about how to work, as Markdown.
    func brainNotes() async throws -> BrainReport.Notes {
        try await brain(["notes"])
    }

    func bootstrap() async throws -> BrainReport.Bootstrap {
        try await brain(["bootstrap"])
    }

    /// With `cachedOnly` the last count is served as it is; without it the gateway counts again.
    func bootstrapTimeline(cachedOnly: Bool) async throws -> BrainReport.Timeline {
        try await brain(["bootstrap", "timeline"], ["cached": cachedOnly ? "1" : nil])
    }

    /// Like `bootstrapTimeline`, for the count of a gateway that `countsBacklog`.
    func bootstrapBacklog(cachedOnly: Bool) async throws -> BrainReport.Backlog {
        try await brain(["bootstrap", "backlog"], ["cached": cachedOnly ? "1" : nil])
    }

    /// Records the owner's decision to have their history read.
    func startBootstrap() async throws {
        _ = try await admin.dispatch(method: "POST", path: "/admin/brain/bootstrap/start", body: Data("{}".utf8))
    }

    /// Pauses or resumes reading the history (`brain.bootstrap.enabled`).
    func setBootstrapEnabled(_ enabled: Bool) async throws {
        let patch = ["brain": ["bootstrap": ["enabled": enabled]]]
        _ = try await admin.dispatch(method: "PATCH", path: "/admin/config", body: admin.encoder.encode(patch))
    }

    func brainInterest() async throws -> BrainReport.Interest {
        try await brain(["interest"], ["limit": "200"])
    }

    /// What the Brain would compare a suggestion about `text` with.
    func interestLookup(_ text: String) async throws -> BrainReport.Lookup {
        try await brain(["interest", "lookup"], ["text": text])
    }

    // MARK: - Knowledge

    func brainTask(id: String) async throws -> Brain.TaskDetail {
        try await brain(["loops", id], ["includeChildren": "0"])
    }

    func brainTaskObservations(id: String, cursor: String?) async throws -> DebugListPage<Brain.Observation> {
        try await brain(["loops", id, "observations"], ["cursor": cursor])
    }

    /// The runs waiting to look at this task again.
    func brainTaskScheduled(id: String, cursor: String?) async throws -> DebugListPage<Brain.Run> {
        try await brain(["loops", id, "scheduled"], ["cursor": cursor])
    }

    func brainTaskLedger(id: String, cursor: String?) async throws -> DebugListPage<Brain.LedgerEntry> {
        try await brain(["loops", id, "ledger"], ["cursor": cursor])
    }

    /// `status` narrows tasks and observations; the gateway refuses it for any other kind.
    func knowledge(kind: String?, status: String?, cursor: String?) async throws -> DebugListPage<Knowledge.Item> {
        try await brain(
            ["knowledge", "library"],
            ["kind": kind, "status": status, "limit": Self.pageLimit, "cursor": cursor]
        )
    }

    /// A task that was retired, by its id in the library.
    func retiredTask(id: String) async throws -> Knowledge.Item {
        try await brain(["knowledge", "library", id])
    }

    func knowledgeNode(id: String) async throws -> Knowledge.Node {
        try await brain(["knowledge", id])
    }

    func knowledgeConnections(id: String, cursor: String?) async throws -> DebugListPage<KnowledgeConnection> {
        try await brain(["knowledge", id, "connections"], ["cursor": cursor])
    }

    func knowledgeHistory(id: String) async throws -> [Knowledge.Revision] {
        let page: DebugListPage<Knowledge.Revision> = try await brain(["knowledge", id, "history"])
        return page.items
    }

    func knowledgeStatus() async throws -> Knowledge.Status {
        try await brain(["knowledge", "status"])
    }

    /// The work waiting in one group, as `Knowledge.Status` lists it.
    func pendingWork(_ group: Knowledge.Work, cursor: String?) async throws -> DebugListPage<Knowledge.Pending> {
        try await brain(
            ["knowledge", "pending-work"],
            ["tier": group.tier, "reason": group.reason, "readiness": group.readiness, "cursor": cursor]
        )
    }

    func knowledgeBatches(
        status: String,
        tier: String?,
        reason: String?,
        cursor: String?
    ) async throws
        -> DebugListPage<Knowledge.Batch> {
        try await brain(
            ["knowledge", "batches"],
            ["status": status, "tier": tier, "reason": reason, "limit": Self.pageLimit, "cursor": cursor]
        )
    }

    func knowledgeBatch(id: String) async throws -> Knowledge.Batch {
        try await brain(["knowledge", "batches", id])
    }

    func knowledgeDecisions(cursor: String?) async throws -> DebugListPage<Brain.Decision> {
        try await brain(["knowledge", "decisions"], ["limit": Self.pageLimit, "cursor": cursor])
    }

    func knowledgeDecision(id: String) async throws -> Brain.Decision {
        try await brain(["knowledge", "decisions", id])
    }

    // MARK: - Watch engine

    func watchReport() async throws -> WatchEngine.Report {
        try await read(["admin", "watch", "report"])
    }

    func watches() async throws -> WatchEngine.Watches {
        try await read(["admin", "watch", "watches"])
    }

    func watch(id: String) async throws -> WatchEngine.Watch {
        let answer: WatchEngine.WatchAnswer = try await read(["admin", "watch", "watches", id])
        return answer.watch
    }

    func watchState(id: String) async throws -> WatchEngine.State {
        try await read(["admin", "watch", "watches", id, "state"])
    }

    func watchHistory(id: String) async throws -> [WatchEngine.Path] {
        let answer: WatchEngine.History = try await read(["admin", "watch", "watches", id, "history"], ["limit": "50"])
        return answer.paths
    }

    func judgeExchanges(id: String) async throws -> [WatchEngine.Exchange] {
        let answer: WatchEngine.Exchanges = try await read(["admin", "watch", "watches", id, "judge-exchanges"])
        return answer.exchanges
    }

    // MARK: - Graph

    func documentGraph(id: String, depth: Int, fanout: Int) async throws -> ConnectionGraph {
        try await read(["documents", id, "graph"], ["depth": "\(depth)", "fanoutCap": "\(fanout)"])
    }

    /// The documents captured from `url`; several can share one address.
    func documentIds(url: String) async throws -> [String] {
        struct Matches: Decodable { let matches: [String: [String]]? }
        let answer: Matches = try await post(["documents", "by-url"], ["urls": .array([.string(url)])])
        var seen = Set<String>()
        return (answer.matches?[url] ?? answer.matches?.values.flatMap(\.self) ?? []).filter { seen.insert($0).inserted }
    }

    // MARK: - Requests

    private func brain<T: Decodable>(_ segments: [String], _ query: Query = [:]) async throws -> T {
        try await read(["admin", "brain"] + segments, query)
    }

    private func read<T: Decodable>(_ segments: [String], _ query: Query = [:]) async throws -> T {
        let pairs = query.compactMap { name, value in value.map { "\(name)=\(Self.encode($0))" } }
        let path = Self.path(segments) + (pairs.isEmpty ? "" : "?" + pairs.joined(separator: "&"))
        let (data, _) = try await admin.dispatch(method: "GET", path: path, body: nil, fresh: true)
        return try admin.decodeOrThrow(T.self, from: data)
    }

    private func post<T: Decodable>(_ segments: [String], _ body: [String: JSONValue]) async throws -> T {
        let (data, _) = try await admin.dispatch(
            method: "POST",
            path: Self.path(segments),
            body: admin.encoder.encode(body)
        )
        return try admin.decodeOrThrow(T.self, from: data)
    }

    private static func path(_ segments: [String]) -> String {
        segments.map { "/" + encode($0) }.joined()
    }

    /// Only unreserved characters stay as they are, so an id holding a slash or a plus arrives whole.
    private static func encode(_ value: String) -> String {
        let unreserved = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        return value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? value
    }

    private static func epochMs(_ date: Date) -> String {
        "\(Int((date.timeIntervalSince1970 * 1000).rounded()))"
    }
}
