// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The calendar of dates found in the owner's data, as `/temporal` serves it.
/// `origin`, `kind` and `precision` are kept as the gateway spells them.
enum DatesFound {
    struct Projection: Decodable, Equatable, Sendable {
        var sourceId: String?
        var documentId: String?
    }

    struct Mention: Decodable, Equatable, Sendable {
        var sourceId: String?
        var documentId: String?
        var text: String?
        /// The text named a date relative to the document's own, such as "next Tuesday".
        @Tolerant var relative = false
    }

    struct Annotation: Decodable, Equatable, Sendable {
        @Tolerant var documentIds: [String] = []
        @Tolerant var projectionIds: [String] = []
        var rationale: String?
        var confidence: Double?
    }

    struct Entry: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        @Tolerant var label = ""
        @Tolerant var origin = ""
        @Tolerant var kind = ""
        @Tolerant var precision = ""
        var start: WireInstant?
        var endExclusive: WireInstant?
        @Tolerant var allDay = false
        var projection: Projection?
        var mention: Mention?
        var annotation: Annotation?
    }

    struct HiddenMentions: Decodable, Equatable, Sendable { var unworthyHidden: Bool? }
    struct Coverage: Decodable, Equatable, Sendable { var mentions: HiddenMentions? }

    struct Page: Decodable, Equatable, Sendable {
        @Tolerant var items: [Entry] = []
        var coverage: Coverage?
        @Tolerant var truncated = false
        var nextCursor: String?
    }

    struct Evidence: Decodable, Equatable, Sendable {
        @Tolerant var documentId = ""
        var quote: String?
    }

    struct Detail: Decodable, Equatable, Sendable {
        let item: Entry
        @Tolerant var evidence: [Evidence] = []
    }
}

/// What the gateway is busy with, and how fast it answers.
enum GatewayActivity {
    struct Cadence: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var mode = ""
        var intervalMs: Double?
        var activeMs: Double?
        var idleMs: Double?
        var nominalIntervalMs: Double?
    }

    /// How far a job has got. Which fields are set depends on `kind`: a queue, a watermark or a scan.
    struct Progress: Decodable, Equatable, Sendable {
        @Tolerant var kind = ""
        var remaining: Int?
        var processedSinceBoot: Int?
        var oldestPendingMs: Double?
        var lagDocs: Int?
        /// A fraction from 0 to 1.
        var coverage: Double?
        var lastSweepCompletedAt: WireInstant?
    }

    struct JobError: Decodable, Equatable, Sendable {
        @Tolerant var message = ""
    }

    struct Observation: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var state = ""
        @Tolerant var inFlight = false
        var lastTickAt: WireInstant?
        var avgTickMs: Double?
        var p99TickMs: Double?
        var ticksLastHour: Int?
        var lastError: JobError?
        var progress: Progress?
    }

    struct Job: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        @Tolerant var displayName = ""
        @Tolerant var description = ""
        @Tolerant var cadence = Cadence()
        @Tolerant var observation = Observation()
    }

    struct Jobs: Decodable, Equatable, Sendable {
        @Tolerant var jobs: [Job] = []
    }

    struct Route: Decodable, Equatable, Sendable {
        @Tolerant var route = ""
        @Tolerant var callerKind = ""
        @Tolerant var count = 0
        @Tolerant var totalP50 = 0.0
        @Tolerant var totalP95 = 0.0
        @Tolerant var totalP99 = 0.0
        @Tolerant var errorCount = 0
    }

    struct QueueSample: Decodable, Equatable, Sendable {
        @Tolerant var depth = 0.0
    }

    struct WriterQueue: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var currentDepth = 0.0
        @Tolerant var peakDepth = 0.0
        @Tolerant var meanDepth = 0.0
        @Tolerant var samples: [QueueSample] = []
    }

    struct Metrics: Decodable, Equatable, Sendable {
        @Tolerant var routes: [Route] = []
        @Tolerant var writerQueue = WriterQueue()
    }

    struct UserSla: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var p50 = 0.0
        @Tolerant var p95 = 0.0
        @Tolerant var p99 = 0.0
        @Tolerant var violations = 0
        @Tolerant var count = 0
        @Tolerant var budgetMs = 0.0
    }

    struct ByPriority: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var user = 0.0
        @Tolerant var realtime = 0.0
        @Tolerant var background = 0.0

        var longest: Double {
            max(user, realtime, background)
        }

        var sum: Double {
            user + realtime + background
        }
    }

    struct Runner: Decodable, Equatable, Sendable {
        @Tolerant var runner = ""
        @Tolerant var utilization = 0.0
        @Tolerant var inFlight = 0.0
        @Tolerant var queueDepthByPriority = ByPriority()
        @Tolerant var queueAgeMaxByPriority = ByPriority()
    }

    struct TaskTiming: Decodable, Equatable, Sendable {
        @Tolerant var name = ""
        @Tolerant var count = 0
        @Tolerant var p99 = 0.0
    }

    struct Scheduler: Decodable, Equatable, Sendable {
        @Tolerant var userSla = UserSla()
        @Tolerant var perRunner: [Runner] = []
        @Tolerant var perTask: [TaskTiming] = []
    }
}

/// The gateway process itself: how responsive it is and what it uses.
struct ProcessVitals: Decodable, Equatable, Sendable {
    struct EventLoop: Decodable, Equatable, Sendable { @Tolerant var p99Ms = 0.0 }
    struct Cpu: Decodable, Equatable, Sendable { @Tolerant var totalPct = 0.0 }

    struct Memory: Decodable, Equatable, Sendable {
        @Tolerant var rssBytes = 0
        @Tolerant var heapUsedBytes = 0
        @Tolerant var heapTotalBytes = 0
    }

    struct Series<Sample: Decodable & Equatable & Sendable>: Decodable, Equatable, Sendable, WireEmpty {
        var current: Sample?
        @Tolerant var samples: [Sample] = []

        init() {}

        init(current: Sample?, samples: [Sample] = []) {
            self.current = current
            self.samples = samples
        }
    }

    struct GarbageCollection: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var windowCount = 0
        @Tolerant var windowTotalMs = 0.0
    }

    @Tolerant var eventLoop = Series<EventLoop>()
    @Tolerant var cpu = Series<Cpu>()
    @Tolerant var memory = Series<Memory>()
    @Tolerant var gc = GarbageCollection()
}

/// The database a query or a table belongs to.
enum DebugStore: String, CaseIterable, Hashable, Sendable {
    case sqlite, analytics

    var sqlPath: [String] {
        switch self {
        case .sqlite: ["sql"]
        case .analytics: ["analytics", "sql"]
        }
    }
}

/// The gateway's databases, as the SQL editor and the table browser read them.
enum Database {
    struct Result: Decodable, Equatable, Sendable {
        @Tolerant var columns: [String] = []
        @Tolerant var rows: [[JSONValue]] = []
        @Tolerant var rowCount = 0
        @Tolerant var timing = 0.0
        @Tolerant var truncated = false
        var rowCap: Int?
    }

    struct Column: Decodable, Equatable, Sendable {
        let name: String
        @Tolerant var type = ""
        var description: String?
    }

    struct Table: Decodable, Equatable, Sendable, Identifiable {
        let tableName: String
        var displayName: String?
        var description: String?
        var sourceId: String?
        var recordCount: Int?
        @Tolerant var columns: [Column] = []
        @Tolerant var primaryKey: [String] = []
        @Tolerant var exampleQueries: [String] = []
        var earliestDate: String?
        var latestDate: String?

        var id: String {
            tableName
        }
    }

    struct Catalog: Decodable, Equatable, Sendable {
        @Tolerant var tables: [Table] = []
    }

    struct TableDetail: Decodable, Equatable, Sendable {
        let catalog: Table
        @Tolerant var sampleColumns: [String] = []
        @Tolerant var sampleRows: [[JSONValue]] = []
    }

    struct ActivityPoint: Decodable, Equatable, Sendable {
        let day: String
        @Tolerant var count = 0
    }

    struct TableActivity: Decodable, Equatable, Sendable {
        @Tolerant var points: [ActivityPoint] = []
    }
}

/// The documents, people and rows around one document, with every connection between them.
struct ConnectionGraph: Decodable, Equatable, Sendable {
    struct Vertex: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        @Tolerant var kind = ""
        @Tolerant var depth = 0
        var documentId: String?
        var personId: String?
        var canonicalName: String?
        var title: String?
        var sourceId: String?
        var documentType: String?
    }

    struct Edge: Decodable, Hashable, Sendable {
        @Tolerant var from = ""
        @Tolerant var to = ""
        @Tolerant var type = ""
        @Tolerant var directed = false
    }

    @Tolerant var seeds: [String] = []
    @Tolerant var vertices: [Vertex] = []
    @Tolerant var edges: [Edge] = []
    @Tolerant var truncated = false
}
