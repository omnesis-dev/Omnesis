// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// The Audit screen's one chronology: Answer exchanges, Direct sessions, watch
// reviews and watch activity, each read from its own ledger and page, merged
// newest first. The rules match the portal's Audit timeline
// (`packages/gateway/portal/js/views/audit/timeline.js`), so both read the
// same history the same way.
//
// Free of SwiftUI so the merge, the filters and every sentence are testable
// in the sim-less logic lane.

/// What the kind selector narrows the timeline to.
public enum AuditTimelineKind: String, CaseIterable, Identifiable, Sendable {
    case all
    case answer
    case direct
    case watches

    public var id: String {
        rawValue
    }

    public var label: String {
        switch self {
        case .all: "All"
        case .answer: "Answers"
        case .direct: "Direct"
        case .watches: "Watches"
        }
    }
}

/// The ledger an entry was read from. Each pages on its own.
public enum AuditTimelineSource: String, CaseIterable, Sendable {
    case answer
    case direct
    case reviews
    case watches

    public var kind: AuditTimelineKind {
        switch self {
        case .answer: .answer
        case .direct: .direct
        case .reviews, .watches: .watches
        }
    }
}

public enum AuditTimelineValue: Equatable, Sendable {
    case answer(PrivacyExchangePresentation)
    case direct(DirectAuditSessionSummary)
    case review(PrivacySubscriptionApprovalSummary)
    case activity(WatchAgentActivity)
}

public struct AuditTimelineEntry: Identifiable, Equatable, Sendable {
    public let id: String
    public let source: AuditTimelineSource
    public let at: Int64
    /// The agent as the narrative names it, which the agent filter matches.
    public let agent: String
    public let value: AuditTimelineValue

    public var kind: AuditTimelineKind {
        source.kind
    }

    /// Answer and review ledgers page by when a request was made, not by when
    /// it was later resolved, so that is the instant they sort by here too.
    public static func answer(_ exchange: PrivacyExchangePresentation) -> AuditTimelineEntry {
        AuditTimelineEntry(
            id: "answer:\(exchange.taskId)",
            source: .answer,
            at: exchange.createdAt,
            agent: externalAgentNarrativeName(exchange.externalAgent),
            value: .answer(exchange)
        )
    }

    static func direct(_ session: DirectAuditSessionSummary) -> AuditTimelineEntry {
        AuditTimelineEntry(
            id: "direct:\(session.id)",
            source: .direct,
            at: session.lastEventAt > 0 ? session.lastEventAt : session.createdAt,
            agent: directAuditAgentName(session),
            value: .direct(session)
        )
    }

    static func review(_ approval: PrivacySubscriptionApprovalSummary) -> AuditTimelineEntry {
        AuditTimelineEntry(
            id: "review:\(approval.id)",
            source: .reviews,
            at: approval.createdAt,
            agent: externalAgentNarrativeName(approval.integration),
            value: .review(approval)
        )
    }

    static func activity(_ item: WatchAgentActivity) -> AuditTimelineEntry {
        AuditTimelineEntry(
            id: "watch:\(item.kind):\(item.id)",
            source: .watches,
            at: item.at,
            agent: externalAgentNarrativeName(item.connection.externalAgent),
            value: .activity(item)
        )
    }
}

// MARK: - Which watch activity is a row

/// Whether an activity row belongs on the timeline.
///
/// `get_watch_ticket` is the Claude plugin's own plumbing, not something the
/// agent did with a watch. A `handled` outcome is an agent asking Omnesis
/// about a firing, which the Answer ledger already shows as that exchange, so
/// it would be the same event twice. Both are dropped here as well as on the
/// gateway, so the timeline reads the same against a gateway that still
/// reports them.
func auditTimelineShowsActivity(_ item: WatchAgentActivity) -> Bool {
    switch item.detail {
    case .call(let method, _, _, _):
        method != "get_watch_ticket"
    case .outcome(let outcome, _, _):
        outcome != "handled"
    case .delivery, .unsent, .instructionDecision:
        true
    }
}

// MARK: - The merge

/// One ledger as loaded so far.
struct AuditTimelineStream: Equatable, Sendable {
    let source: AuditTimelineSource
    let entries: [AuditTimelineEntry]
    /// Another page can be requested.
    let hasMore: Bool
    /// Older rows exist beyond what is loaded, whether or not a page can fetch
    /// them (a Direct list stops at its limit).
    let partial: Bool
}

public struct AuditTimelineWindow: Equatable, Sendable {
    public let entries: [AuditTimelineEntry]
    /// Nothing at or before this instant is shown, because some partial
    /// ledger has not loaded that far back yet. `Int64.min` when every ledger
    /// is complete.
    public let boundary: Int64
    /// The ledgers whose next page would move the boundary back.
    public let next: [AuditTimelineSource]
}

/// Merges ledgers into one chronology that never claims an order it cannot
/// know: a ledger with older pages still unread could hold rows newer than
/// another ledger's loaded tail, so every row at or before the newest loaded
/// tail of a partial ledger is held back until that ledger has passed it.
/// Strict comparison keeps a timestamp tie on the held side.
func auditTimelineWindow(_ streams: [AuditTimelineStream]) -> AuditTimelineWindow {
    var boundary = Int64.min
    for stream in streams where stream.partial {
        guard let oldest = stream.entries.map(\.at).min() else {
            boundary = Int64.max
            continue
        }
        boundary = max(boundary, oldest)
    }
    let entries = streams
        .flatMap(\.entries)
        .filter { $0.at > boundary }
        .sorted { left, right in
            left.at != right.at ? left.at > right.at : left.id < right.id
        }
    let next = streams.filter { stream in
        guard stream.hasMore else { return false }
        guard let oldest = stream.entries.map(\.at).min() else { return true }
        return oldest >= boundary
    }
    return AuditTimelineWindow(entries: entries, boundary: boundary, next: next.map(\.source))
}

public struct AuditTimelineDay: Identifiable, Equatable, Sendable {
    public let id: String
    public let heading: String
    public var entries: [AuditTimelineEntry]
}

/// Groups entries into local calendar days, in the order they arrive.
public func auditTimelineDays(
    _ entries: [AuditTimelineEntry],
    now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
)
    -> [AuditTimelineDay] {
    var days: [AuditTimelineDay] = []
    for entry in entries {
        let key = entry.at > 0 ? privacyDayKey(entry.at) : "unknown"
        if days.last?.id == key {
            days[days.count - 1].entries.append(entry)
        } else {
            days.append(AuditTimelineDay(id: key, heading: privacyFeedDayHeading(entry.at, now: now), entries: [entry]))
        }
    }
    return days
}

/// Every agent the loaded entries name, for the agent filter.
public func auditTimelineAgents(_ entries: [AuditTimelineEntry]) -> [String] {
    Array(Set(entries.map(\.agent))).sorted()
}

/// A display name groups the filter only. Each timeline row keeps its own
/// caller identity even when another row with the same name has a logo.
struct AuditAgentChoice: Identifiable, Hashable, Sendable {
    let name: String
    let clientName: String?
    let deviceKind: String?

    var id: String {
        name
    }
}

private func auditAgentChoice(_ entry: AuditTimelineEntry) -> AuditAgentChoice {
    let caller: PrivacyExternalAgent?
    switch entry.value {
    case .answer(let exchange): caller = exchange.externalAgent
    case .review(let approval): caller = approval.integration
    case .activity(let item): caller = item.connection.externalAgent
    case .direct(let session):
        return AuditAgentChoice(name: entry.agent, clientName: session.clientName, deviceKind: nil)
    }
    return AuditAgentChoice(name: entry.agent, clientName: caller?.clientName, deviceKind: caller?.deviceKind)
}

func auditAgentChoices(_ entries: [AuditTimelineEntry]) -> [AuditAgentChoice] {
    var choices: [String: AuditAgentChoice] = [:]
    var branded = Set<String>()
    for entry in entries where !branded.contains(entry.agent) {
        let choice = auditAgentChoice(entry)
        if agentBrandMark(clientName: choice.clientName) != nil {
            branded.insert(choice.name)
            choices[choice.name] = choice
        } else if choices[choice.name] == nil {
            choices[choice.name] = choice
        }
    }
    return choices.values.sorted { $0.name < $1.name }
}

/// The runtime watch and its disclosure ledger can be named separately on older gateways.
public struct WatchAuditScope: Equatable, Sendable {
    let watchId: String
    let subscriptionId: String?
    let title: String

    func matches(_ entry: AuditTimelineEntry) -> Bool {
        func same(_ id: String?, _ record: String?) -> Bool {
            id == watchId || (record != nil && record == subscriptionId)
        }
        switch entry.value {
        case .answer(let exchange):
            return same(exchange.watchFiring?.watchId, exchange.watchFiring?.subscriptionId)
        case .review(let approval):
            return same(approval.watchId, approval.subscriptionId)
        case .activity(let activity):
            return same(activity.watchId, activity.firing?.subscriptionId)
        case .direct:
            return false
        }
    }
}

/// The narrowing the controls ask for, in the order the portal applies it.
public struct AuditTimelineFilter: Equatable, Sendable {
    public var kind: AuditTimelineKind
    /// Nil for every agent.
    public var agent: String?
    /// Applies only while the kind is Answers.
    public var outcome: PrivacyFeedFilter

    public init(kind: AuditTimelineKind = .all, agent: String? = nil, outcome: PrivacyFeedFilter = .all) {
        self.kind = kind
        self.agent = agent
        self.outcome = outcome
    }

    public func matches(_ entry: AuditTimelineEntry) -> Bool {
        if kind != .all, entry.kind != kind { return false }
        if let agent, entry.agent != agent { return false }
        if kind == .answer, case .answer(let exchange) = entry.value {
            return privacyFeedFilterMatches(outcome, exchange: exchange)
        }
        return true
    }
}

// MARK: - Status

/// A row's status, said quietly: a small mark in the tone's colour and a
/// muted label.
public struct AuditTimelineStatus: Equatable, Sendable {
    public let label: String
    public let tone: AuditTimelineTone
}

/// What a status mark is painted as.
public enum AuditTimelineTone: Equatable, Sendable {
    /// It went through: shared, delivered, approved.
    case done
    /// Something was held back or refused, by design.
    case kept
    /// It broke.
    case failed
    /// Waiting on the owner.
    case review
    /// Still in flight.
    case waiting
    /// Neither: withdrawn, expired, unknown.
    case neutral
}

func auditTimelineTone(_ tone: PrivacyTone) -> AuditTimelineTone {
    switch tone {
    case .released, .reduced: .done
    case .kept: .kept
    case .failed: .failed
    case .review: .review
    case .waiting: .waiting
    }
}

// MARK: - Watch reviews

/// How a watch request ended and who ended it, as the review's row says it.
public func watchReviewStatus(_ approval: PrivacySubscriptionApprovalSummary) -> AuditTimelineStatus {
    let decision = privacyWatchDecision(approval)
    switch decision {
    case .expired:
        return AuditTimelineStatus(label: "Expired without a decision", tone: .neutral)
    case .unknown:
        return AuditTimelineStatus(label: "Unknown", tone: .neutral)
    default:
        let display = privacyWatchDecisionDisplay(decision)
        return AuditTimelineStatus(label: display.label, tone: auditTimelineTone(display.tone))
    }
}

/// The review row's sentence: who asked, and whether for a new watch or a
/// change to one.
public func watchReviewSentence(_ approval: PrivacySubscriptionApprovalSummary) -> String {
    let action = approval.revision > 1 ? "asked to change a watch" : "asked for a watch"
    return "\(externalAgentNarrativeName(approval.integration)) \(action)"
}

/// What the watch would do, in the words Omnesis compiled from the request.
public func watchReviewSummary(_ approval: PrivacySubscriptionApprovalSummary) -> String {
    let summary = approval.interpretedCondition.summary.trimmingCharacters(in: .whitespacesAndNewlines)
    return summary.isEmpty ? "A new or changed document matches the approved condition" : summary
}

// MARK: - Answers about a firing

/// The note an Answer row carries when its question was an agent asking
/// about a watch firing: that exchange is the firing's one record on the
/// timeline.
public func privacyFeedFiringDetail(_ exchange: PrivacyExchangePresentation) -> String? {
    exchange.watchFiring == nil ? nil : "About a watch firing"
}

// MARK: - Held answers

extension PrivacyExchangePresentation {
    /// A held answer read by its approval, in the shape the feed gives it.
    init(held detail: PrivacyApprovalDetail) {
        self.init(
            taskId: detail.taskId,
            conversationId: detail.conversationId,
            workflowId: detail.workflowId,
            externalAgent: detail.externalAgent ?? PrivacyExternalAgent(displayName: "External agent", source: .unknown),
            workflow: PrivacyExchangeWorkflow(name: detail.workflowName, purpose: detail.workflowPurpose),
            question: detail.question,
            status: .approvalRequired,
            outcome: .needsReview,
            createdAt: detail.createdAt,
            resolvedAt: detail.resolvedAt,
            sharedAnswer: nil,
            pendingCandidate: detail.candidateAnswer,
            pendingCitations: detail.candidateCitations,
            reductions: [],
            approval: PrivacyExchangeApproval(
                id: detail.id,
                status: detail.status,
                expiresAt: detail.expiresAt,
                resolvedAt: detail.resolvedAt
            ),
            userDecision: nil,
            review: PrivacyExchangeReview(
                fallbackCause: detail.review.fallbackCause,
                findings: detail.review.findings,
                rationale: detail.review.rationale,
                policyFamilyId: detail.review.policyFamilyId,
                policyFamilyName: detail.review.policyFamilyName
            )
        )
    }
}
