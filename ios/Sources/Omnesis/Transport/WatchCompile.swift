// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// A connected app's watch request before it is a watch: the request while it
// compiles, and the compiler's transcript as it happens.
//
// A request is compiled before anyone can approve it, and a compile can take
// a minute or more. Until it ends the request is neither an approval nor a
// watch, so these are the only reads that show it. Once it compiles it leaves
// the requests list and reappears as an approval waiting for the owner, or as
// a watch.

/// One agent's watch request that is not a watch yet, as
/// `GET /admin/watch/agents/requests` lists it.
public struct WatchAgentRequest: Decodable, Equatable, Sendable, Identifiable {
    /// The client's request id while it compiles; the compile run's id once it
    /// ended without a watch.
    public let id: String
    /// While compiling: the id the watch will keep, whose compile can be read
    /// live. Absent on a gateway that does not name it.
    public let watchId: String?
    /// `compiling`, `refused` or `failed`. A raw string, so a state a newer
    /// gateway knows about passes through rather than failing the decode.
    public let status: String
    /// What the agent asked for, in its words.
    public let condition: String
    /// The short name the agent gave it, when it gave one.
    public let label: String?
    public let externalAgent: PrivacyExternalAgent?
    /// Epoch milliseconds. Nil when the gateway does not say.
    public let startedAt: Int64?
    public let finishedAt: Int64?
    /// While the request waits for a free compile slot: how many requests
    /// wait ahead of it, 0 when it is next. Nil once its compile runs, and on
    /// a gateway that compiles every request at once.
    public let queuedAhead: Int?
    /// Why a request that ended without a watch did: the compiler's own
    /// reasons where it gave them, else the gateway's fixed sentence for each
    /// refusal. Empty while compiling, and for a compile that failed outright.
    public let whyNotCompiled: [String]

    public var isCompiling: Bool {
        status == "compiling"
    }

    /// Ended without a watch: refused, failed, or a state a newer gateway
    /// names that is not compiling.
    public var isNotCompiled: Bool {
        !isCompiling
    }

    public init(
        id: String,
        watchId: String? = nil,
        status: String,
        condition: String,
        label: String? = nil,
        externalAgent: PrivacyExternalAgent? = nil,
        startedAt: Int64?,
        finishedAt: Int64? = nil,
        queuedAhead: Int? = nil,
        whyNotCompiled: [String] = []
    ) {
        self.id = id
        self.watchId = watchId
        self.status = status
        self.condition = condition
        self.label = label
        self.externalAgent = externalAgent
        self.startedAt = startedAt
        self.finishedAt = finishedAt
        self.queuedAhead = queuedAhead
        self.whyNotCompiled = whyNotCompiled
    }

    private enum CodingKeys: String, CodingKey {
        case id, watchId, status, condition, label, externalAgent, startedAt, finishedAt, queuedAhead
        case reasons, refusals
    }

    private struct Refusal: Decodable {
        let sentence: String?
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        watchId = try? container.decodeIfPresent(String.self, forKey: .watchId)
        status = try container.decode(String.self, forKey: .status)
        condition = (try? container.decodeIfPresent(String.self, forKey: .condition)) ?? ""
        label = try? container.decodeIfPresent(String.self, forKey: .label)
        // An identity this build cannot read names the agent generically
        // rather than dropping the request.
        externalAgent = try? container.decodeIfPresent(PrivacyExternalAgent.self, forKey: .externalAgent)
        startedAt = try? container.decodeIfPresent(Int64.self, forKey: .startedAt)
        finishedAt = try? container.decodeIfPresent(Int64.self, forKey: .finishedAt)
        queuedAhead = try? container.decodeIfPresent(Int.self, forKey: .queuedAhead)
        let reasons = ((try? container.decodeIfPresent([String].self, forKey: .reasons)) ?? [])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        let refusals = ((try? container.decodeIfPresent([Refusal].self, forKey: .refusals)) ?? [])
            .compactMap { $0.sentence?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        whyNotCompiled = reasons.isEmpty ? refusals : reasons
    }
}

/// Why a request ended without a watch, in one paragraph.
func watchNotCompiledReason(_ reasons: [String]) -> String {
    reasons.isEmpty ? String(localized: "The compiler did not produce a watch.") : reasons.joined(separator: " ")
}

/// The line under a request that ended without a watch: who asked, and how
/// it ended.
func watchNotCompiledSubtitle(_ request: WatchAgentRequest) -> String {
    let agent = externalAgentNarrativeName(request.externalAgent)
    return request.status == "refused"
        ? String(localized: "\(agent)'s watch request could not be compiled")
        : String(localized: "\(agent)'s watch request failed to compile")
}

/// What a compiling request is called: its label, else the request as asked.
func watchRequestTitle(_ request: WatchAgentRequest) -> String {
    let label = request.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !label.isEmpty { return label }
    let condition = request.condition.trimmingCharacters(in: .whitespacesAndNewlines)
    return condition.isEmpty ? String(localized: "A watch request") : condition
}

/// The line under a compiling request: its place in the queue while it waits
/// for a compile slot, else how long it has been compiling. Nil when the
/// gateway says neither.
func watchCompilingDetail(_ request: WatchAgentRequest, now: Date) -> String? {
    if let ahead = request.queuedAhead {
        return ahead == 0
            ? String(localized: "Queued · next")
            : String(localized: "Queued · \(ahead) ahead")
    }
    guard let startedAt = request.startedAt else { return nil }
    let seconds = max(0, Int((now.timeIntervalSince1970 * 1000 - Double(startedAt)) / 1000))
    if seconds < 60 { return String(localized: "Compiling for \(seconds) s") }
    return String(localized: "Compiling for \(seconds / 60) min \(seconds % 60) s")
}

/// What the transcript says while a compile waits for a free slot.
func watchCompileQueuedLine(_ ahead: Int) -> String {
    ahead == 0
        ? String(localized: "Waiting for a free compile slot · next")
        : String(localized: "Waiting for a free compile slot · \(ahead) ahead")
}

/// One step of a compile, as the gateway's live transcript carries it.
public struct WatchCompileEntry: Decodable, Equatable, Sendable, Identifiable {
    /// Unique within a compile. A growing reply is re-sent under the same
    /// sequence with longer text.
    public let seq: Int
    /// When the entry began, epoch milliseconds.
    public let at: Int64?
    /// The agent event type, shown when `kind` is one this build does not know.
    public let type: String
    /// `request`, `feedback`, `reply`, `thinking`, `tool_call`,
    /// `tool_result` or `error`.
    public let kind: String
    /// A short display text.
    public let text: String

    public var id: Int {
        seq
    }

    public init(seq: Int, at: Int64? = nil, type: String = "", kind: String, text: String) {
        self.seq = seq
        self.at = at
        self.type = type
        self.kind = kind
        self.text = text
    }

    private enum CodingKeys: String, CodingKey {
        case seq, at, type, kind, text
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        seq = try container.decode(Int.self, forKey: .seq)
        at = try? container.decodeIfPresent(Int64.self, forKey: .at)
        type = (try? container.decodeIfPresent(String.self, forKey: .type)) ?? ""
        kind = (try? container.decodeIfPresent(String.self, forKey: .kind)) ?? ""
        text = (try? container.decodeIfPresent(String.self, forKey: .text)) ?? ""
    }
}

/// How a compile ended. Both fields are raw strings for the same reason as
/// the request's status.
public struct WatchCompileDone: Decodable, Equatable, Sendable {
    /// `compiled`, `refused`, `failed`, `timed_out`, `withdrawn` or `error`.
    public let outcome: String?
    /// The watch's status once it settled, when it became one.
    public let watchStatus: String?

    public var compiled: Bool {
        outcome == "compiled"
    }

    public init(outcome: String?, watchStatus: String? = nil) {
        self.outcome = outcome
        self.watchStatus = watchStatus
    }
}

/// `GET /admin/watch/watches/:id/compile` — the compile's transcript so far.
public struct WatchCompileDocument: Decodable, Equatable, Sendable {
    public let watchId: String
    /// `compiling` or `done`.
    public let state: String
    public let outcome: String?
    public let watchStatus: String?
    /// Whether earlier entries were dropped to keep the transcript bounded.
    public let truncated: Bool
    public let entries: [WatchCompileEntry]
    /// While the compile waits for a free slot: how many wait ahead of it.
    public let queuedAhead: Int?
    /// The `backend/model` that runs the compile, once it runs.
    public let model: String?

    /// How it ended, or nil while it is still compiling.
    public var done: WatchCompileDone? {
        state == "done" ? WatchCompileDone(outcome: outcome, watchStatus: watchStatus) : nil
    }

    public init(
        watchId: String,
        state: String,
        outcome: String? = nil,
        watchStatus: String? = nil,
        truncated: Bool = false,
        entries: [WatchCompileEntry],
        queuedAhead: Int? = nil,
        model: String? = nil
    ) {
        self.watchId = watchId
        self.state = state
        self.outcome = outcome
        self.watchStatus = watchStatus
        self.truncated = truncated
        self.entries = entries.sorted { $0.seq < $1.seq }
        self.queuedAhead = queuedAhead
        self.model = model
    }

    private enum CodingKeys: String, CodingKey {
        case watchId, state, outcome, watchStatus, truncated, entries, queuedAhead, model
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        watchId = (try? container.decodeIfPresent(String.self, forKey: .watchId)) ?? ""
        state = (try? container.decodeIfPresent(String.self, forKey: .state)) ?? "compiling"
        outcome = try? container.decodeIfPresent(String.self, forKey: .outcome)
        watchStatus = try? container.decodeIfPresent(String.self, forKey: .watchStatus)
        truncated = (try? container.decodeIfPresent(Bool.self, forKey: .truncated)) ?? false
        let decoded = (try? container.decodeIfPresent([WatchCompileEntry].self, forKey: .entries)) ?? []
        entries = decoded.sorted { $0.seq < $1.seq }
        queuedAhead = try? container.decodeIfPresent(Int.self, forKey: .queuedAhead)
        let model = try? container.decodeIfPresent(String.self, forKey: .model)
        self.model = model?.isEmpty == false ? model : nil
    }
}

/// A compile's transcript as the screen holds it.
struct WatchCompileTranscript: Equatable {
    /// How many entries are kept, as the gateway keeps them: the first (the
    /// request) and the newest after it.
    static let maxEntries = 400

    var entries: [WatchCompileEntry] = []
    var truncated = false
    var done: WatchCompileDone?
    /// How many compiles wait ahead of this one for a slot; nil once it runs.
    var queuedAhead: Int?
    /// The `backend/model` running it, when the gateway names it.
    var model: String?

    init(
        entries: [WatchCompileEntry] = [],
        truncated: Bool = false,
        done: WatchCompileDone? = nil,
        queuedAhead: Int? = nil,
        model: String? = nil
    ) {
        self.entries = entries
        self.truncated = truncated
        self.done = done
        self.queuedAhead = queuedAhead
        self.model = model
    }

    init(_ document: WatchCompileDocument) {
        self.init(
            entries: document.entries,
            truncated: document.truncated,
            done: document.done,
            queuedAhead: document.queuedAhead,
            model: document.model
        )
    }

    /// Takes a fresh read of the document without losing what the live feed
    /// brought since: its model and place in line, its end when it has one,
    /// and the entries this transcript lacks. An entry both have keeps the
    /// live one, which may have grown since the read.
    mutating func merge(_ read: WatchCompileTranscript) {
        model = read.model ?? model
        queuedAhead = read.queuedAhead
        truncated = truncated || read.truncated
        if done == nil { done = read.done }
        let held = Set(entries.map(\.seq))
        for entry in read.entries where !held.contains(entry.seq) {
            upsert(entry)
        }
    }

    /// Puts one entry in place: an entry replaces the one with its sequence
    /// rather than being appended twice. Past `maxEntries` the oldest after
    /// the first are dropped, and the transcript says so.
    mutating func upsert(_ entry: WatchCompileEntry) {
        if let index = entries.firstIndex(where: { $0.seq == entry.seq }) {
            entries[index] = entry
            return
        }
        entries.append(entry)
        if entries.count > 1, entries[entries.count - 2].seq > entry.seq {
            entries.sort { $0.seq < $1.seq }
        }
        if entries.count > Self.maxEntries {
            entries.remove(at: 1)
            truncated = true
        }
    }
}

/// One event of `GET /admin/watch/watches/:id/compile/events`.
enum WatchCompileEvent: Equatable {
    /// The transcript so far; always first.
    case snapshot(WatchCompileDocument)
    case entry(WatchCompileEntry)
    /// The compile's place in the queue moved; nil once it started.
    case queue(Int?)
    /// The compile ended; the stream closes after it.
    case done(WatchCompileDone)
}

/// Reads the compile event stream line by line. `beat` events, unknown events
/// and data this build cannot decode yield nothing.
struct WatchCompileEventParser {
    private var event = ""
    private var data = ""

    mutating func consume(line raw: String) -> WatchCompileEvent? {
        let line = raw.hasSuffix("\r") ? String(raw.dropLast()) : raw
        if line.isEmpty {
            defer {
                event = ""
                data = ""
            }
            guard let payload = data.data(using: .utf8), !data.isEmpty else { return nil }
            let decoder = JSONDecoder()
            switch event {
            case "snapshot":
                return (try? decoder.decode(WatchCompileDocument.self, from: payload)).map { .snapshot($0) }
            case "entry":
                return (try? decoder.decode(WatchCompileEntry.self, from: payload)).map { .entry($0) }
            case "queue":
                struct Queue: Decodable { let queuedAhead: Int? }
                guard let queue = try? decoder.decode(Queue.self, from: payload) else { return nil }
                return .queue(queue.queuedAhead)
            case "done":
                return .done((try? decoder.decode(WatchCompileDone.self, from: payload)) ?? WatchCompileDone(outcome: nil))
            default:
                return nil
            }
        }
        if line.hasPrefix("event:") {
            event = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
        } else if line.hasPrefix("data:") {
            if !data.isEmpty { data += "\n" }
            data += String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
        }
        return nil
    }
}

extension GatewayCapabilities {
    /// Whether this gateway serves a compile's transcript live
    /// (`watchCompileTranscript`). Without it a compiling request is shown
    /// from the request alone.
    public var supportsWatchCompileTranscript: Bool {
        watchCompileTranscript?.contains(1) ?? false
    }
}

extension WatchesClient {
    /// `GET /admin/watch/agents/requests` — agents' watch requests that are
    /// not a watch yet. A gateway without the route has none to show.
    public func listAgentRequests() async throws -> [WatchAgentRequest] {
        do {
            let (data, _) = try await dispatch(method: "GET", path: "/admin/watch/agents/requests")
            struct Wrap: Decodable { let requests: [WatchAgentRequest]? }
            return try decodeOrThrow(Wrap.self, from: data).requests ?? []
        } catch GatewayClient.Error.notFound {
            return []
        }
    }

    /// `GET /admin/watch/watches/:id/compile` — the transcript so far. 404
    /// (`notFound`) once the gateway holds nothing for the watch.
    public func fetchLiveCompile(watchId: String) async throws -> WatchCompileDocument {
        let path = "/admin/watch/watches/\(percentEncode(watchId))/compile"
        let (data, _) = try await dispatch(method: "GET", path: path)
        return try decodeOrThrow(WatchCompileDocument.self, from: data)
    }

    /// Follows a compile live until it ends. Throws when the stream cannot be
    /// opened or drops; the caller then re-reads the transcript instead.
    @MainActor
    func followCompile(watchId: String, onEvent: (WatchCompileEvent) -> Void) async throws {
        guard let streamingSession = gatewayStreamingSession(session) else {
            throw GatewayClient.Error.invalidResponse
        }
        guard let url = URL(
            string: "/admin/watch/watches/\(percentEncode(watchId))/compile/events",
            relativeTo: baseURL
        )?.absoluteURL else { throw GatewayClient.Error.invalidURL }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        request.timeoutInterval = 60
        let (bytes, response) = try await openGatewayEventStream(streamingSession, request: request)
        guard let http = response as? HTTPURLResponse else { throw GatewayClient.Error.invalidResponse }
        if http.statusCode == 404 { throw GatewayClient.Error.notFound }
        guard http.statusCode == 200 else {
            throw GatewayClient.Error.serverError(status: http.statusCode, body: "")
        }
        var parser = WatchCompileEventParser()
        var lineBytes: [UInt8] = []
        for try await byte in bytes {
            try Task.checkCancellation()
            guard byte == 10 else {
                lineBytes.append(byte)
                continue
            }
            let line = String(bytes: lineBytes, encoding: .utf8) ?? ""
            lineBytes.removeAll(keepingCapacity: true)
            guard let event = parser.consume(line: line) else { continue }
            onEvent(event)
            if case .done = event { return }
        }
    }
}

/// The concrete session a streaming read needs. A test double has none, and
/// a streaming read is then not attempted.
func gatewayStreamingSession(_ session: URLSessionLike) -> URLSession? {
    if let routed = session as? RouteHealingSession { return routed.session }
    if let owned = session as? GatewayOwnedSession { return owned.session }
    return session as? URLSession
}

/// Opens a server-sent event stream on the gateway, re-checking how the
/// gateway is reached once when it cannot be.
func openGatewayEventStream(
    _ session: URLSession,
    request: URLRequest
) async throws
    -> (URLSession.AsyncBytes, URLResponse) {
    do {
        return try await session.bytes(for: request)
    } catch let error as URLError where error.code == .cannotConnectToHost {
        guard let routing = session.delegate as? any GatewaySocketRouting,
              await routing.verifyRouting() else { throw error }
        return try await session.bytes(for: request)
    }
}
