// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the Brain did, decided and knows, as `/admin/brain` serves it.
enum Brain {
    struct Counts: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var queuedRuns = 0
        @Tolerant var openLoops = 0
        @Tolerant var openObservations = 0
        @Tolerant var failedRuns24h = 0
    }

    /// Why a run started. Only the discriminator is named; the rest varies by trigger.
    struct Trigger: Decodable, Equatable, Sendable {
        @Tolerant var type = ""
    }

    struct Usage: Decodable, Equatable, Sendable {
        @Tolerant var promptTokens = 0
        @Tolerant var completionTokens = 0
        @Tolerant var toolCalls = 0
    }

    struct Run: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        @Tolerant var kind = ""
        @Tolerant var status = ""
        @Tolerant var running = false
        @Tolerant var attempts = 0
        var trigger: Trigger?
        var lastError: String?
        var enqueuedAt: WireInstant?
        /// When a scheduled run is due; `nextAttemptAt` says the same for a run being retried.
        var fireAt: WireInstant?
        var nextAttemptAt: WireInstant?
        var lastAttemptAt: WireInstant?
        var completedAt: WireInstant?
        var usage: Usage?
        var gateVerdict: String?
    }

    struct Pulse: Decodable, Equatable, Sendable {
        @Tolerant var counts = Counts()
        @Tolerant var runningRuns: [Run] = []
        @Tolerant var upcomingRuns: [Run] = []
        @Tolerant var recentSettledRuns: [Run] = []
    }

    struct RunKind: Decodable, Equatable, Sendable {
        let kind: String
        @Tolerant var label = ""
    }

    struct Subject: Decodable, Equatable, Sendable {
        var title: String?
    }

    struct DecisionInput: Decodable, Equatable, Sendable {
        var request: JSONValue?
        var response: JSONValue?
        var error: String?
    }

    /// One judgement of the decision model. The run ledger and the knowledge ledger share it: the
    /// first carries `verdict` and `request`, the second `recommendation` and `input`.
    struct Decision: Decodable, Equatable, Sendable, Identifiable {
        @Tolerant var id = ""
        @Tolerant var purpose = ""
        var verdict: String?
        var recommendation: String?
        var score: Double?
        var threshold: Double?
        var modelId: String?
        var runId: String?
        var inputTokens: Int?
        var createdAt: WireInstant?
        var subjectRef: Subject?
        var subjectDoc: Subject?
        var documentId: String?
        var error: String?
        var request: JSONValue?
        var response: JSONValue?
        var input: DecisionInput?

        var outcome: String? {
            verdict ?? recommendation
        }

        var title: String? {
            (subjectRef ?? subjectDoc)?.title?.filled
        }

        var judgedInput: JSONValue? {
            input?.request ?? request
        }

        var judgedOutput: JSONValue? {
            input?.response ?? response
        }
    }

    struct TranscriptRef: Decodable, Equatable, Sendable {
        let fileName: String
        var attempt: Int?
        var finishedAt: WireInstant?
    }

    struct RunDetail: Decodable, Equatable, Sendable {
        let run: Run
        @Tolerant var decisions: [Decision] = []
        @Tolerant var knowledgeDecisions: [Decision] = []
        @Tolerant var transcripts: [TranscriptRef] = []
    }

    struct Transcript: Decodable, Equatable, Sendable {
        @Tolerant var prompt = ""
        @Tolerant var events: [JSONValue] = []
        @Tolerant var finalText = ""
        @Tolerant var outcome = ""
        var errorMessage: String?
        /// A name from most gateways; read loosely because it can also be an object.
        var model: JSONValue?

        var modelName: String? {
            model?.text?.filled
        }
    }

    struct TranscriptAnswer: Decodable, Equatable, Sendable {
        let transcript: Transcript
    }

    struct Scores: Decodable, Equatable, Sendable {
        var consequence: Double?
        var timing: Double?
        var alreadyKnown: Double?
    }

    struct Observation: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        @Tolerant var state = ""
        var closeReason: String?
        @Tolerant var summary = ""
        var why: String?
        var relevantUntil: WireInstant?
        var scores: Scores?
        var createdAt: WireInstant?
    }

    struct RelatedTask: Decodable, Equatable, Sendable {
        @Tolerant var id = ""
        var title: String?
        var state: String?
    }

    struct WouldPush: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        @Tolerant var state = ""
        @Tolerant var summary = ""
        var wouldPushAt: WireInstant?
        var shippedAt: WireInstant?
        var relevantUntil: WireInstant?
    }

    struct SentBrief: Decodable, Equatable, Sendable {
        @Tolerant var day = ""
        var sentAt: WireInstant?
        var conversationId: String?
    }

    /// An observation in a brief. `observation` is nil once the gateway has removed it.
    struct BriefItem: Decodable, Equatable, Sendable {
        @Tolerant var rank = 0
        @Tolerant var observationId = ""
        var observation: Observation?
    }

    /// A morning brief: when it was sent, or nil while its items still wait.
    struct MorningBrief: Decodable, Equatable, Sendable {
        var sent: SentBrief?
        @Tolerant var items: [BriefItem] = []
    }

    struct ObservationDetail: Decodable, Equatable, Sendable {
        let observation: Observation
        @Tolerant var relatedLoops: [RelatedTask] = []
        @Tolerant var decisions: [Decision] = []
    }

    /// A person or a document a task names. `name` and `title` are nil for one the gateway could not tell.
    struct Reference: Decodable, Equatable, Sendable {
        @Tolerant var id = ""
        var name: String?
        var title: String?
    }

    /// A task as the Brain holds it. `deadline` keeps the shape the agent gave it.
    struct Task: Decodable, Equatable, Sendable {
        let id: String
        @Tolerant var state = ""
        @Tolerant var title = ""
        @Tolerant var description = ""
        var deadline: JSONValue?
        @Tolerant var createdByRun = ""
        @Tolerant var actors: [Reference] = []
        @Tolerant var involved: [Reference] = []
        @Tolerant var docs: [Reference] = []
        @Tolerant var blockedBy: [String] = []
        var confidence: Double?
        var importance: Double?
        var createdAt: WireInstant?
        var lastUpdate: WireInstant?
        var lastDecayCheck: WireInstant?
        @Tolerant var decayCheckCount = 0
    }

    struct Workflow: Decodable, Equatable, Sendable {
        @Tolerant var label = ""
    }

    /// The run that made something. `workflow` is nil for a run from before runs were recorded.
    struct Provenance: Decodable, Equatable, Sendable {
        var workflow: Workflow?
        var modelId: String?
    }

    struct TaskDetail: Decodable, Equatable, Sendable {
        let loop: Task
        var provenance: Provenance?
    }

    /// One change of a task, and the run that made it.
    struct LedgerEntry: Decodable, Equatable, Sendable, Identifiable {
        let seq: Int
        @Tolerant var runId = ""
        var at: WireInstant?
        @Tolerant var note = ""

        var id: Int {
            seq
        }
    }
}

/// What the Brain used, how far it has read, and what it learned about the owner's interests.
enum BrainReport {
    struct Breakdown: Decodable, Equatable, Sendable { var cacheHitRate: Double? }
    struct Exhausted: Decodable, Equatable, Sendable { var reason: String? }

    struct Budget: Decodable, Equatable, Sendable {
        @Tolerant var usedTokens = 0
        @Tolerant var usedRuns = 0
        var dailyTokens: Int?
        var dailyRuns: Int?
        var breakdown: Breakdown?
        var exhausted: Exhausted?
    }

    struct SpendRow: Decodable, Equatable, Sendable {
        @Tolerant var day = ""
        @Tolerant var mechanism = ""
        var mechanismLabel: String?
        @Tolerant var runs = 0
        @Tolerant var promptTokens = 0
        @Tolerant var completionTokens = 0
    }

    struct Spend: Decodable, Equatable, Sendable {
        @Tolerant var rows: [SpendRow] = []
    }

    struct Outage: Decodable, Equatable, Sendable { var lastError: String? }

    /// How reading the owner's history stands.
    struct Bootstrap: Decodable, Equatable, Sendable {
        @Tolerant var state = ""
        var reason: String?
        var providerOutage: Outage?
        var mode: String?
        var settings: BootstrapSettings?
        @Tolerant var totalEnqueued = 0

        /// The gateway counts a backlog apart from the months. One that organizes knowledge does not.
        var countsBacklog: Bool {
            mode != "knowledge"
        }
    }

    struct BootstrapSettings: Decodable, Equatable, Sendable {
        var maxRunsPerDay: Int?
        var maxRuns: Int?
    }

    /// How many documents are left to read. `pending` says that none has been counted yet.
    struct Backlog: Decodable, Equatable, Sendable {
        @Tolerant var pending = false
        var remaining: Int?
        @Tolerant var dateScanPending = 0
        @Tolerant var dateScanned = 0
        var computedAt: WireInstant?
        /// Until then the gateway answers with this same count.
        var staleAfter: WireInstant?
    }

    struct Phase: Decodable, Equatable, Sendable {
        @Tolerant var considered = 0
        @Tolerant var gated = 0
        @Tolerant var deferred = 0
        @Tolerant var failed = 0
        @Tolerant var pending = 0
    }

    /// One month of history: `interpretation` from a gateway that organizes knowledge, the flat
    /// counts from an older one.
    struct Month: Decodable, Equatable, Sendable {
        @Tolerant var month = ""
        var interpretation: Phase?
        @Tolerant var reviewed = 0
        @Tolerant var gated = 0
        @Tolerant var failed = 0
        @Tolerant var owed = 0
        @Tolerant var unscanned = 0

        /// Documents settled one way or another.
        var read: Int {
            interpretation.map { $0.considered + $0.gated } ?? (reviewed + gated)
        }

        var remaining: Int {
            interpretation.map { $0.pending + $0.deferred + $0.failed } ?? (owed + unscanned + failed)
        }

        var total: Int {
            read + remaining
        }
    }

    /// The month-by-month count. It is expensive, so `pending` says that none has been taken yet.
    struct Timeline: Decodable, Equatable, Sendable {
        @Tolerant var pending = false
        @Tolerant var months: [Month] = []
        var computedAt: WireInstant?

        var measured: Bool {
            !pending && computedAt != nil
        }
    }

    struct InterestCounts: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var positive = 0
        @Tolerant var negative = 0
    }

    struct Signal: Decodable, Equatable, Sendable {
        @Tolerant var polarity = 0
        @Tolerant var kind = ""
        @Tolerant var text = ""
        var note: String?
        var createdAt: WireInstant?
    }

    struct Withheld: Decodable, Equatable, Sendable {
        let seq: Int
        @Tolerant var title = ""
        var at: WireInstant?
        var note: String?
    }

    struct Interest: Decodable, Equatable, Sendable {
        @Tolerant var counts = InterestCounts()
        @Tolerant var signals: [Signal] = []
        @Tolerant var withheld: [Withheld] = []
        /// What the gateway decided about each suggestion it compared with these signals.
        @Tolerant var decisions: [Brain.Decision] = []
    }

    struct Example: Decodable, Equatable, Sendable {
        @Tolerant var text = ""
        var similarity: Double?
        /// `more` or `less`, on a statement.
        var direction: String?
    }

    struct Matches: Decodable, Equatable, Sendable {
        @Tolerant var positive: [Example] = []
        @Tolerant var negative: [Example] = []
        @Tolerant var statements: [Example] = []
    }

    struct Lookup: Decodable, Equatable, Sendable {
        var result: Matches?

        var interested: [Example] {
            (result?.positive ?? []) + (result?.statements ?? []).filter { $0.direction != "less" }
        }

        var notInterested: [Example] {
            (result?.negative ?? []) + (result?.statements ?? []).filter { $0.direction == "less" }
        }
    }

    struct Family: Decodable, Equatable, Sendable {
        @Tolerant var family = ""
        @Tolerant var total = 0
        @Tolerant var labeled = 0
        /// How far the stated confidence is from what turned out right, on average.
        var ece: Double?
        @Tolerant var bins: [CalibrationBin] = []
    }

    struct Notes: Decodable, Equatable, Sendable {
        @Tolerant var content = ""
    }

    struct Calibration: Decodable, Equatable, Sendable {
        @Tolerant var families: [Family] = []
    }
}

/// How often notes made with a confidence between `low` and `high` turned out right.
struct CalibrationBin: Decodable, Equatable, Sendable {
    @Tolerant var low = 0.0
    @Tolerant var high = 0.0
    @Tolerant var count = 0
    var meanConfidence: Double?
    var empiricalCorrectness: Double?
    var gap: Double?

    private enum CodingKeys: String, CodingKey {
        case low = "lo"
        case high = "hi"
        case count = "n"
        case meanConfidence, empiricalCorrectness, gap
    }
}
