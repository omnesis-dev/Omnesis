// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// A source's own form for importing its full history once, from a file on the
// computer that runs it, and the import followed as it happens.

/// The form, as the source's descriptor declares it.
public struct HistoryImportSpec: Decodable, Equatable, Sendable {
    public struct Option: Decodable, Equatable, Sendable {
        public let value: String
        public let label: String
    }

    public struct Condition: Decodable, Equatable, Sendable {
        public let field: String
        public let equals: String
    }

    public struct Field: Decodable, Equatable, Sendable, Identifiable {
        public let key: String
        public let label: String
        /// `text`, `select`, `secret`, `directory` or `file`; any other reads
        /// as text.
        public let type: String
        public var required: Bool?
        public var help: String?
        public var options: [Option]?
        public var when: Condition?

        public var id: String {
            key
        }
    }

    public let label: String
    public var description: String?
    public let fields: [Field]

    /// The fields to show for `values`: those with no condition, and those
    /// whose condition holds.
    func visibleFields(_ values: [String: String]) -> [Field] {
        fields.filter { field in field.when.map { values[$0.field] == $0.equals } ?? true }
    }

    /// What the import is started with: the visible fields' values, trimmed,
    /// without the empty ones.
    func submission(_ values: [String: String]) -> [String: String] {
        visibleFields(values).reduce(into: [:]) { result, field in
            let value = values[field.key]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !value.isEmpty { result[field.key] = value }
        }
    }

    /// Whether every required field that shows has a value.
    func isComplete(_ values: [String: String]) -> Bool {
        let submission = submission(values)
        return visibleFields(values).allSatisfy { $0.required != true || submission[$0.key] != nil }
    }
}

/// The started import, and the device running it.
public struct HistoryImportStarted: Decodable, Equatable, Sendable {
    public let flowId: String
    public let deviceId: String?
}

public struct HistoryImportProgress: Equatable, Sendable {
    public var phase: String?
    public var processed: Int?
    public var total: Int?
    public var detail: String?

    /// How much is done, once the import knows how much there is.
    var fraction: Double? {
        guard let processed, let total, total > 0 else { return nil }
        return min(1, max(0, Double(processed) / Double(total)))
    }
}

public struct HistoryImportSummary: Equatable, Sendable {
    public let imported: Int
    public let merged: Int
    public let skipped: Int
}

/// One event of an import's feed.
enum HistoryImportEvent: Equatable, Sendable {
    case progress(HistoryImportProgress)
    case finished(HistoryImportSummary)
    /// The import ended without succeeding, with the gateway's reason.
    case failed(String?)

    private struct Payload: Decodable {
        let state: String?
        let type: String?
        let phase: String?
        let processed: Int?
        let total: Int?
        let detail: String?
        let ok: Bool?
        let imported: Int?
        let merged: Int?
        let skipped: Int?
        let errorMessage: String?
        let error: String?
    }

    /// Nil for a frame this build cannot read. `snapshot` is the import as it
    /// stands when the feed opens; `import` is what happens next.
    init?(_ frame: GatewayServerSentEvent) {
        guard let payload = frame.decode(Payload.self) else { return nil }
        let summary = HistoryImportSummary(
            imported: payload.imported ?? 0, merged: payload.merged ?? 0, skipped: payload.skipped ?? 0
        )
        let progress = HistoryImportProgress(
            phase: payload.phase, processed: payload.processed, total: payload.total, detail: payload.detail
        )
        switch (frame.event, payload.state, payload.type) {
        case ("snapshot", "completed", _): self = .finished(summary)
        case ("snapshot", "error", _): self = .failed(payload.errorMessage)
        case ("snapshot", _, _): self = .progress(progress)
        case ("import", _, "progress"): self = .progress(progress)
        case ("import", _, "complete"): self = payload.ok == true ? .finished(summary) : .failed(payload.error)
        default: return nil
        }
    }

    var ends: Bool {
        if case .progress = self { return false }
        return true
    }
}

/// Follows an import to its end across connections. The feed sends nothing
/// while a step takes its time and a phone loses connections, so a quiet or
/// broken one is opened again: each opening starts with the import as it
/// stands. Throws once the gateway no longer knows the import, or after five
/// connections in a row that brought nothing.
@MainActor
func followHistoryImportEvents(
    retryDelay: Duration = .seconds(2),
    open: @MainActor (_ onLine: (String) -> Bool) async throws -> Void,
    onEvent: @escaping @MainActor (HistoryImportEvent) -> Void
) async throws {
    var failures = 0
    while true {
        var ended = false
        var parser = GatewayServerSentEventParser()
        do {
            try await open { line in
                guard let frame = parser.consume(line: line), let event = HistoryImportEvent(frame) else { return true }
                failures = 0
                ended = event.ends
                onEvent(event)
                return !ended
            }
        } catch let error as URLError where error.code != .cancelled {
            failures += 1
            if failures > 5 { throw error }
        }
        if ended { return }
        try await Task.sleep(for: retryDelay)
    }
}

extension AdminClient {
    private func importPath(_ sourceId: String) -> String {
        "/admin/sources/\(percentEncode(sourceId))/import-history"
    }

    /// POST `/admin/sources/:id/import-history` — start the source's one-time
    /// import on the device that runs it.
    public func startHistoryImport(sourceId: String, values: [String: String]) async throws -> HistoryImportStarted {
        let (data, _) = try await dispatch(
            method: "POST", path: importPath(sourceId), body: encoder.encode(["values": values])
        )
        return try decodeOrThrow(HistoryImportStarted.self, from: data)
    }

    /// POST `/admin/sources/:id/import-history/cancel`.
    public func cancelHistoryImport(sourceId: String, flowId: String) async throws {
        _ = try await dispatch(
            method: "POST",
            path: "\(importPath(sourceId))/cancel?flowId=\(percentEncode(flowId))",
            body: Data("{}".utf8)
        )
    }

    /// GET `/admin/sources/:id/import-history/events`, until the import ends.
    @MainActor
    func followHistoryImport(
        sourceId: String,
        flowId: String,
        onEvent: @escaping @MainActor (HistoryImportEvent) -> Void
    ) async throws {
        let path = "\(importPath(sourceId))/events?flowId=\(percentEncode(flowId))"
        try await followHistoryImportEvents(open: { onLine in
            try await followGatewayEventStream(
                session: session, baseURL: baseURL, token: token, path: path, onLine: onLine
            )
        }, onEvent: onEvent)
    }
}
