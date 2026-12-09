// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// One exchange across the boundary, and the ledger behind it.
//
// `PrivacyExchangePresentation` is the server-produced, task-level account of
// what an external agent asked and what, if anything, left the machine. Its
// value semantics are load-bearing: `sharedAnswer` is populated only after
// recorded external egress, while `draftAnswer` and `pendingCandidate` are
// local data that must never be presented as already shared.

public enum PrivacyAuditEventKind: String, Decodable, Equatable, Sendable {
    case externalRequest = "external_request"
    case agentTrace = "agent_trace"
    case candidateGenerated = "candidate_generated"
    case privacyReview = "privacy_review"
    case reductionGenerated = "reduction_generated"
    case approvalRequested = "approval_requested"
    case approvalResolved = "approval_resolved"
    case released
    case denied
    case failed
    case truncated
    case egress
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PrivacyAuditEventKind(rawValue: raw) ?? .unknown
    }
}

public enum PrivacyTaskAuditStatus: String, Decodable, Equatable, Sendable {
    case released
    case releasedWithReductions = "released_with_reductions"
    case approvalRequired = "approval_required"
    case denied
    case running
    case failed
    case canceled
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PrivacyTaskAuditStatus(rawValue: raw) ?? .unknown
    }
}

public enum PrivacyExchangeOutcome: String, Decodable, Equatable, Sendable {
    case checking
    case needsReview = "needs_review"
    case ready
    case shared
    case sharedWithReductions = "shared_with_reductions"
    case notShared = "not_shared"
    case failed
    case canceled
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PrivacyExchangeOutcome(rawValue: raw) ?? .unknown
    }
}

public enum PrivacyExchangeUserDecision: String, Decodable, Equatable, Sendable {
    case approved
    case approvedButBlocked = "approved_but_blocked"
    case denied
    case expired
}

public enum PrivacyExchangeDenialReason: String, Decodable, Equatable, Sendable {
    case privacyPolicy = "privacy_policy"
    case hardStop = "hard_stop"
    case userDenied = "user_denied"
    case expired
    case canceled
    case approvalNotAvailable = "approval_not_available"
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PrivacyExchangeDenialReason(rawValue: raw) ?? .unknown
    }
}

public struct PrivacyExchangeWorkflow: Decodable, Equatable, Sendable {
    public let name: String
    public let purpose: String

    public init(name: String, purpose: String) {
        self.name = name
        self.purpose = purpose
    }
}

public struct PrivacyExchangeApproval: Decodable, Equatable, Sendable {
    public let id: String
    public let status: PrivacyApprovalStatus
    public let expiresAt: Int64
    public let resolvedAt: Int64?

    public init(
        id: String,
        status: PrivacyApprovalStatus,
        expiresAt: Int64,
        resolvedAt: Int64?
    ) {
        self.id = id
        self.status = status
        self.expiresAt = expiresAt
        self.resolvedAt = resolvedAt
    }
}

public struct PrivacyExchangeReview: Decodable, Equatable, Sendable {
    public let fallbackCause: PrivacyReviewFallbackCause?
    public let findings: [PrivacyFinding]
    public let rationale: String
    /// The policy family the review was judged against, and its name at the
    /// time. A record written before families were named carries neither.
    public let policyFamilyId: String?
    public let policyFamilyName: String?

    public init(
        fallbackCause: PrivacyReviewFallbackCause?,
        findings: [PrivacyFinding],
        rationale: String,
        policyFamilyId: String? = nil,
        policyFamilyName: String? = nil
    ) {
        self.fallbackCause = fallbackCause
        self.findings = findings
        self.rationale = rationale
        self.policyFamilyId = policyFamilyId
        self.policyFamilyName = policyFamilyName
    }
}

/// One document the answering agent cited, recorded beside an answer. The
/// privacy check may withhold a whole citation or any of its optional fields,
/// so every field but the document's identity can be absent.
public struct AnswerCitation: Decodable, Equatable, Sendable, Identifiable {
    public let documentId: String
    public let sourceType: String
    public let title: String?
    /// When the document happened, as ISO 8601.
    public let timestamp: String?
    /// The document's canonical web or desktop destination.
    public let sourceUrl: String?
    /// A native-app deep link, preferred over `sourceUrl` on a phone.
    public let appUrl: String?

    public var id: String {
        documentId
    }

    public init(
        documentId: String,
        sourceType: String,
        title: String? = nil,
        timestamp: String? = nil,
        sourceUrl: String? = nil,
        appUrl: String? = nil
    ) {
        self.documentId = documentId
        self.sourceType = sourceType
        self.title = title
        self.timestamp = timestamp
        self.sourceUrl = sourceUrl
        self.appUrl = appUrl
    }

    private enum CodingKeys: String, CodingKey {
        case documentId
        case sourceType
        case title
        case timestamp
        case sourceUrl
        case appUrl
    }

    /// The document id and source type are the citation; an optional field
    /// of the wrong shape reads as withheld rather than costing the citation.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        documentId = try container.decode(String.self, forKey: .documentId)
        sourceType = try container.decode(String.self, forKey: .sourceType)
        title = try? container.decodeIfPresent(String.self, forKey: .title)
        timestamp = try? container.decodeIfPresent(String.self, forKey: .timestamp)
        sourceUrl = try? container.decodeIfPresent(String.self, forKey: .sourceUrl)
        appUrl = try? container.decodeIfPresent(String.self, forKey: .appUrl)
    }

    /// A citation list read entry by entry: a malformed citation is skipped,
    /// and a missing key or a list of the wrong shape reads as no citations,
    /// which is what a gateway without citation support sends.
    static func decodeList<Key: CodingKey>(
        from container: KeyedDecodingContainer<Key>,
        forKey key: Key
    )
        -> [AnswerCitation] {
        let entries = (try? container.decodeIfPresent([LossyEntry].self, forKey: key)) ?? []
        return entries.compactMap(\.citation)
    }

    private struct LossyEntry: Decodable {
        let citation: AnswerCitation?

        init(from decoder: Decoder) throws {
            citation = try? AnswerCitation(from: decoder)
        }
    }
}

/// Server-produced, task-level presentation of one external boundary exchange.
/// `sharedAnswer` is populated only after recorded external egress;
/// `draftAnswer` and `pendingCandidate` remain local to the operator's audit.
public struct PrivacyExchangePresentation: Decodable, Equatable, Sendable, Identifiable {
    public let taskId: String
    public let conversationId: String
    public let workflowId: String
    public let externalAgent: PrivacyExternalAgent
    public let workflow: PrivacyExchangeWorkflow
    public let question: String
    public let status: PrivacyTaskAuditStatus
    public let outcome: PrivacyExchangeOutcome
    public let createdAt: Int64
    public let resolvedAt: Int64?
    public let sharedAt: Int64?
    public let sharedAnswer: String?
    /// The locally recorded candidate. It is visible to the operator in the
    /// privacy audit, but this value does not mean the answer left the machine.
    public let draftAnswer: String?
    public let pendingCandidate: String?
    /// The citations recorded beside `sharedAnswer`; empty unless it was shared.
    public let sharedCitations: [AnswerCitation]
    /// The citations the agent recorded beside `draftAnswer`. Local, like the draft.
    public let draftCitations: [AnswerCitation]
    /// The citations held beside `pendingCandidate` while the approval is pending.
    public let pendingCitations: [AnswerCitation]
    public let reductions: [String]
    public let approval: PrivacyExchangeApproval?
    public let userDecision: PrivacyExchangeUserDecision?
    public let denialReason: PrivacyExchangeDenialReason?
    public let review: PrivacyExchangeReview?
    /// The gateway's reviewed, safe explanation of why Omnesis did not complete
    /// this exchange. Never derived from an audit payload, which can carry
    /// private request context.
    public let failure: PrivacyExchangeFailure?
    /// Local-only, bounded generation transcripts, oldest attempt first.
    /// Empty on gateways from before the trace boundary, which omit the key.
    public let agentTraces: [PrivacyAgentTrace]
    /// Stored attempts omitted because of projection size/count/shape limits.
    public let agentTraceOmittedAttempts: Int
    /// The watch firing this question was asked about, when an agent asked
    /// Omnesis about one. Nil from a gateway that predates the link.
    public let watchFiring: WatchActivityFiring?

    public var id: String {
        taskId
    }

    /// Human-facing event time. Shared outcomes use the recorded egress time,
    /// while every other outcome falls back to its decision or creation time.
    public var presentationTimestamp: Int64 {
        sharedAt ?? resolvedAt ?? createdAt
    }

    /// The only answer the human-facing audit may label as shared.
    public var externallyVisibleAnswer: String? {
        switch outcome {
        case .shared, .sharedWithReductions: sharedAnswer
        case .checking, .needsReview, .ready, .notShared, .failed, .canceled, .unknown: nil
        }
    }

    /// Held data is shown only while the corresponding approval is pending.
    public var candidateAwaitingReview: String? {
        guard outcome == .needsReview, approval?.status == .pending else { return nil }
        return pendingCandidate
    }

    /// The citations a pending approval would release, under the same rule as
    /// `candidateAwaitingReview`.
    public var citationsAwaitingReview: [AnswerCitation]? {
        guard outcome == .needsReview, approval?.status == .pending else { return nil }
        return pendingCitations
    }

    /// The only citations the human-facing audit may label as shared.
    public var externallyVisibleCitations: [AnswerCitation]? {
        externallyVisibleAnswer == nil ? nil : sharedCitations
    }

    public init(
        taskId: String,
        conversationId: String,
        workflowId: String,
        externalAgent: PrivacyExternalAgent,
        workflow: PrivacyExchangeWorkflow,
        question: String,
        status: PrivacyTaskAuditStatus,
        outcome: PrivacyExchangeOutcome,
        createdAt: Int64,
        resolvedAt: Int64?,
        sharedAt: Int64? = nil,
        sharedAnswer: String?,
        draftAnswer: String? = nil,
        pendingCandidate: String?,
        sharedCitations: [AnswerCitation] = [],
        draftCitations: [AnswerCitation] = [],
        pendingCitations: [AnswerCitation] = [],
        reductions: [String],
        approval: PrivacyExchangeApproval?,
        userDecision: PrivacyExchangeUserDecision?,
        denialReason: PrivacyExchangeDenialReason? = nil,
        review: PrivacyExchangeReview?,
        failure: PrivacyExchangeFailure? = nil,
        agentTraces: [PrivacyAgentTrace] = [],
        agentTraceOmittedAttempts: Int = 0,
        watchFiring: WatchActivityFiring? = nil
    ) {
        self.taskId = taskId
        self.conversationId = conversationId
        self.workflowId = workflowId
        self.externalAgent = externalAgent
        self.workflow = workflow
        self.question = question
        self.status = status
        self.outcome = outcome
        self.createdAt = createdAt
        self.resolvedAt = resolvedAt
        self.sharedAt = sharedAt
        self.sharedAnswer = sharedAnswer
        self.draftAnswer = draftAnswer
        self.pendingCandidate = pendingCandidate
        self.sharedCitations = sharedCitations
        self.draftCitations = draftCitations
        self.pendingCitations = pendingCitations
        self.reductions = reductions
        self.approval = approval
        self.userDecision = userDecision
        self.denialReason = denialReason
        self.review = review
        self.failure = failure
        self.agentTraces = agentTraces
        self.agentTraceOmittedAttempts = agentTraceOmittedAttempts
        self.watchFiring = watchFiring
    }

    private enum CodingKeys: String, CodingKey {
        case taskId, conversationId, workflowId, externalAgent, workflow, question
        case status, outcome, createdAt, resolvedAt, sharedAt, sharedAnswer, draftAnswer
        case pendingCandidate, reductions, approval, userDecision, denialReason, review, failure
        case sharedCitations, draftCitations, pendingCitations
        case agentTraces, agentTraceOmittedAttempts, watchFiring
    }

    /// Hand-rolled so one malformed exchange cannot take the whole feed page
    /// with it. Every descriptive field falls back to a value that renders as
    /// "we don't know" rather than throwing, and the narrative parts of the
    /// record — the review, the approval, the failure — degrade to absent.
    ///
    /// The three ids stay required: they are this row's identity and the route
    /// to its detail, and a synthesized one would collide with its neighbours.
    /// Nothing here can turn local data into shared data — `sharedAnswer`,
    /// `draftAnswer`, and `pendingCandidate` keep distinct value semantics, and
    /// so do the three citation lists recorded beside them.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        taskId = try container.decode(String.self, forKey: .taskId)
        conversationId = try container.decode(String.self, forKey: .conversationId)
        workflowId = try container.decode(String.self, forKey: .workflowId)
        externalAgent = (try? container.decode(
            PrivacyExternalAgent.self,
            forKey: .externalAgent
        )) ?? PrivacyExternalAgent(displayName: "", source: .fallback)
        workflow = (try? container.decode(PrivacyExchangeWorkflow.self, forKey: .workflow))
            ?? PrivacyExchangeWorkflow(name: "", purpose: "")
        question = (try? container.decodeIfPresent(String.self, forKey: .question)) ?? ""
        status = (try? container.decodeIfPresent(PrivacyTaskAuditStatus.self, forKey: .status))
            ?? .unknown
        outcome = (try? container.decodeIfPresent(PrivacyExchangeOutcome.self, forKey: .outcome))
            ?? .unknown
        createdAt = (try? container.decodeIfPresent(Int64.self, forKey: .createdAt)) ?? 0
        resolvedAt = try? container.decodeIfPresent(Int64.self, forKey: .resolvedAt)
        sharedAt = try? container.decodeIfPresent(Int64.self, forKey: .sharedAt)
        sharedAnswer = try? container.decodeIfPresent(String.self, forKey: .sharedAnswer)
        draftAnswer = try? container.decodeIfPresent(String.self, forKey: .draftAnswer)
        pendingCandidate = try? container.decodeIfPresent(String.self, forKey: .pendingCandidate)
        sharedCitations = AnswerCitation.decodeList(from: container, forKey: .sharedCitations)
        draftCitations = AnswerCitation.decodeList(from: container, forKey: .draftCitations)
        pendingCitations = AnswerCitation.decodeList(from: container, forKey: .pendingCitations)
        reductions = (try? container.decodeIfPresent([String].self, forKey: .reductions)) ?? []
        approval = try? container.decodeIfPresent(
            PrivacyExchangeApproval.self,
            forKey: .approval
        )
        userDecision = try? container.decodeIfPresent(
            PrivacyExchangeUserDecision.self,
            forKey: .userDecision
        )
        denialReason = try? container.decodeIfPresent(
            PrivacyExchangeDenialReason.self,
            forKey: .denialReason
        )
        review = try? container.decodeIfPresent(PrivacyExchangeReview.self, forKey: .review)
        failure = try? container.decodeIfPresent(PrivacyExchangeFailure.self, forKey: .failure)
        // Decoded per entry so one malformed attempt degrades to a skipped
        // attempt, never to a lost transcript. Gateways from before the
        // trace boundary omit both keys and read as no transcript at all.
        let rawTraces = (try? container.decodeIfPresent(
            [JSONValue].self,
            forKey: .agentTraces
        )) ?? []
        agentTraces = rawTraces.compactMap(PrivacyAgentTrace.init(json:))
        agentTraceOmittedAttempts =
            (try? container.decodeIfPresent(Int.self, forKey: .agentTraceOmittedAttempts)) ?? 0
        watchFiring = try? container.decodeIfPresent(WatchActivityFiring.self, forKey: .watchFiring)
    }
}

public struct PrivacyExchangeFailure: Decodable, Equatable, Sendable {
    public enum Stage: Decodable, Equatable, Sendable {
        case answerGeneration
        case privacyCheck
        case unknown

        public init(from decoder: Decoder) throws {
            switch try decoder.singleValueContainer().decode(String.self) {
            case "answer_generation": self = .answerGeneration
            case "privacy_check": self = .privacyCheck
            default: self = .unknown
            }
        }
    }

    public let code: String
    public let message: String
    public let stage: Stage?
    /// One vetted line of provider disposition behind the humanized message,
    /// e.g. `HTTP 404 · NOT_FOUND · param=model`. The gateway composes it from
    /// envelope fields only — never upstream response prose — and omits the
    /// key entirely when the failure came from nothing a provider reported.
    public let detail: String?

    public init(code: String, message: String, stage: Stage? = nil, detail: String? = nil) {
        self.code = code
        self.message = message
        self.stage = stage
        self.detail = detail
    }

    private enum CodingKeys: String, CodingKey {
        case code
        case message
        case stage
        case detail
    }

    /// `code` and `message` are the contract; everything else is read
    /// best-effort so a gateway that adds, drops, or reshapes an optional
    /// field never costs this client the failure it already understands.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        code = try container.decode(String.self, forKey: .code)
        message = try container.decode(String.self, forKey: .message)
        stage = try? container.decodeIfPresent(Stage.self, forKey: .stage)
        detail = try? container.decodeIfPresent(String.self, forKey: .detail)
    }
}

public struct PrivacyExchangePage: Decodable, Equatable, Sendable {
    public let exchanges: [PrivacyExchangePresentation]
    public let previousCursor: String?
}
