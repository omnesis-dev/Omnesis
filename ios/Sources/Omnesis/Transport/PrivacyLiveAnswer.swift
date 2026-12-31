// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// An external agent's answer while Omnesis is still drafting it: the
// transcript of the running attempt, as the gateway holds it in memory.
//
// The gateway keeps this only while the turn runs. The moment the attempt's
// trace is stored on the exchange the live transcript is gone, so every read
// here can answer "nothing held" — for a turn that already ended, a gateway
// that restarted, or one that does not serve live transcripts at all. The
// exchange detail then shows what it always did and waits for the stored
// trace.

/// `GET /admin/privacy/answers/:taskId/live` — the running attempt so far.
/// Its messages have the shape of a stored attempt's, so both render through
/// the same tool cards.
public struct PrivacyLiveAnswerTranscript: Decodable, Equatable, Sendable {
    public var taskId: String
    /// `running` or `done`. A raw string, so a state a newer gateway names
    /// passes through rather than failing the decode.
    public var state: String
    /// Epoch milliseconds.
    public var startedAt: Int64
    public var finishedAt: Int64?
    /// Nil until the turn reaches its model.
    public var provider: String?
    public var model: String?
    public var messages: [PrivacyAgentTraceMessage]
    /// How many parts the gateway dropped to keep the transcript bounded.
    public var omittedParts: Int

    public init(
        taskId: String,
        state: String = "running",
        startedAt: Int64,
        finishedAt: Int64? = nil,
        provider: String? = nil,
        model: String? = nil,
        messages: [PrivacyAgentTraceMessage] = [],
        omittedParts: Int = 0
    ) {
        self.taskId = taskId
        self.state = state
        self.startedAt = startedAt
        self.finishedAt = finishedAt
        self.provider = provider
        self.model = model
        self.messages = messages
        self.omittedParts = omittedParts
    }

    private enum CodingKeys: String, CodingKey {
        case taskId, state, startedAt, finishedAt, provider, model, messages, omittedParts
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        taskId = (try? container.decodeIfPresent(String.self, forKey: .taskId)) ?? ""
        state = (try? container.decodeIfPresent(String.self, forKey: .state)) ?? "running"
        startedAt = (try? container.decodeIfPresent(Int64.self, forKey: .startedAt)) ?? 0
        finishedAt = try? container.decodeIfPresent(Int64.self, forKey: .finishedAt)
        provider = privacyLiveAnswerName(try? container.decodeIfPresent(String.self, forKey: .provider))
        model = privacyLiveAnswerName(try? container.decodeIfPresent(String.self, forKey: .model))
        messages = privacyLiveAnswerMessages(try? container.decodeIfPresent([JSONValue].self, forKey: .messages))
        omittedParts = (try? container.decodeIfPresent(Int.self, forKey: .omittedParts)) ?? 0
    }
}

/// A provider or model name, or nil when the gateway has none yet.
private func privacyLiveAnswerName(_ raw: String?) -> String? {
    let name = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return name.isEmpty ? nil : name
}

/// The messages of a live transcript. One this build cannot read is skipped
/// rather than costing the transcript.
private func privacyLiveAnswerMessages(_ raw: [JSONValue]?) -> [PrivacyAgentTraceMessage] {
    (raw ?? []).compactMap(PrivacyAgentTraceMessage.init(json:))
}

/// One event of `GET /admin/privacy/answers/:taskId/live/events`.
enum PrivacyLiveAnswerEvent: Equatable {
    /// The transcript so far; always first.
    case snapshot(PrivacyLiveAnswerTranscript)
    /// The turn reached its model.
    case begin(provider: String?, model: String?)
    /// Every message from index `from` onward is replaced by `messages`, so
    /// the list may grow or shrink.
    case messages(from: Int, messages: [PrivacyAgentTraceMessage], omittedParts: Int)
    /// The turn ended and its trace is stored on the exchange; the stream
    /// closes after it.
    case done(finishedAt: Int64?)
}

/// Reads the live answer event stream line by line. `beat` events, unknown
/// events and data this build cannot decode yield nothing.
struct PrivacyLiveAnswerEventParser {
    private var frames = GatewayServerSentEventParser()

    mutating func consume(line: String) -> PrivacyLiveAnswerEvent? {
        frames.consume(line: line).flatMap(Self.event)
    }

    private static func event(_ frame: GatewayServerSentEvent) -> PrivacyLiveAnswerEvent? {
        switch frame.event {
        case "snapshot":
            return frame.decode(PrivacyLiveAnswerTranscript.self).map { .snapshot($0) }
        case "begin":
            struct Begin: Decodable {
                let provider: String?
                let model: String?
            }
            return frame.decode(Begin.self).map {
                .begin(provider: privacyLiveAnswerName($0.provider), model: privacyLiveAnswerName($0.model))
            }
        case "messages":
            struct Messages: Decodable {
                let from: Int
                let messages: [JSONValue]
                let omittedParts: Int?
            }
            return frame.decode(Messages.self).map {
                .messages(
                    from: $0.from,
                    messages: privacyLiveAnswerMessages($0.messages),
                    omittedParts: $0.omittedParts ?? 0
                )
            }
        case "done":
            struct Done: Decodable { let finishedAt: Int64? }
            return .done(finishedAt: frame.decode(Done.self)?.finishedAt)
        default:
            return nil
        }
    }
}

/// The live transcript after one more event of its stream. An event that
/// arrives before any snapshot has nothing to change and is dropped.
func privacyLiveAnswerApplying(
    _ event: PrivacyLiveAnswerEvent,
    to current: PrivacyLiveAnswerTranscript?
)
    -> PrivacyLiveAnswerTranscript? {
    if case .snapshot(let transcript) = event { return transcript }
    guard var next = current else { return nil }
    switch event {
    case .snapshot:
        break
    case .begin(let provider, let model):
        next.provider = provider ?? next.provider
        next.model = model ?? next.model
    case .messages(let from, let messages, let omittedParts):
        let kept = min(max(from, 0), next.messages.count)
        next.messages = Array(next.messages.prefix(kept)) + messages
        next.omittedParts = omittedParts
    case .done(let finishedAt):
        next.state = "done"
        next.finishedAt = finishedAt ?? next.finishedAt
    }
    return next
}

/// What a follow of a live answer belongs to on the exchange's screen.
struct PrivacyLiveAnswerFollowKey: Equatable {
    /// Whether the answer is still being drafted.
    let running: Bool
    /// How many attempts the exchange has stored.
    let storedAttempts: Int
}

/// How following a live answer ended without an error.
public enum PrivacyLiveAnswerFollowEnd: Equatable {
    /// The turn ended: its trace is stored, and the exchange can be re-read.
    case finished
    /// The gateway holds no live transcript for the task, or is not taking
    /// another stream. Nothing live can be shown.
    case unavailable
    /// The gateway closed the stream without saying the turn ended.
    case closed
}

extension PrivacyClient {
    /// Follows an answer's running attempt until the turn ends, handing over
    /// the transcript as each event leaves it.
    @MainActor
    public func followLiveTranscript(
        taskId: String,
        onChange: (PrivacyLiveAnswerTranscript) -> Void
    ) async throws
        -> PrivacyLiveAnswerFollowEnd {
        var transcript: PrivacyLiveAnswerTranscript?
        return try await followLiveAnswer(taskId: taskId) { event in
            transcript = privacyLiveAnswerApplying(event, to: transcript)
            if let transcript { onChange(transcript) }
        }
    }

    /// Follows an answer's running attempt until the turn ends. Throws when
    /// the stream cannot be opened or drops.
    @MainActor
    func followLiveAnswer(
        taskId: String,
        onEvent: (PrivacyLiveAnswerEvent) -> Void
    ) async throws
        -> PrivacyLiveAnswerFollowEnd {
        var finished = false
        var parser = PrivacyLiveAnswerEventParser()
        do {
            try await followGatewayEventStream(
                session: session,
                baseURL: baseURL,
                token: token,
                path: "/admin/privacy/answers/\(percentEncode(taskId))/live/events"
            ) { line in
                guard let event = parser.consume(line: line) else { return true }
                onEvent(event)
                if case .done = event { finished = true }
                return !finished
            }
        } catch let error as GatewayClient.Error where privacyLiveAnswerIsUnavailable(error) {
            return .unavailable
        }
        return finished ? .finished : .closed
    }
}

/// Whether a refusal means there is nothing live to follow: no transcript
/// held for the task (404), or too many streams open already (503).
func privacyLiveAnswerIsUnavailable(_ error: GatewayClient.Error) -> Bool {
    switch error {
    case .notFound: true
    case .serverError(let status, _): status == 503
    default: false
    }
}
