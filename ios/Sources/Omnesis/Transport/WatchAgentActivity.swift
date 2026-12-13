// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// What connected agents did with watches, as `GET /admin/watch/agents/activity`
// reports it: their watch calls, what Omnesis delivered to them, and what
// became of a firing. Identifiers and outcomes only — no corpus content.
//
// The page decodes row by row: a row of a kind this build does not know, or
// one whose required fields are missing, is dropped rather than failing the
// whole page, so a newer gateway never empties the Audit screen.

/// The watch a row names, while it still exists.
public struct WatchActivityWatch: Decodable, Equatable, Sendable {
    public let watchId: String
    public let condition: String
    public let label: String?

    public init(watchId: String, condition: String, label: String? = nil) {
        self.watchId = watchId
        self.condition = condition
        self.label = label
    }

    private enum CodingKeys: String, CodingKey { case watchId, condition, label }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        watchId = try values.decode(String.self, forKey: .watchId)
        condition = (try? values.decodeIfPresent(String.self, forKey: .condition)) ?? ""
        label = try? values.decodeIfPresent(String.self, forKey: .label)
    }
}

/// The connection a row belongs to, named as the Answer audit names it.
public struct WatchActivityConnection: Decodable, Equatable, Sendable {
    public let grantId: String?
    public let externalAgent: PrivacyExternalAgent?

    public init(grantId: String? = nil, externalAgent: PrivacyExternalAgent?) {
        self.grantId = grantId
        self.externalAgent = externalAgent
    }

    private enum CodingKeys: String, CodingKey { case grantId, externalAgent }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        grantId = try? values.decodeIfPresent(String.self, forKey: .grantId)
        externalAgent = try? values.decodeIfPresent(PrivacyExternalAgent.self, forKey: .externalAgent)
    }
}

/// What an agent's watch call was about, as the access ledger recorded it.
public struct WatchActivityCallSubject: Decodable, Equatable, Sendable {
    public let watchId: String?
    public let allWatches: Bool?
    public let paused: Bool?
    public let instructionsChange: Bool?
    public let compiling: Bool?

    public init(
        watchId: String? = nil,
        allWatches: Bool? = nil,
        paused: Bool? = nil,
        instructionsChange: Bool? = nil,
        compiling: Bool? = nil
    ) {
        self.watchId = watchId
        self.allWatches = allWatches
        self.paused = paused
        self.instructionsChange = instructionsChange
        self.compiling = compiling
    }

    private enum CodingKeys: String, CodingKey { case watchId, allWatches, paused, instructionsChange, compiling }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        watchId = try? values.decodeIfPresent(String.self, forKey: .watchId)
        allWatches = try? values.decodeIfPresent(Bool.self, forKey: .allWatches)
        paused = try? values.decodeIfPresent(Bool.self, forKey: .paused)
        instructionsChange = try? values.decodeIfPresent(Bool.self, forKey: .instructionsChange)
        compiling = try? values.decodeIfPresent(Bool.self, forKey: .compiling)
    }
}

/// The firing a row is about, and the record its page is addressed by.
public struct WatchActivityFiring: Decodable, Equatable, Sendable {
    public let watchId: String?
    public let firingId: String
    public let subscriptionId: String?

    public init(watchId: String?, firingId: String, subscriptionId: String?) {
        self.watchId = watchId
        self.firingId = firingId
        self.subscriptionId = subscriptionId
    }

    private enum CodingKeys: String, CodingKey { case watchId, firingId, subscriptionId }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        firingId = try values.decode(String.self, forKey: .firingId)
        watchId = try? values.decodeIfPresent(String.self, forKey: .watchId)
        subscriptionId = try? values.decodeIfPresent(String.self, forKey: .subscriptionId)
    }
}

public enum WatchAgentActivityDetail: Equatable, Sendable {
    /// A watch tool or `events/*` method the agent called.
    case call(method: String, outcome: String, subject: WatchActivityCallSubject?, webhookHost: String?)
    /// Something Omnesis sent to the agent. `deliveryKind` is `event` for a
    /// firing and `terminated` when Omnesis ended the webhook; `channel` is
    /// `webhook`, or `stream` for an app's open session (nil from a gateway
    /// that delivered only to webhooks).
    case delivery(
        channel: String?,
        deliveryKind: String,
        status: String,
        attempts: Int,
        lastError: String?,
        webhookHost: String?,
        firing: WatchActivityFiring?
    )
    /// A watch fired and no webhook of the connection covered it.
    case unsent(firing: WatchActivityFiring)
    /// What became of a firing: `handled` (an agent asked Omnesis about it) or
    /// `followed_up` (no agent did, and the owner was told, for `reason`).
    case outcome(outcome: String, reason: String?, firing: WatchActivityFiring)
    /// The owner's decision on an agent's request to change a watch's
    /// instructions: `approved` or `kept`.
    case instructionDecision(decision: String)
}

public struct WatchAgentActivity: Equatable, Identifiable, Sendable {
    public let id: String
    public let at: Int64
    public let connection: WatchActivityConnection
    public let watch: WatchActivityWatch?
    public let detail: WatchAgentActivityDetail
    /// A retained activity row may outlive the watch and its display name.
    private let recordedWatchId: String?

    public init(
        id: String,
        at: Int64,
        connection: WatchActivityConnection,
        watch: WatchActivityWatch? = nil,
        detail: WatchAgentActivityDetail,
        recordedWatchId: String? = nil
    ) {
        self.id = id
        self.at = at
        self.connection = connection
        self.watch = watch
        self.detail = detail
        self.recordedWatchId = recordedWatchId
    }

    /// The kind as the wire names it, which with `id` keeps rows of different
    /// kinds apart.
    public var kind: String {
        switch detail {
        case .call: "call"
        case .delivery: "delivery"
        case .unsent: "unsent"
        case .outcome: "outcome"
        case .instructionDecision: "decision"
        }
    }

    /// The watch this row is about: the described one, else the id it named.
    public var watchId: String? {
        if let watch { return watch.watchId }
        if let recordedWatchId, !recordedWatchId.isEmpty { return recordedWatchId }
        switch detail {
        case .call(_, _, let subject, _): return subject?.watchId
        case .delivery(_, _, _, _, _, _, let firing): return firing?.watchId
        case .unsent(let firing), .outcome(_, _, let firing): return firing.watchId
        case .instructionDecision: return nil
        }
    }

    public var firing: WatchActivityFiring? {
        switch detail {
        case .delivery(_, _, _, _, _, _, let firing): firing
        case .unsent(let firing), .outcome(_, _, let firing): firing
        case .call, .instructionDecision: nil
        }
    }
}

/// One row as it arrives, before the page decides whether it can use it.
private struct WatchAgentActivityWire: Decodable {
    let id: String
    let at: Int64
    let kind: String
    let connection: WatchActivityConnection?
    let watch: WatchActivityWatch?
    let method: String?
    let outcome: String?
    let subject: WatchActivityCallSubject?
    let webhookHost: String?
    let channel: String?
    let deliveryKind: String?
    let status: String?
    let attempts: Int?
    let lastError: String?
    let watchId: String?
    let firingId: String?
    let subscriptionId: String?
    let reason: String?
    let decision: String?

    private enum CodingKeys: String, CodingKey {
        case id, at, kind, connection, watch, method, outcome, subject, webhookHost
        case channel, deliveryKind, status, attempts, lastError, watchId, firingId, subscriptionId, reason, decision
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        at = try values.decode(Int64.self, forKey: .at)
        kind = try values.decode(String.self, forKey: .kind)
        connection = try? values.decodeIfPresent(WatchActivityConnection.self, forKey: .connection)
        watch = try? values.decodeIfPresent(WatchActivityWatch.self, forKey: .watch)
        method = try? values.decodeIfPresent(String.self, forKey: .method)
        outcome = try? values.decodeIfPresent(String.self, forKey: .outcome)
        subject = try? values.decodeIfPresent(WatchActivityCallSubject.self, forKey: .subject)
        webhookHost = try? values.decodeIfPresent(String.self, forKey: .webhookHost)
        channel = try? values.decodeIfPresent(String.self, forKey: .channel)
        deliveryKind = try? values.decodeIfPresent(String.self, forKey: .deliveryKind)
        status = try? values.decodeIfPresent(String.self, forKey: .status)
        attempts = try? values.decodeIfPresent(Int.self, forKey: .attempts)
        lastError = try? values.decodeIfPresent(String.self, forKey: .lastError)
        watchId = try? values.decodeIfPresent(String.self, forKey: .watchId)
        firingId = try? values.decodeIfPresent(String.self, forKey: .firingId)
        subscriptionId = try? values.decodeIfPresent(String.self, forKey: .subscriptionId)
        reason = try? values.decodeIfPresent(String.self, forKey: .reason)
        decision = try? values.decodeIfPresent(String.self, forKey: .decision)
    }

    var activity: WatchAgentActivity? {
        guard let detail else { return nil }
        return WatchAgentActivity(
            id: id,
            at: at,
            connection: connection ?? WatchActivityConnection(externalAgent: nil),
            watch: watch,
            detail: detail,
            recordedWatchId: watch == nil && firing == nil ? watchId : nil
        )
    }

    private var firing: WatchActivityFiring? {
        firingId.map { WatchActivityFiring(watchId: watchId, firingId: $0, subscriptionId: subscriptionId) }
    }

    private var detail: WatchAgentActivityDetail? {
        switch kind {
        case "call":
            guard let method, let outcome else { return nil }
            return .call(method: method, outcome: outcome, subject: subject, webhookHost: webhookHost)
        case "delivery":
            guard let deliveryKind, let status else { return nil }
            return .delivery(
                channel: channel,
                deliveryKind: deliveryKind,
                status: status,
                attempts: attempts ?? 0,
                lastError: lastError,
                webhookHost: webhookHost,
                firing: firing
            )
        case "unsent":
            guard let firing else { return nil }
            return .unsent(firing: firing)
        case "outcome":
            guard let outcome, let firing else { return nil }
            return .outcome(outcome: outcome, reason: reason, firing: firing)
        case "decision":
            guard let decision else { return nil }
            return .instructionDecision(decision: decision)
        default:
            return nil
        }
    }
}

/// One page of the activity timeline.
public struct WatchAgentActivityPage: Decodable, Equatable, Sendable {
    public let items: [WatchAgentActivity]
    public let nextCursor: String?

    public init(items: [WatchAgentActivity], nextCursor: String? = nil) {
        self.items = items
        self.nextCursor = nextCursor
    }

    private struct PageInfo: Decodable {
        let hasMore: Bool?
        let nextCursor: String?
    }

    /// Decodes each row on its own so one it cannot read costs only that row.
    private struct LossyRow: Decodable {
        let value: WatchAgentActivity?

        init(from decoder: Decoder) throws {
            value = (try? WatchAgentActivityWire(from: decoder))?.activity
        }
    }

    private enum CodingKeys: String, CodingKey { case items, pageInfo }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        items = try values.decode([LossyRow].self, forKey: .items).compactMap(\.value)
        let info = try? values.decodeIfPresent(PageInfo.self, forKey: .pageInfo)
        nextCursor = info?.hasMore == false ? nil : info?.nextCursor
    }
}
