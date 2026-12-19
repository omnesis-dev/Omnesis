// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Watches: the standing subscriptions an external integration proposes and the
// operator approves, plus the one-POST reconcile rules their decisions follow.
// A watch is a different noun from an exchange — a standing grant of access
// rather than one question and one answer — so its contract lives apart from
// the boundary types in PrivacyWireTypes.swift.

enum PrivacySubscriptionApprovalOutcome {
    case accepted
    case reconciled(PrivacySubscriptionApprovalDetail)
    case failed(Error, PrivacySubscriptionApprovalDetail?)
}

/// A decision POST is never retried. If its response is lost, one authoritative
/// read may prove that the gateway committed a terminal state.
func resolveSubscriptionApprovalAndReconcile(
    resolve: () async throws -> Void,
    reload: () async throws -> PrivacySubscriptionApprovalDetail
) async throws
    -> PrivacySubscriptionApprovalOutcome {
    do {
        try await resolve()
        return .accepted
    } catch is CancellationError {
        throw CancellationError()
    } catch {
        let actionError = error
        let latest: PrivacySubscriptionApprovalDetail?
        do {
            latest = try await reload()
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            latest = nil
        }
        if let latest, latest.status != "pending" {
            return .reconciled(latest)
        }
        return .failed(actionError, latest)
    }
}

/// What a refused watch decision asks of the owner when the refusal is a
/// passkey step-up: the plain "Request failed" would not say what to do.
func subscriptionStepUpGuidance(_ error: Error) -> String? {
    StepUpRefusal(error).map { "\($0.title). \($0.message)" }
}

/// The approve button's words: a passkey the gateway will ask for is named
/// before the owner taps (the same words on Android).
func watchApprovalButtonLabel(confirmsTask: Bool, stepUpRequired: Bool) -> String {
    if stepUpRequired { return "Approve with passkey" }
    return confirmsTask ? "Approve watch and task" : "Approve watch"
}

/// Whether approving will ask this app for the owner's passkey. Asked only of
/// a gateway that guards watch approvals (`supported`); anything else, or a
/// failed read, says no — the gateway's own 428 still asks when it must.
func watchApprovalStepUpRequired(_ client: PrivacyClient, supported: Bool) async -> Bool {
    guard supported else { return false }
    let page = try? await client.listSubscriptionApprovals(status: "pending", limit: 1, appStepUp: true)
    return page?.stepUpRequired ?? false
}

enum PrivacySubscriptionRevokeOutcome {
    case accepted(PrivacySubscriptionDetail)
    case reconciled(PrivacySubscriptionDetail)
    case failed(Error, PrivacySubscriptionDetail?)
}

/// Revoke follows the same one-POST rule. A single GET can reconcile an
/// ambiguous transport failure; only a terminal state overrides that failure.
func revokeSubscriptionAndReconcile(
    revoke: () async throws -> PrivacySubscriptionDetail,
    reload: () async throws -> PrivacySubscriptionDetail
) async throws
    -> PrivacySubscriptionRevokeOutcome {
    do {
        return try await .accepted(revoke())
    } catch is CancellationError {
        throw CancellationError()
    } catch {
        let actionError = error
        let latest: PrivacySubscriptionDetail?
        do {
            latest = try await reload()
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            latest = nil
        }
        if let latest, ["revoked", "expired"].contains(latest.status) {
            return .reconciled(latest)
        }
        return .failed(actionError, latest)
    }
}

public struct PrivacySubscriptionCondition: Decodable, Equatable, Sendable {
    public let kind: String
    public let description: String

    public init(kind: String = "natural-language", description: String) {
        self.kind = kind
        self.description = description
    }
}

public struct PrivacySubscriptionReaction: Decodable, Equatable, Sendable {
    public let kind: String
    public let instruction: String

    public init(kind: String = "agent-workflow", instruction: String) {
        self.kind = kind
        self.instruction = instruction
    }
}

public struct PrivacyInterpretedCondition: Decodable, Equatable, Sendable {
    public let summary: String
    public let pushDetail: String

    public init(summary: String, pushDetail: String = "existence") {
        self.summary = summary
        self.pushDetail = pushDetail
    }
}

public struct PrivacySubscriptionApprovalSummary: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let subscriptionId: String
    public let watchId: String?
    public let workflowHandle: String
    public let integration: PrivacyExternalAgent
    public let status: String
    public let interpretedCondition: PrivacyInterpretedCondition
    public let revisionId: String
    public let revision: Int
    public let createdAt: Int64
    public let expiresAt: Int64
    public let resolvedAt: Int64?
    /// Who decided the request; nil while it waits, from a gateway that
    /// predates it, and for a decider this build does not know.
    public let resolvedBy: PrivacySubscriptionResolver?
    /// Whether the privacy policy reviewed the request. False from a gateway
    /// that predates it.
    public let reviewed: Bool

    public init(
        id: String,
        subscriptionId: String,
        workflowHandle: String,
        integration: PrivacyExternalAgent,
        status: String,
        interpretedCondition: PrivacyInterpretedCondition,
        revisionId: String,
        revision: Int,
        createdAt: Int64,
        expiresAt: Int64,
        resolvedAt: Int64?,
        resolvedBy: PrivacySubscriptionResolver? = nil,
        reviewed: Bool = false,
        watchId: String? = nil
    ) {
        self.id = id
        self.subscriptionId = subscriptionId
        self.workflowHandle = workflowHandle
        self.integration = integration
        self.status = status
        self.interpretedCondition = interpretedCondition
        self.revisionId = revisionId
        self.revision = revision
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.resolvedAt = resolvedAt
        self.resolvedBy = resolvedBy
        self.reviewed = reviewed
        self.watchId = watchId
    }

    private enum CodingKeys: String, CodingKey {
        case id, subscriptionId, workflowHandle, integration, status, interpretedCondition, watchId
        case revisionId, revision, createdAt, expiresAt, resolvedAt, resolvedBy, reviewed
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        subscriptionId = try values.decode(String.self, forKey: .subscriptionId)
        workflowHandle = try values.decode(String.self, forKey: .workflowHandle)
        integration = try values.decode(PrivacyExternalAgent.self, forKey: .integration)
        status = try values.decode(String.self, forKey: .status)
        interpretedCondition = try values.decode(PrivacyInterpretedCondition.self, forKey: .interpretedCondition)
        revisionId = try values.decode(String.self, forKey: .revisionId)
        revision = try values.decode(Int.self, forKey: .revision)
        createdAt = try values.decode(Int64.self, forKey: .createdAt)
        expiresAt = try values.decode(Int64.self, forKey: .expiresAt)
        resolvedAt = try values.decodeIfPresent(Int64.self, forKey: .resolvedAt)
        resolvedBy = try values.decodeIfPresent(PrivacySubscriptionResolver.self, forKey: .resolvedBy)
        watchId = try? values.decodeIfPresent(String.self, forKey: .watchId)
        reviewed = try (values.decodeIfPresent(Bool.self, forKey: .reviewed)) ?? false
    }
}

/// Owner-only replay disclosure from SubscriptionApprovalDetail.firingEstimate.
public struct PrivacyWatchFiringEstimate: Decodable, Equatable, Sendable {
    public struct Sample: Decodable, Equatable, Sendable {
        public let seq: Int64
        public let docId: String?
        public let title: String?
        public let sourceId: String?
        public let itemId: String?

        public init(seq: Int64, docId: String? = nil, title: String? = nil, sourceId: String? = nil, itemId: String? = nil) {
            self.seq = seq
            self.docId = docId
            self.title = title
            self.sourceId = sourceId
            self.itemId = itemId
        }
    }

    public let watchId: String
    public let perDay: Double?
    public let basis: String
    public let samples: [Sample]
    public let unavailableRevisions: Int?
    public let shortWindowDays: Double?
    public let requiresOwnerApproval: Bool

    public init(
        watchId: String, perDay: Double?, basis: String, samples: [Sample] = [],
        unavailableRevisions: Int? = nil, shortWindowDays: Double? = nil,
        requiresOwnerApproval: Bool
    ) {
        self.watchId = watchId
        self.perDay = perDay
        self.basis = basis
        self.samples = samples
        self.unavailableRevisions = unavailableRevisions
        self.shortWindowDays = shortWindowDays
        self.requiresOwnerApproval = requiresOwnerApproval
    }

    public var explanation: String {
        var parts: [String] = []
        if let perDay {
            let unit = basis == "nominations" ? "possible matches" : "firings"
            parts.append("Replay estimates \(perDay.formatted(.number.precision(.fractionLength(1)))) \(unit) per day.")
        } else {
            parts.append("The firing rate could not be estimated from the available history.")
        }
        if let unavailableRevisions, unavailableRevisions > 0 {
            parts.append("\(unavailableRevisions) historical document revisions were unavailable.")
        }
        if shortWindowDays != nil {
            parts.append("The replay window is too short to establish a reliable daily rate.")
        }
        if requiresOwnerApproval {
            parts.append("Your confirmation is required before this watch starts.")
        }
        return parts.joined(separator: " ")
    }
}

public struct PrivacySubscriptionApprovalDetail: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let subscriptionId: String
    public let workflowHandle: String
    public let integration: PrivacyExternalAgent
    public let status: String
    public let interpretedCondition: PrivacyInterpretedCondition
    public let interpretation: PrivacyInterpretedCondition
    public let workflowId: String
    /// The paired agent device that owns the watch; nil when a connected app owns it.
    public let integrationDeviceId: String?
    public let integrationDevice: PrivacySubscriptionIntegrationDevice?
    /// The connected app (an MCP access grant) that owns the watch; nil for a device.
    public let connection: PrivacySubscriptionConnection?
    public let workflow: PrivacySubscriptionWorkflow
    public let revisionId: String
    public let revision: Int
    public let createdAt: Int64
    public let expiresAt: Int64
    public let resolvedAt: Int64?
    public let condition: PrivacySubscriptionCondition
    public let reaction: PrivacySubscriptionReaction
    public let categories: [String]
    public let policyRevision: String
    /// The privacy policy's review of this watch, the same record an Answer
    /// exchange carries. Nil when no review ran, and from a gateway that
    /// predates it.
    public let privacyReview: PrivacyReviewRecord?
    /// Who decided the request. Nil while it waits, once it expired
    /// undecided, from a gateway that predates it, and for a decider this
    /// build does not know.
    public let resolvedBy: PrivacySubscriptionResolver?
    /// The Claude task the agent named as the watch's destination. Nil when
    /// it named none, and from a gateway that predates it.
    public let deliverTo: PrivacyWatchTaskDestination?
    /// What a connected app's watch says to do when it fires. Nil when its
    /// agent saved none, and from a gateway that predates them.
    public let instructions: PrivacyWatchInstructions?
    public let firingEstimate: PrivacyWatchFiringEstimate?

    public init(
        id: String,
        subscriptionId: String,
        workflowHandle: String,
        integration: PrivacyExternalAgent,
        status: String,
        interpretedCondition: PrivacyInterpretedCondition,
        interpretation: PrivacyInterpretedCondition,
        workflowId: String,
        integrationDeviceId: String?,
        integrationDevice: PrivacySubscriptionIntegrationDevice?,
        connection: PrivacySubscriptionConnection? = nil,
        workflow: PrivacySubscriptionWorkflow,
        revisionId: String,
        revision: Int,
        createdAt: Int64,
        expiresAt: Int64,
        resolvedAt: Int64?,
        condition: PrivacySubscriptionCondition,
        reaction: PrivacySubscriptionReaction,
        categories: [String],
        policyRevision: String,
        privacyReview: PrivacyReviewRecord? = nil,
        resolvedBy: PrivacySubscriptionResolver? = nil,
        deliverTo: PrivacyWatchTaskDestination? = nil,
        instructions: PrivacyWatchInstructions? = nil,
        firingEstimate: PrivacyWatchFiringEstimate? = nil
    ) {
        self.id = id
        self.subscriptionId = subscriptionId
        self.workflowHandle = workflowHandle
        self.integration = integration
        self.status = status
        self.interpretedCondition = interpretedCondition
        self.interpretation = interpretation
        self.workflowId = workflowId
        self.integrationDeviceId = integrationDeviceId
        self.integrationDevice = integrationDevice
        self.connection = connection
        self.workflow = workflow
        self.revisionId = revisionId
        self.revision = revision
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.resolvedAt = resolvedAt
        self.condition = condition
        self.reaction = reaction
        self.categories = categories
        self.policyRevision = policyRevision
        self.privacyReview = privacyReview
        self.resolvedBy = resolvedBy
        self.deliverTo = deliverTo
        self.instructions = instructions
        self.firingEstimate = firingEstimate
    }
}

/// Who decided a watch request: the privacy `policy`, the `owner` from a
/// paired device or the portal, the configured approval service (`hook`),
/// or the `operator` for a watch the owner wrote.
public enum PrivacySubscriptionResolver: String, Decodable, Equatable, Sendable {
    case policy
    case hook
    case owner
    case `operator`
}

extension KeyedDecodingContainer {
    /// A decider this build does not know reads as undecided rather than
    /// failing the whole request: the approval detail decodes `resolvedBy`
    /// through this overload, which is more specific than the generic one.
    func decodeIfPresent(
        _: PrivacySubscriptionResolver.Type,
        forKey key: Key
    ) throws
        -> PrivacySubscriptionResolver? {
        try decodeIfPresent(String.self, forKey: key).flatMap(PrivacySubscriptionResolver.init(rawValue:))
    }
}

public struct PrivacySubscriptionIntegrationDevice: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let kind: String

    public init(id: String, name: String, kind: String = "agent") {
        self.id = id
        self.name = name
        self.kind = kind
    }
}

public struct PrivacySubscriptionConnection: Decodable, Equatable, Sendable {
    public let grantId: String
    public let name: String

    public init(grantId: String, name: String) {
        self.grantId = grantId
        self.name = name
    }
}

public struct PrivacySubscriptionWorkflow: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let purpose: String

    public init(id: String, name: String, purpose: String) {
        self.id = id
        self.name = name
        self.purpose = purpose
    }
}

public struct PrivacySubscriptionApprovalsEnvelope: Decodable, Equatable, Sendable {
    public let approvals: [PrivacySubscriptionApprovalSummary]
    public let nextCursor: String?
    public let totalCount: Int
    /// Approving will ask for the owner's passkey. The gateway says so only
    /// to an app that asked with `X-Omnesis-App-Step-Up`; false from a
    /// gateway that does not guard watch approvals.
    public let stepUpRequired: Bool

    public init(
        approvals: [PrivacySubscriptionApprovalSummary],
        nextCursor: String?,
        totalCount: Int,
        stepUpRequired: Bool = false
    ) {
        self.approvals = approvals
        self.nextCursor = nextCursor
        self.totalCount = totalCount
        self.stepUpRequired = stepUpRequired
    }

    private enum CodingKeys: String, CodingKey {
        case approvals, nextCursor, totalCount, stepUpRequired
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        approvals = try container.decodeIfPresent(
            [PrivacySubscriptionApprovalSummary].self,
            forKey: .approvals
        ) ?? []
        nextCursor = try container.decodeIfPresent(String.self, forKey: .nextCursor)
        totalCount = try container.decodeIfPresent(Int.self, forKey: .totalCount)
            ?? approvals.count
        stepUpRequired = (try? container.decodeIfPresent(Bool.self, forKey: .stepUpRequired)) ?? false
    }
}

public struct PrivacySubscriptionApprovalEnvelope: Decodable, Equatable, Sendable {
    public let approval: PrivacySubscriptionApprovalDetail
}

public struct PrivacySubscriptionDetail: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let workflowHandle: String
    public let integration: PrivacyExternalAgent
    public let status: String
    public let interpretedCondition: PrivacyInterpretedCondition
    public let revisionId: String
    public let revision: Int
    public let createdAt: Int64
    public let updatedAt: Int64
    public let expiresAt: Int64
    public let revokedAt: Int64?
    public let firingCount: Int
    public let lastFiredAt: Int64?
    public let condition: PrivacySubscriptionCondition
    public let reaction: PrivacySubscriptionReaction
    public let categories: [String]
    public let policyRevision: String

    public init(
        id: String,
        workflowHandle: String,
        integration: PrivacyExternalAgent,
        status: String,
        interpretedCondition: PrivacyInterpretedCondition,
        revisionId: String,
        revision: Int,
        createdAt: Int64,
        updatedAt: Int64,
        expiresAt: Int64,
        revokedAt: Int64?,
        firingCount: Int,
        lastFiredAt: Int64?,
        condition: PrivacySubscriptionCondition,
        reaction: PrivacySubscriptionReaction,
        categories: [String],
        policyRevision: String
    ) {
        self.id = id
        self.workflowHandle = workflowHandle
        self.integration = integration
        self.status = status
        self.interpretedCondition = interpretedCondition
        self.revisionId = revisionId
        self.revision = revision
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.expiresAt = expiresAt
        self.revokedAt = revokedAt
        self.firingCount = firingCount
        self.lastFiredAt = lastFiredAt
        self.condition = condition
        self.reaction = reaction
        self.categories = categories
        self.policyRevision = policyRevision
    }
}

public struct PrivacySubscriptionEnvelope: Decodable, Equatable, Sendable {
    public let subscription: PrivacySubscriptionDetail
}

public struct PrivacySubscriptionFiring: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let subscriptionId: String
    public let revisionId: String
    public let workflowHandle: String
    public let createdAt: Int64
    public let deliveryStatus: String
    public let acceptedAt: Int64?
    /// Where this firing lives in the watch runtime that produced it: the watch
    /// it belongs to, and the journal event it happened on.
    ///
    /// A wake and an installed watch's firing are the same event seen from two
    /// sides, and this is the identifier both sides stamp — so it is what folds
    /// them into one row. Absent together for a record whose plan is not a
    /// watch's, and for a firing written before the runtime stamped its
    /// identity this way.
    public let watchId: String?
    public let seq: Int?

    public init(
        id: String,
        subscriptionId: String,
        revisionId: String,
        workflowHandle: String,
        createdAt: Int64,
        deliveryStatus: String,
        acceptedAt: Int64?,
        watchId: String? = nil,
        seq: Int? = nil
    ) {
        self.id = id
        self.subscriptionId = subscriptionId
        self.revisionId = revisionId
        self.workflowHandle = workflowHandle
        self.createdAt = createdAt
        self.deliveryStatus = deliveryStatus
        self.acceptedAt = acceptedAt
        self.watchId = watchId
        self.seq = seq
    }
}

public struct PrivacySubscriptionFiringPage: Decodable, Equatable, Sendable {
    public let firings: [PrivacySubscriptionFiring]
    public let nextCursor: String?
}

func canRevokePrivacySubscription(_ status: String) -> Bool {
    status == "pending_approval" || status == "active" || status == "paused"
}

// MARK: - How a record reads

/// What became of a watch request, as its detail screen and list row state it.
enum PrivacyWatchDecision: Equatable, Sendable {
    case policyAllowed
    case policyAsked
    case policyRefused
    case hookApproved
    case hookDenied
    case ownerApproved
    case ownerDeclined
    /// Approved or denied with no recorded decider: the outcome is known, who
    /// made it is not, so neither the owner nor the policy is named.
    case approved
    case notAllowed
    case waiting
    case expired
    /// A status this app does not know how to read.
    case unknown
}

/// Who decided a watch request, and which way. A pending request the privacy
/// policy reviewed is one it brought to the owner; one with no review waits
/// on the owner alone. The owner and the operator are the same person to the
/// app, so either reads as "you".
func privacyWatchDecision(
    status: String,
    resolvedBy: PrivacySubscriptionResolver?,
    reviewed: Bool
)
    -> PrivacyWatchDecision {
    switch status {
    case "pending":
        reviewed ? .policyAsked : .waiting
    case "approved":
        switch resolvedBy {
        case .policy: .policyAllowed
        case .hook: .hookApproved
        case .owner, .operator: .ownerApproved
        case nil: .approved
        }
    case "denied":
        switch resolvedBy {
        case .policy: .policyRefused
        case .hook: .hookDenied
        case .owner, .operator: .ownerDeclined
        case nil: .notAllowed
        }
    case "expired":
        .expired
    default:
        .unknown
    }
}

func privacyWatchDecision(_ detail: PrivacySubscriptionApprovalDetail) -> PrivacyWatchDecision {
    privacyWatchDecision(
        status: detail.status,
        resolvedBy: detail.resolvedBy,
        reviewed: detail.privacyReview != nil
    )
}

/// The same reading from a list row, which says whether a review is stored
/// without carrying it.
func privacyWatchDecision(_ summary: PrivacySubscriptionApprovalSummary) -> PrivacyWatchDecision {
    privacyWatchDecision(status: summary.status, resolvedBy: summary.resolvedBy, reviewed: summary.reviewed)
}

/// The outcome line's words and tone. Green when the watch may run, amber
/// when it waits on the owner or was refused, grey once it lapsed or when the
/// status cannot be read.
func privacyWatchDecisionDisplay(_ decision: PrivacyWatchDecision) -> PrivacyOutcomeDisplay {
    switch decision {
    case .policyAllowed: PrivacyOutcomeDisplay(tone: .released, label: "Allowed by your privacy policy")
    case .policyAsked: PrivacyOutcomeDisplay(tone: .review, label: "Your privacy policy asks you")
    case .policyRefused: PrivacyOutcomeDisplay(tone: .kept, label: "Refused by your privacy policy")
    case .hookApproved:
        PrivacyOutcomeDisplay(tone: .released, label: String(localized: "Approved by your approval service"))
    case .hookDenied:
        PrivacyOutcomeDisplay(tone: .kept, label: String(localized: "Denied by your approval service"))
    case .ownerApproved: PrivacyOutcomeDisplay(tone: .released, label: "You approved")
    case .ownerDeclined: PrivacyOutcomeDisplay(tone: .kept, label: "You declined")
    case .approved: PrivacyOutcomeDisplay(tone: .released, label: "Approved")
    case .notAllowed: PrivacyOutcomeDisplay(tone: .kept, label: "Not allowed")
    case .waiting: PrivacyOutcomeDisplay(tone: .review, label: "Waiting for you")
    case .expired: PrivacyOutcomeDisplay(tone: .waiting, label: "Expired without a decision")
    case .unknown: PrivacyOutcomeDisplay(tone: .waiting, label: "Status not recognised")
    }
}

/// What was decided on a watch request that no longer waits, in one
/// sentence, so a request opened from an old notification says plainly that
/// there is nothing left to do. Nil while it waits, and when the gateway does
/// not say who decided: the decision chip already says what, and no decider is
/// named that the record does not name.
func watchApprovalDecidedSentence(_ detail: PrivacySubscriptionApprovalDetail) -> String? {
    switch (detail.status, detail.resolvedBy) {
    case ("expired", _):
        String(localized: "This watch request expired before you decided.")
    case ("approved", .owner?), ("approved", .operator?):
        String(localized: "You approved this watch request.")
    case ("denied", .owner?), ("denied", .operator?):
        String(localized: "You denied this watch request.")
    case ("approved", .hook?):
        String(localized: "Your approval service approved this watch request.")
    case ("denied", .hook?):
        String(localized: "Your approval service denied this watch request.")
    case ("approved", .policy?):
        String(localized: "Your privacy policy approved this watch request.")
    case ("denied", .policy?):
        String(localized: "Your privacy policy denied this watch request.")
    default:
        nil
    }
}

/// The sentence beneath the outcome when the outcome alone does not explain
/// itself: a status this app cannot read.
func privacyWatchDecisionNote(_ decision: PrivacyWatchDecision) -> String? {
    decision == .unknown ? "This gateway reported a status this app can't read." : nil
}

/// The request's headline. A revision past the first is the agent asking to
/// change a watch it already has, not asking for a new one.
func privacyWatchRequestTitle(integration: PrivacyExternalAgent, revision: Int) -> String {
    let name = externalAgentNarrativeName(integration)
    return revision > 1 ? "\(name) asked to change a watch" : "\(name) asked for a watch"
}

/// Where a subscription record stands, as a person reads it.
func subscriptionStatusLabel(_ status: String) -> String {
    switch status {
    case "active": "Active"
    case "paused": "Paused"
    case "revoked": "Revoked"
    case "expired": "Expired"
    case "pending_approval": "Needs review"
    case "pending": "Queued"
    case "approved": "Approved"
    case "denied": "Not allowed"
    case "delivered": "Delivered"
    case "blocked": "Blocked"
    case "failed": "Failed"
    case "canceled": "Canceled"
    default: "Unknown"
    }
}

/// What became of one disclosure the record sent.
func firingDeliveryStatusLabel(_ status: String) -> String {
    switch status {
    case "pending": "Queued"
    case "delivered": "Delivered"
    case "blocked": "Blocked"
    case "failed": "Failed"
    default: "Unknown"
    }
}

/// The store keeps its instants as epoch milliseconds.
func subscriptionDate(_ millis: Int64) -> String {
    Date(timeIntervalSince1970: TimeInterval(millis) / 1000).formatted(
        date: .abbreviated,
        time: .shortened
    )
}

/// An opaque store id, shortened to something a person can compare by eye.
func shortSubscriptionId(_ value: String) -> String {
    guard value.count > 18 else { return value }
    return "\(value.prefix(8))…\(value.suffix(6))"
}
