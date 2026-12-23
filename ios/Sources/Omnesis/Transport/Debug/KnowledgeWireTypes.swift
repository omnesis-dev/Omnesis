// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The pages the Brain keeps about the owner's life, and the work of keeping them current.
enum Knowledge {
    /// A page of the library. Its `canonicalFields` differ by kind, so they are read by name.
    struct Item: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        @Tolerant var kind = ""
        @Tolerant var libraryType = ""
        @Tolerant var title = ""
        @Tolerant var plainText = ""
        var updatedAt: WireInstant?
        @Tolerant var validity = ""
        var canonicalFields: JSONValue?
    }

    struct Claim: Decodable, Equatable, Sendable {
        @Tolerant var text = ""
        @Tolerant var verification = ""
    }

    struct Node: Decodable, Equatable, Sendable {
        let id: String
        @Tolerant var kind = ""
        @Tolerant var title = ""
        @Tolerant var markdown = ""
        @Tolerant var plainText = ""
        @Tolerant var validity = ""
        @Tolerant var claims: [Claim] = []
        var createdAt: WireInstant?
        var updatedAt: WireInstant?
    }

    struct NodeRef: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var id = ""
        @Tolerant var kind = ""
        var title: String?
    }

    struct Revision: Decodable, Equatable, Sendable {
        @Tolerant var revision = 0
        @Tolerant var plainText = ""
        var createdAt: WireInstant?
    }

    struct Work: Decodable, Hashable, Sendable {
        @Tolerant var status = ""
        @Tolerant var tier = ""
        @Tolerant var reason = ""
        @Tolerant var count = 0
        /// What the work waits for. Nil when it only waits for its time.
        var readiness: String?
        var nextDueAt: WireInstant?
    }

    struct Decisions: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var items: [Brain.Decision] = []
        @Tolerant var truncated = false
    }

    /// One input waiting to be put into a maintenance batch, with what was decided about it.
    struct Pending: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        @Tolerant var nodeId = ""
        var subjectRef: Brain.Subject?
        var dueAt: WireInstant?
        @Tolerant var decisions = Decisions()
    }

    struct Status: Decodable, Equatable, Sendable {
        @Tolerant var work: [Work] = []
    }

    struct Frontier: Decodable, Equatable, Sendable {
        @Tolerant var nodeId = ""
        @Tolerant var status = ""
    }

    struct Batch: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        var runId: String?
        @Tolerant var tier = ""
        @Tolerant var status = ""
        var createdAt: WireInstant?
        var finishedAt: WireInstant?
        @Tolerant var reasons: [String] = []
        @Tolerant var frontier: [Frontier] = []
        @Tolerant var decisions = Decisions()
    }
}

/// One reference between two pages, or between a page and what it cites.
struct KnowledgeConnection: Decodable, Equatable, Sendable, Identifiable {
    @Tolerant var referenceId = ""
    @Tolerant var direction = ""
    @Tolerant var relationship = ""
    @Tolerant var node = Knowledge.NodeRef()

    private enum CodingKeys: String, CodingKey {
        case referenceId = "id"
        case direction, relationship, node
    }

    /// The same reference can run both ways, so a direction is part of what makes one distinct.
    var id: String {
        "\(direction):\(referenceId)"
    }
}

/// The engine that runs the owner's watches, and what it holds and did for each.
enum WatchEngine {
    struct Stopped: Decodable, Equatable, Sendable, WireEmpty { @Tolerant var total = 0 }

    struct Liveness: Decodable, Equatable, Sendable, WireEmpty {
        var lastEvaluatedAt: WireInstant?
        @Tolerant var stalled = false
    }

    struct Health: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var active = 0
        @Tolerant var paused = 0
        @Tolerant var stopped = Stopped()
        @Tolerant var liveness = Liveness()
        /// Why the engine needs attention, in the gateway's words.
        var alarm: JSONValue?
    }

    struct Readiness: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var loadable = false
        var reason: String?
        @Tolerant var calls = 0
    }

    struct Compiles: Decodable, Equatable, Sendable, WireEmpty { @Tolerant var running = 0 }

    struct Deliveries: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var attempted = 0
        var dailyCap: Int?
    }

    struct Evaluation: Decodable, Equatable, Sendable, WireEmpty {
        @Tolerant var p50Ms = 0.0
        @Tolerant var p95Ms = 0.0
    }

    struct Report: Decodable, Equatable, Sendable {
        @Tolerant var journalHead = 0
        @Tolerant var journalEvents = 0
        @Tolerant var health = Health()
        @Tolerant var judge = Readiness()
        @Tolerant var decision = Readiness()
        @Tolerant var compiles = Compiles()
        @Tolerant var delivery = Deliveries()
        @Tolerant var evaluation = Evaluation()
    }

    struct Cursor: Decodable, Equatable, Sendable { var cursorSeq: Int? }

    /// A watch, with its definition when it was read on its own. The definition is read
    /// structurally: its steps, their types and their inputs.
    struct Watch: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        @Tolerant var name = ""
        var label: String?
        var request: String?
        @Tolerant var status = ""
        var note: String?
        @Tolerant var firings = 0
        var live: Cursor?
        var dsl: JSONValue?

        var title: String {
            label?.filled ?? name.filled ?? id
        }
    }

    struct Watches: Decodable, Equatable, Sendable {
        @Tolerant var watches: [Watch] = []
        @Tolerant var journalHead = 0
    }

    struct WatchAnswer: Decodable, Equatable, Sendable { let watch: Watch }

    struct Cell: Decodable, Equatable, Sendable {
        @Tolerant var instance = 0
        @Tolerant var keyLabel = ""
        @Tolerant var state = ""
        var deadlineAt: WireInstant?
        var lastFiredAt: WireInstant?
    }

    struct Held: Decodable, Equatable, Sendable {
        @Tolerant var id = ""
        @Tolerant var type = ""
        @Tolerant var instances: [Cell] = []
    }

    struct Timer: Decodable, Equatable, Sendable {
        @Tolerant var nodeId = ""
        @Tolerant var keyLabel = ""
        var dueAt: WireInstant?
        @Tolerant var overdue = false
    }

    struct Parked: Decodable, Equatable, Sendable {
        @Tolerant var nodeId = ""
        @Tolerant var docId = ""
        @Tolerant var seq = 0
        var at: WireInstant?
        var failure: String?
    }

    struct State: Decodable, Equatable, Sendable {
        @Tolerant var nodes: [Held] = []
        @Tolerant var timers: [Timer] = []
        @Tolerant var parked: [Parked] = []
    }

    struct Step: Decodable, Equatable, Sendable {
        @Tolerant var nodeId = ""
        @Tolerant var verdict = ""
        var detail: String?
        var failure: String?
    }

    struct Document: Decodable, Equatable, Sendable {
        @Tolerant var id = ""
        var title: String?
    }

    struct Delivery: Decodable, Equatable, Sendable { var error: String? }

    struct Firing: Decodable, Equatable, Sendable {
        @Tolerant var documents: [Document] = []
        var delivery: Delivery?
    }

    /// One event of the journal, and what each step of the watch made of it.
    struct Path: Decodable, Equatable, Sendable {
        @Tolerant var seq = 0
        var at: WireInstant?
        @Tolerant var outcome = ""
        @Tolerant var nodes: [Step] = []
        @Tolerant var firings: [Firing] = []
    }

    struct History: Decodable, Equatable, Sendable { @Tolerant var paths: [Path] = [] }

    struct Exchange: Decodable, Equatable, Sendable {
        @Tolerant var nodeId = ""
        @Tolerant var subject = ""
        @Tolerant var verdict = ""
        @Tolerant var prompt = ""
        @Tolerant var reply = ""
        @Tolerant var ms = 0.0
        var at: WireInstant?
    }

    struct Exchanges: Decodable, Equatable, Sendable { @Tolerant var exchanges: [Exchange] = [] }
}
