// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// One watch as its own page reads it (`GET /admin/watch/watches/:id`), and the
// records the page's actions return. Every field but the ones a page cannot
// exist without is read leniently: a gateway that does not send one, or sends
// a shape this build does not know, costs the page that line and nothing else.

/// Where a watch's firings go now, as a connected app's watch reports it.
public struct WatchRoute: Decodable, Equatable, Sendable {
    /// `watch_hook`, `webhook`, `hook`, `stream`, `poll` or `none`.
    public let kind: String
    public let host: String?
    /// For a `watch_hook`: `signed` or `claude_task`.
    public let format: String?
    public let suspended: Bool
    /// For a `stream`: whether a session of the app is connected now.
    public let open: Bool

    public init(kind: String, host: String? = nil, format: String? = nil, suspended: Bool = false, open: Bool = false) {
        self.kind = kind
        self.host = host
        self.format = format
        self.suspended = suspended
        self.open = open
    }

    private enum CodingKeys: String, CodingKey { case kind, host, format, suspended, open }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        kind = try values.decode(String.self, forKey: .kind)
        host = values.lenient(String.self, forKey: .host)
        format = values.lenient(String.self, forKey: .format)
        suspended = values.lenient(Bool.self, forKey: .suspended) ?? false
        open = values.lenient(Bool.self, forKey: .open) ?? false
    }

    /// Whether `Send test` reaches something on this route.
    var isTestable: Bool {
        kind == "webhook" || kind == "hook"
    }
}

/// What became of one firing sent to a connected app.
public struct WatchDeliveryReceipt: Decodable, Equatable, Sendable {
    /// `sending`, `delivered`, `handled`, `gave_up`, `no_route` or `untracked`.
    public let state: String
    public let firingId: String?
    public let deliveredAt: Int64?
    public let handledAt: Int64?
    public let gaveUpAt: Int64?
    public let ownerToldAt: Int64?

    public init(
        state: String,
        firingId: String? = nil,
        deliveredAt: Int64? = nil,
        handledAt: Int64? = nil,
        gaveUpAt: Int64? = nil,
        ownerToldAt: Int64? = nil
    ) {
        self.state = state
        self.firingId = firingId
        self.deliveredAt = deliveredAt
        self.handledAt = handledAt
        self.gaveUpAt = gaveUpAt
        self.ownerToldAt = ownerToldAt
    }

    private enum CodingKeys: String, CodingKey { case state, firingId, deliveredAt, handledAt, gaveUpAt, ownerToldAt }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        state = try values.decode(String.self, forKey: .state)
        firingId = values.lenient(String.self, forKey: .firingId)
        deliveredAt = values.lenient(Int64.self, forKey: .deliveredAt)
        handledAt = values.lenient(Int64.self, forKey: .handledAt)
        gaveUpAt = values.lenient(Int64.self, forKey: .gaveUpAt)
        ownerToldAt = values.lenient(Int64.self, forKey: .ownerToldAt)
    }
}

/// How often a watch is expected to fire, judged on recent history.
public struct WatchFiringEstimate: Decodable, Equatable, Sendable {
    /// Nil when there is too little history to say.
    public let perDay: Double?
    /// `nominations` for a judged watch, whose rate is an upper bound.
    public let basis: String?
    public let incomplete: Bool
    public let shortWindow: Bool

    public init(perDay: Double?, basis: String? = nil, incomplete: Bool = false, shortWindow: Bool = false) {
        self.perDay = perDay
        self.basis = basis
        self.incomplete = incomplete
        self.shortWindow = shortWindow
    }

    private enum CodingKeys: String, CodingKey { case perDay, basis, unavailableRevisions, shortWindowDays }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        perDay = values.lenient(Double.self, forKey: .perDay)
        basis = values.lenient(String.self, forKey: .basis)
        incomplete = (values.lenient(Int.self, forKey: .unavailableRevisions) ?? 0) > 0
        shortWindow = values.lenient(Double.self, forKey: .shortWindowDays) != nil
    }
}

/// Where a connected app's watch delivers, and what became of its latest firings.
public struct WatchPageDelivery: Decodable, Equatable, Sendable {
    public let route: WatchRoute?
    public let lastConnectedAt: Int64?
    public let firings: [WatchDeliveryReceipt]
    public let firingEstimate: WatchFiringEstimate?
    /// The webhook or Claude task the watch has of its own, when it has one.
    public let hook: WatchHook?
    /// The connection that keeps the watch.
    public let grantId: String?

    public init(
        route: WatchRoute?,
        lastConnectedAt: Int64? = nil,
        firings: [WatchDeliveryReceipt] = [],
        firingEstimate: WatchFiringEstimate? = nil,
        hook: WatchHook? = nil,
        grantId: String? = nil
    ) {
        self.route = route
        self.lastConnectedAt = lastConnectedAt
        self.firings = firings
        self.firingEstimate = firingEstimate
        self.hook = hook
        self.grantId = grantId
    }

    private enum CodingKeys: String, CodingKey { case route, lastConnectedAt, firings, firingEstimate, hook, grantId }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        route = values.lenient(WatchRoute.self, forKey: .route)
        lastConnectedAt = values.lenient(Int64.self, forKey: .lastConnectedAt)
        firings = values.lenient([LenientElement<WatchDeliveryReceipt>].self, forKey: .firings)?.compactMap(\.value) ?? []
        firingEstimate = values.lenient(WatchFiringEstimate.self, forKey: .firingEstimate)
        hook = values.lenient(WatchHook.self, forKey: .hook)
        grantId = values.lenient(String.self, forKey: .grantId)
    }
}

/// Why a watch stopped when what it reads changed under it.
public struct WatchDrift: Decodable, Equatable, Sendable {
    public struct Entry: Decodable, Equatable, Sendable {
        public let label: String?
        public let target: String?
        public let field: String?
        public let kind: String?
        /// What the owner calls the thing that changed. Nil where it has no
        /// name, and from a gateway that only sends its own words.
        public let name: String?
        /// Document types the watch now also takes from a source, and those it
        /// no longer can.
        public let added: [String]
        public let removed: [String]

        public init(
            label: String? = nil,
            target: String? = nil,
            field: String? = nil,
            kind: String? = nil,
            name: String? = nil,
            added: [String] = [],
            removed: [String] = []
        ) {
            self.label = label
            self.target = target
            self.field = field
            self.kind = kind
            self.name = name
            self.added = added
            self.removed = removed
        }

        private enum CodingKeys: String, CodingKey { case label, target, field, kind, name, added, removed }

        public init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            label = values.lenient(String.self, forKey: .label)
            target = values.lenient(String.self, forKey: .target)
            field = values.lenient(String.self, forKey: .field)
            kind = values.lenient(String.self, forKey: .kind)
            name = values.lenient(String.self, forKey: .name)
            added = values.lenient([String].self, forKey: .added) ?? []
            removed = values.lenient([String].self, forKey: .removed) ?? []
        }

        /// The changed entry in the gateway's words, else by the names it carries.
        public var text: String {
            if let label, !label.isEmpty { return label }
            return [target, field].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: " · ")
        }
    }

    public struct Diagnostic: Decodable, Equatable, Sendable {
        public let message: String

        public init(message: String) {
            self.message = message
        }
    }

    /// Whether the watch could run as it is, so that it only needs its owner's
    /// OK. False when something it reads is gone.
    public let validates: Bool
    public let changedEntries: [Entry]
    public let diagnostics: [Diagnostic]

    public init(validates: Bool = true, changedEntries: [Entry] = [], diagnostics: [Diagnostic] = []) {
        self.validates = validates
        self.changedEntries = changedEntries
        self.diagnostics = diagnostics
    }

    private enum CodingKeys: String, CodingKey { case validates, changedEntries, diagnostics }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        validates = values.lenient(Bool.self, forKey: .validates) ?? true
        let entries = values.lenient([LenientElement<Entry>].self, forKey: .changedEntries) ?? []
        changedEntries = entries.compactMap(\.value).filter { !$0.text.isEmpty }
        diagnostics = values.lenient([LenientElement<Diagnostic>].self, forKey: .diagnostics)?.compactMap(\.value) ?? []
    }
}

/// Who decided the watch's request, and when.
public struct WatchApprovalRecord: Decodable, Equatable, Sendable {
    /// `pending`, `approved`, `denied` or `expired`.
    public let status: String
    /// `owner`, `policy` or `hook`. Nil while it waits, and where nobody is recorded.
    public let resolvedBy: String?
    public let createdAt: Date?
    public let resolvedAt: Date?

    public init(status: String, resolvedBy: String? = nil, createdAt: Date? = nil, resolvedAt: Date? = nil) {
        self.status = status
        self.resolvedBy = resolvedBy
        self.createdAt = createdAt
        self.resolvedAt = resolvedAt
    }

    private enum CodingKeys: String, CodingKey { case status, resolvedBy, createdAt, resolvedAt }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        status = try values.decode(String.self, forKey: .status)
        resolvedBy = values.lenient(String.self, forKey: .resolvedBy)
        createdAt = values.lenientInstant(forKey: .createdAt)
        resolvedAt = values.lenientInstant(forKey: .resolvedAt)
    }
}

/// What a watch's own definition says about it, for a reader rather than the runtime.
public struct WatchDefinition: Decodable, Equatable, Sendable {
    /// What the watch is for, in the words of whoever wrote it.
    public let request: String?
    /// Its short name.
    public let label: String?
    /// What a firing does: `omnesis-notify`, `agent-wake`, or nil for nothing.
    public let reaction: String?

    public init(request: String? = nil, label: String? = nil, reaction: String? = nil) {
        self.request = request
        self.label = label
        self.reaction = reaction
    }

    private enum CodingKeys: String, CodingKey { case watch }
    private enum WatchKeys: String, CodingKey { case request = "nl_query", delivery }
    private enum DeliveryKeys: String, CodingKey { case kind, label }

    public init(from decoder: Decoder) throws {
        let watch = try decoder.container(keyedBy: CodingKeys.self).nestedContainer(keyedBy: WatchKeys.self, forKey: .watch)
        let delivery = try? watch.nestedContainer(keyedBy: DeliveryKeys.self, forKey: .delivery)
        request = watch.lenient(String.self, forKey: .request)
        label = delivery?.lenient(String.self, forKey: .label)
        reaction = delivery?.lenient(String.self, forKey: .kind)
    }
}

/// The whole of one watch, for its page.
public struct WatchPage: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let status: String
    public let label: String?
    public let request: String?
    public let note: String?
    /// Epoch milliseconds or an ISO instant, whichever the gateway sends.
    public let addedAt: Date?
    /// Why Omnesis itself stopped it (`drifted`), when it did.
    public let stoppedCause: String?
    /// Who paused it: `owner` or `agent`. Nil while it runs, and on a gateway that does not say.
    public let pausedBy: String?
    public let compileRunId: String?
    public let disclosure: WatchDisclosure?
    /// The decision on the watch's request; nil for a watch the owner added.
    public let approval: WatchApprovalRecord?
    /// The connected app the watch belongs to.
    public let externalAgent: PrivacyExternalAgent?
    public let awaitingTaskConfirmation: Bool?
    public let delivery: WatchPageDelivery?
    public let drift: WatchDrift?
    public let definition: WatchDefinition?

    public init(
        id: String,
        name: String,
        status: String,
        label: String? = nil,
        request: String? = nil,
        note: String? = nil,
        addedAt: Date? = nil,
        stoppedCause: String? = nil,
        pausedBy: String? = nil,
        compileRunId: String? = nil,
        disclosure: WatchDisclosure? = nil,
        approval: WatchApprovalRecord? = nil,
        externalAgent: PrivacyExternalAgent? = nil,
        awaitingTaskConfirmation: Bool? = nil,
        delivery: WatchPageDelivery? = nil,
        drift: WatchDrift? = nil,
        definition: WatchDefinition? = nil
    ) {
        self.id = id
        self.name = name
        self.status = status
        self.label = label
        self.request = request
        self.note = note
        self.addedAt = addedAt
        self.stoppedCause = stoppedCause
        self.pausedBy = pausedBy
        self.compileRunId = compileRunId
        self.disclosure = disclosure
        self.approval = approval
        self.externalAgent = externalAgent
        self.awaitingTaskConfirmation = awaitingTaskConfirmation
        self.delivery = delivery
        self.drift = drift
        self.definition = definition
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, status, label, request, note, addedAt, stoppedCause, pausedBy, compileRunId
        case disclosure, awaitingTaskConfirmation, delivery, drift
        case definition = "dsl"
    }

    private enum DisclosureKeys: String, CodingKey { case approval, externalAgent }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = values.lenient(String.self, forKey: .id) ?? ""
        name = values.lenient(String.self, forKey: .name) ?? ""
        status = values.lenient(String.self, forKey: .status) ?? ""
        label = values.lenient(String.self, forKey: .label)
        request = values.lenient(String.self, forKey: .request)
        note = values.lenient(String.self, forKey: .note)
        addedAt = values.lenientInstant(forKey: .addedAt)
        stoppedCause = values.lenient(String.self, forKey: .stoppedCause)
        pausedBy = values.lenient(String.self, forKey: .pausedBy)
        compileRunId = values.lenient(String.self, forKey: .compileRunId)
        disclosure = values.lenient(WatchDisclosure.self, forKey: .disclosure)
        let record = try? values.nestedContainer(keyedBy: DisclosureKeys.self, forKey: .disclosure)
        approval = record?.lenient(WatchApprovalRecord.self, forKey: .approval)
        externalAgent = record?.lenient(PrivacyExternalAgent.self, forKey: .externalAgent)
        awaitingTaskConfirmation = values.lenient(Bool.self, forKey: .awaitingTaskConfirmation)
        delivery = values.lenient(WatchPageDelivery.self, forKey: .delivery)
        drift = values.lenient(WatchDrift.self, forKey: .drift)
        definition = values.lenient(WatchDefinition.self, forKey: .definition)
    }
}

extension KeyedDecodingContainer {
    /// An instant sent as epoch milliseconds or as ISO 8601 text; nil for anything else.
    func lenientInstant(forKey key: Key) -> Date? {
        if let millis = lenient(Double.self, forKey: key) { return Date(timeIntervalSince1970: millis / 1000) }
        return lenient(String.self, forKey: key).flatMap(watchInstructionsDate)
    }
}

/// The webhook or Claude task a watch's firings go to before any other route.
public struct WatchHook: Decodable, Equatable, Sendable {
    public let id: String
    /// `signed` or `claude_task`.
    public let format: String
    public let host: String?
    public let url: String?
    public let triggerId: String?
    public let askGrantId: String?
    public let suspended: Bool
    public let awaitingOwner: Bool
    public let lastDeliveryAt: Date?
    public let lastError: String?
    public let previousSecretSigning: Bool

    public init(
        id: String,
        format: String,
        host: String? = nil,
        url: String? = nil,
        triggerId: String? = nil,
        askGrantId: String? = nil,
        suspended: Bool = false,
        awaitingOwner: Bool = false,
        lastDeliveryAt: Date? = nil,
        lastError: String? = nil,
        previousSecretSigning: Bool = false
    ) {
        self.id = id
        self.format = format
        self.host = host
        self.url = url
        self.triggerId = triggerId
        self.askGrantId = askGrantId
        self.suspended = suspended
        self.awaitingOwner = awaitingOwner
        self.lastDeliveryAt = lastDeliveryAt
        self.lastError = lastError
        self.previousSecretSigning = previousSecretSigning
    }

    private enum CodingKeys: String, CodingKey {
        case id, format, host, url, triggerId, askGrantId, suspended, awaitingOwner, lastDeliveryAt, lastError
        case previousSecretSigning
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        format = try values.decode(String.self, forKey: .format)
        host = values.lenient(String.self, forKey: .host)
        url = values.lenient(String.self, forKey: .url)
        triggerId = values.lenient(String.self, forKey: .triggerId)
        askGrantId = values.lenient(String.self, forKey: .askGrantId)
        suspended = values.lenient(Bool.self, forKey: .suspended) ?? false
        awaitingOwner = values.lenient(Bool.self, forKey: .awaitingOwner) ?? false
        lastDeliveryAt = values.lenientInstant(forKey: .lastDeliveryAt)
        lastError = values.lenient(String.self, forKey: .lastError)
        previousSecretSigning = values.lenient(Bool.self, forKey: .previousSecretSigning) ?? false
    }
}

/// What the page needs to manage a watch's hook: the hook, when there is one,
/// and the connections that may ask Omnesis about a firing for a Claude task.
public struct WatchHookState: Decodable, Equatable, Sendable {
    public let hook: WatchHook?
    public let askConnections: [WatchAskConnection]

    public init(hook: WatchHook?, askConnections: [WatchAskConnection] = []) {
        self.hook = hook
        self.askConnections = askConnections
    }

    private enum CodingKeys: String, CodingKey { case hook, askConnections }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        hook = try values.decodeIfPresent(WatchHook.self, forKey: .hook)
        askConnections = values.lenient([WatchAskConnection].self, forKey: .askConnections) ?? []
    }
}

/// Where the owner sends a watch's firings.
public enum WatchHookDestination: Equatable, Sendable {
    /// A Standard Webhooks receiver; the gateway makes the signing secret.
    case signed(url: String)
    /// A Claude scheduled task, fired at its trigger address with its token.
    case claudeTask(url: String, token: String, askGrantId: String?)
}

/// A saved hook, with the signing secret when the gateway made one: it is
/// answered once and never again.
public struct WatchHookSaved: Decodable, Equatable, Sendable {
    public let hook: WatchHook
    public let secret: String?
}

/// What one test through the hook came back with.
public struct WatchHookTest: Decodable, Equatable, Sendable {
    public let delivered: Bool
    public let status: Int?
    public let failure: String?

    public init(delivered: Bool, status: Int? = nil, failure: String? = nil) {
        self.delivered = delivered
        self.status = status
        self.failure = failure
    }
}

/// What a test through the watch's route came back with.
public struct WatchRouteTest: Decodable, Equatable, Sendable {
    public struct Result: Decodable, Equatable, Sendable {
        public let host: String
        public let delivered: Bool
        public let failure: String?

        public init(host: String, delivered: Bool, failure: String? = nil) {
            self.host = host
            self.delivered = delivered
            self.failure = failure
        }
    }

    public let route: WatchRoute?
    public let results: [Result]

    public init(route: WatchRoute?, results: [Result]) {
        self.route = route
        self.results = results
    }

    private enum CodingKeys: String, CodingKey { case route, results }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        route = values.lenient(WatchRoute.self, forKey: .route)
        results = values.lenient([Result].self, forKey: .results) ?? []
    }
}

/// What re-stamping every stopped watch did.
public struct WatchRestampReport: Decodable, Equatable, Sendable {
    public struct Restamped: Decodable, Equatable, Sendable {
        public let id: String
        public let resumed: Bool
    }

    public struct Refused: Decodable, Equatable, Sendable {
        public let id: String
    }

    public let restamped: [Restamped]
    public let refused: [Refused]

    public init(restamped: [Restamped], refused: [Refused]) {
        self.restamped = restamped
        self.refused = refused
    }
}

private enum SubscriptionFiringConnectionKeys: String, CodingKey { case route, streamOpen, lastConnectedAt, connection }
private struct SubscriptionFiringConnectionName: Decodable { let externalAgent: PrivacyExternalAgent? }

/// One firing as the record that authorised it kept it: what it saw, where it
/// went, and what the agent asked Omnesis about it.
public struct SubscriptionFiringDetail: Decodable, Equatable, Sendable {
    public struct Outbox: Decodable, Equatable, Sendable {
        public let status: String
        public let attempts: Int?
        public let acceptedAt: Int64?
        public let lastError: String?
        public let localRunId: String?
    }

    /// A question the agent asked about this firing.
    public struct AnswerTask: Decodable, Equatable, Sendable, Identifiable {
        public let taskId: String
        public let conversationId: String?
        public let question: String?
        public let status: String
        public let createdAt: Int64?

        public var id: String {
            taskId
        }
    }

    /// A connected app's delivery, with the route it took.
    public struct Connection: Decodable, Equatable, Sendable {
        public let receipt: WatchDeliveryReceipt
        public let route: String?
        public let streamOpen: Bool
        public let lastConnectedAt: Int64?
        public let externalAgent: PrivacyExternalAgent?

        public init(from decoder: Decoder) throws {
            receipt = try WatchDeliveryReceipt(from: decoder)
            let values = try decoder.container(keyedBy: SubscriptionFiringConnectionKeys.self)
            route = values.lenient(String.self, forKey: .route)
            streamOpen = values.lenient(Bool.self, forKey: .streamOpen) ?? false
            lastConnectedAt = values.lenient(Int64.self, forKey: .lastConnectedAt)
            externalAgent = values.lenient(SubscriptionFiringConnectionName.self, forKey: .connection)?.externalAgent
        }
    }

    public let id: String
    public let subscriptionId: String?
    public let revision: Int?
    public let seq: Int?
    public let firedAt: Int64?
    public let createdAt: Int64?
    public let documents: [WatchFiringDocument]
    public let items: [WatchFiringItem]
    public let connection: Connection?
    public let outbox: Outbox?
    public let answerTasks: [AnswerTask]

    private enum CodingKeys: String, CodingKey {
        case id, subscriptionId, revision, seq, firedAt, createdAt, evidenceDocuments, items
        case connectionDelivery, delivery, answerTasks
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        subscriptionId = values.lenient(String.self, forKey: .subscriptionId)
        revision = values.lenient(Int.self, forKey: .revision)
        seq = values.lenient(Int.self, forKey: .seq)
        firedAt = values.lenient(Int64.self, forKey: .firedAt)
        createdAt = values.lenient(Int64.self, forKey: .createdAt)
        documents = values.lenient([LenientElement<WatchFiringDocument>].self, forKey: .evidenceDocuments)?
            .compactMap(\.value) ?? []
        items = values.lenient([LenientElement<WatchFiringItem>].self, forKey: .items)?.compactMap(\.value) ?? []
        connection = values.lenient(Connection.self, forKey: .connectionDelivery)
        outbox = values.lenient(Outbox.self, forKey: .delivery)
        answerTasks = values.lenient([LenientElement<AnswerTask>].self, forKey: .answerTasks)?.compactMap(\.value) ?? []
    }
}

/// One item a firing was about: a message of a chat, a turn of a transcript.
public struct WatchFiringItem: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let docId: String
    public let at: Date?
    public let author: String?
    public let excerpt: String?
    public let title: String?

    public init(
        id: String,
        docId: String,
        at: Date? = nil,
        author: String? = nil,
        excerpt: String? = nil,
        title: String? = nil
    ) {
        self.id = id
        self.docId = docId
        self.at = at
        self.author = author
        self.excerpt = excerpt
        self.title = title
    }

    private enum CodingKeys: String, CodingKey { case id, docId, at, author, excerpt, title }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        docId = try values.decode(String.self, forKey: .docId)
        at = values.lenientInstant(forKey: .at)
        author = values.lenient(String.self, forKey: .author)
        excerpt = values.lenient(String.self, forKey: .excerpt)
        title = values.lenient(String.self, forKey: .title)
    }
}
