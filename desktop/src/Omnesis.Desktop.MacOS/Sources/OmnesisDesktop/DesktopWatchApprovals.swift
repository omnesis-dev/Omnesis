// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// A watch decision the Assistants page opens: a new watch an assistant asked for, or a change it
/// asked for to what one of its watches does.
enum DesktopWatchDecision: Identifiable, Hashable {
    case request(PrivacySubscriptionApprovalSummary)
    case change(DesktopWatchChange)

    var id: String {
        switch self {
        case .request(let summary): "request:\(summary.id)"
        case .change(let change): "change:\(change.watchId)"
        }
    }

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
    func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

/// What a watch's instructions say to do when it fires, in a sentence or two.
enum DesktopWatchInstructionsText {
    static func describe(_ instructions: PrivacyWatchInstructions?) -> String? {
        guard let instructions else { return nil }
        let start: String? = switch instructions.prefer {
        case .sameConversation?: "Continue the conversation that made the watch."
        case .freshRun?: "Start a fresh run."
        case nil: nil
        }
        let parts = [instructions.instructions, start].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: "\n\n")
    }
}

// MARK: - A new watch

/// The words a watch request's page uses, the same as the portal's approval page.
enum DesktopWatchRequestCopy {
    static func title(_ detail: PrivacySubscriptionApprovalDetail, reviewed: Bool) -> String {
        guard detail.status == "pending" else { return status(detail, reviewed: reviewed).1 }
        return detail.revision > 1 ? "Approve watch revision \(detail.revision)?" : "Approve this watch?"
    }

    static func subtitle(_ detail: PrivacySubscriptionApprovalDetail) -> String {
        let assistant = detail.integration.displayName.isEmpty ? "An assistant" : detail.integration.displayName
        return detail.status == "pending"
            ? "\(assistant) wants a watch on your private library."
            : "\(assistant) asked for a watch on your private library."
    }

    /// Where the request stands: waiting, or who decided it and how.
    static func status(_ detail: PrivacySubscriptionApprovalDetail, reviewed: Bool) -> (DesktopStatusKind, String) {
        let byOwner = detail.resolvedBy == .owner || detail.resolvedBy == .operator
        let byPolicy = detail.resolvedBy == .policy
        switch detail.status {
        case "pending":
            let asked = reviewed && !privacyWatchCheckWasInconclusive(detail.privacyReview)
            return (.attention, asked ? "Your privacy policy asks you" : "Waiting for you")
        case "approved": return (.ready, byPolicy ? "Allowed by your privacy policy" : byOwner ? "You approved" : "Approved")
        case "denied": return (.off, byPolicy ? "Refused by your privacy policy" : byOwner ? "You declined" : "Not allowed")
        case "expired": return (.off, "Expired without a decision")
        default: return (.off, "Unknown")
        }
    }

    static func estimate(_ estimate: PrivacyWatchFiringEstimate, pending: Bool) -> String {
        var lines = [String]()
        if let rate = estimate.perDay {
            if rate < 0.05 {
                lines.append("This watch would rarely find a match.")
            } else {
                let count = rate.formatted(.number.precision(.fractionLength(0 ... 1)))
                let unit = count == "1" ? "match" : "matches"
                let frequency = estimate.basis == "nominations" ? "Up to" : "About"
                lines.append("\(frequency) \(count) \(unit) per day, based on recent activity.")
            }
        } else {
            lines.append("There isn’t enough history to estimate how often this watch might find a match.")
        }
        if (estimate.unavailableRevisions ?? 0) > 0 { lines.append("Some past items weren’t available.") }
        if estimate.shortWindowDays != nil { lines.append("The estimate covers only a short time.") }
        if pending, estimate.requiresOwnerApproval { lines.append("You need to approve this watch before it starts.") }
        return lines.joined(separator: " ")
    }

    static func approveTitle(confirmsTask: Bool, stepUpRequired: Bool) -> String {
        if stepUpRequired { return "Approve with Passkey" }
        return confirmsTask ? "Approve Watch and Task" : "Approve Watch"
    }

    /// What the page says about the Claude task the assistant named as the watch's destination.
    static func task(_ task: PrivacyWatchTaskDestination, requestPending: Bool, confirmsTask: Bool) -> [String] {
        let state = if !task.awaitingOwner {
            "Confirmed."
        } else if requestPending, confirmsTask {
            "Approving the watch confirms the task. Until then it receives nothing."
        } else {
            "Not confirmed yet: it receives nothing until you confirm it on the watch."
        }
        return [
            "The assistant asks for each firing to fire the Claude task \(task.triggerId). The task is told the watch and "
                + "firing ids only, and asks Omnesis about the firing through one connection.",
            state,
            "Asks Omnesis through \(task.askConnectionName ?? "this watch’s connection").",
        ]
    }

    struct Fact: Equatable {
        let label: String
        let value: String
    }

    /// The request's record, one label and value per line.
    static func facts(_ detail: PrivacySubscriptionApprovalDetail) -> [Fact] {
        let push = detail.interpretedCondition.pushDetail
        var facts = [
            Fact(label: "Workflow handle", value: detail.workflowHandle),
            Fact(label: "Revision", value: "\(detail.revision)"),
            Fact(label: "Push detail", value: push.isEmpty ? "existence" : push),
        ]
        if detail.status == "pending" {
            facts.append(Fact(label: "Expires", value: date(detail.expiresAt)))
        } else {
            facts.append(Fact(label: "Request expiry", value: date(detail.expiresAt)))
            if let resolvedAt = detail.resolvedAt { facts.append(Fact(label: "Decided", value: date(resolvedAt))) }
        }
        facts.append(Fact(label: "Policy revision", value: detail.policyRevision))
        return facts
    }

    static let agentTextNote = "What the agent says it will do is its own text, quoted exactly. "
        + "Omnesis never adds corpus-derived instructions to it."

    static let taskStillWaiting = "The watch is approved, but its Claude task is not confirmed. Confirm it on the watch’s page."

    private static func date(_ milliseconds: Int64) -> String {
        Date(timeIntervalSince1970: Double(milliseconds) / 1000).formatted(date: .abbreviated, time: .shortened)
    }
}

@MainActor @Observable
final class DesktopWatchRequestModel {
    private(set) var detail: PrivacySubscriptionApprovalDetail?
    private(set) var failure: String?
    private(set) var deciding = false
    private(set) var decided = false
    /// Whether approving will ask for the owner's passkey, named on the button before it is pressed.
    private(set) var stepUpRequired = false
    /// A model made with a detail shows only that detail and never reads one.
    private let fixed: Bool

    init(detail: PrivacySubscriptionApprovalDetail? = nil, stepUpRequired: Bool = false) {
        self.detail = detail
        self.stepUpRequired = stepUpRequired
        fixed = detail != nil
    }

    func load(id: String, features: DesktopApprovalFeatures, context: DesktopAPIContext?) async {
        guard !fixed, let context else { return }
        do {
            detail = try await context.perform { try await DesktopApprovalCenter.privacy($0).getSubscriptionApproval(id: id) }
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "This watch request could not be opened. It may have expired.")
            return
        }
        guard detail?.status == "pending", features.capabilities?.supportsWatchApprovalStepUp == true else { return }
        do {
            stepUpRequired = try await context.perform {
                try await DesktopApprovalCenter.privacy($0).listSubscriptionApprovals(status: "pending", limit: 1, appStepUp: true)
            }.stepUpRequired
        } catch {
            // Unknown: the button keeps its plain words, and the library still asks for the passkey when it must.
            stepUpRequired = false
        }
    }

    /// Whether approving also confirms the Claude task the assistant named as the watch's destination.
    func confirmsTask(_ features: DesktopApprovalFeatures) -> Bool {
        detail?.deliverTo?.awaitingOwner == true && features.capabilities?.supportsWatchTaskConfirm == true
    }

    /// Approved, but the Claude task it delivers to still waits for the owner.
    var taskStillWaiting: Bool {
        detail?.status == "approved" && detail?.deliverTo?.awaitingOwner == true
    }

    func answerable(now: Date = Date()) -> Bool {
        guard let detail else { return false }
        return detail.status == "pending" && Double(detail.expiresAt) / 1000 > now.timeIntervalSince1970
    }

    /// Sends the decision once. A failed send is checked against one fresh read: a decision that may
    /// have been taken is never reported as failed, and is never sent twice.
    func decide(approve: Bool, id: String, features: DesktopApprovalFeatures, context: DesktopAPIContext) async {
        guard !deciding else { return }
        deciding = true
        defer { deciding = false }
        let confirmTask = approve && confirmsTask(features)
        let stepUp: GatewayStepUp.Confirm? = approve && features.capabilities?.supportsWatchApprovalStepUp == true
            ? DesktopStepUpBrowser.confirm : nil
        do {
            try await context.perform { api in
                let client = DesktopApprovalCenter.privacy(api)
                if approve { try await client.approveSubscription(id: id, confirmTask: confirmTask, stepUp: stepUp) }
                else { try await client.denySubscription(id: id) }
            }
            failure = nil
            decided = true
            await reread(id: id, context: context)
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            await reread(id: id, context: context)
            if let detail, detail.status != "pending" {
                failure = nil
                decided = true
                return
            }
            if let refusal = StepUpRefusal(error) {
                failure = "\(refusal.title). \(refusal.message)"
            } else if let stepUpFailure = DesktopStepUpMessage.watch(error) {
                failure = stepUpFailure
            } else {
                failure = DesktopPlainFailure.message(error, fallback: approve
                    ? "This watch could not be approved. It may have expired."
                    : "This watch could not be declined. Try again.")
            }
        }
    }

    /// Reads the request as it now stands. A failed read keeps what is shown: the decision's own
    /// outcome was already reported.
    private func reread(id: String, context: DesktopAPIContext) async {
        do {
            detail = try await context.perform { try await DesktopApprovalCenter.privacy($0).getSubscriptionApproval(id: id) }
        } catch {
            return
        }
    }
}

/// One watch an assistant asked for, as the portal's approval page shows it: what it watches, what
/// happens when it fires, where the firings go, the request's record, and Don't Allow / Approve
/// while it waits, or how it was decided.
struct DesktopWatchRequestView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let request: PrivacySubscriptionApprovalSummary
    @State private var model: DesktopWatchRequestModel
    @State private var gone = false
    @State private var readAttempt: UInt64 = 0
    @State private var reading: DesktopDocumentSelection?

    @MainActor init(request: PrivacySubscriptionApprovalSummary, model: DesktopWatchRequestModel? = nil) {
        self.request = request
        _model = State(initialValue: model ?? DesktopWatchRequestModel())
    }

    var body: some View {
        DesktopPage(title: model.detail.map { DesktopWatchRequestCopy.title($0, reviewed: request.reviewed) } ?? "Watch request",
                    subtitle: model.detail.map(DesktopWatchRequestCopy.subtitle),
                    width: DesktopDesignTokens.Layout.readingWidth) {
            if let failure = model.failure {
                if model.detail == nil {
                    DesktopInlineFailure(message: failure, retryTitle: "Try Again") { readAttempt &+= 1 }
                } else { DesktopInlineFailure(message: failure) }
            }
            if let detail = model.detail {
                content(detail)
            } else if model.failure == nil {
                DesktopLoadingRows(count: 3)
            }
        }
        .desktopPage(item: $reading) { selection in
            DesktopDocumentView(selection: selection, context: store.apiContext).environment(store)
        }
        .desktopFollowsRequest(DesktopApprovalTarget(kind: .watchRequest, id: request.id), in: store.approvals, gone: $gone)
        .task(id: [store.apiContextEpoch, readAttempt]) {
            await model.load(id: request.id, features: store.approvals.features, context: store.apiContext)
        }
    }

    @ViewBuilder
    private func content(_ detail: PrivacySubscriptionApprovalDetail) -> some View {
        let pending = detail.status == "pending"
        let confirmsTask = model.confirmsTask(store.approvals.features)
        if !pending {
            let status = DesktopWatchRequestCopy.status(detail, reviewed: request.reviewed)
            DesktopStatusCard(kind: status.0, title: status.1,
                              message: model.taskStillWaiting ? DesktopWatchRequestCopy.taskStillWaiting : nil)
                .accessibilityIdentifier("watch-request-outcome")
        }
        DesktopSection(title: "It watches for") {
            DesktopWatchText(text: detail.interpretedCondition.summary, identifier: "watch-request-condition")
        }
        if let estimate = detail.firingEstimate { firingEstimate(estimate, pending: pending) }
        if let task = detail.deliverTo {
            DesktopSection(title: "Delivers to a Claude scheduled task") {
                DesktopWatchText(text: DesktopWatchRequestCopy.task(task, requestPending: pending, confirmsTask: confirmsTask)
                    .joined(separator: "\n\n"), identifier: "watch-request-task")
            }
        }
        DesktopSection(title: "When it fires") {
            DesktopWatchText(text: DesktopWatchInstructionsText.describe(detail.instructions) ?? detail.reaction.instruction,
                             identifier: "watch-request-reaction")
        }
        DesktopSection(title: "Why") {
            DesktopWatchText(text: detail.workflow.purpose, identifier: "watch-request-purpose")
        }
        if let conclusion = privacyWatchCheckSentence(detail), let review = detail.privacyReview {
            DesktopWatchCheckSection(conclusion: conclusion, review: review)
        }
        DesktopSection(title: "Request") {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                ForEach(DesktopWatchRequestCopy.facts(detail), id: \.label) { fact in
                    LabeledContent(fact.label) { Text(fact.value).textSelection(.enabled) }
                        .font(DesktopDesignTokens.Typography.secondary)
                }
                if !detail.categories.isEmpty {
                    Text("Privacy categories: \(detail.categories.joined(separator: ", "))")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
            }
            .accessibilityIdentifier("watch-request-facts")
        }
        Text(DesktopWatchRequestCopy.agentTextNote)
            .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            .fixedSize(horizontal: false, vertical: true)
        if gone, pending, !model.deciding {
            DesktopRequestGoneCard()
        } else if model.answerable() {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
                Spacer()
                DesktopActionButton(title: "Don’t Allow", workingTitle: "Declining…", doneTitle: "Declined", showsFailure: false) {
                    try await decide(false)
                }
                .accessibilityIdentifier("watch-request-deny")
                DesktopActionButton(
                    title: DesktopWatchRequestCopy.approveTitle(confirmsTask: confirmsTask, stepUpRequired: model.stepUpRequired),
                    workingTitle: "Approving…", doneTitle: "Approved", primary: true, showsFailure: false
                ) {
                    try await decide(true)
                }
                .accessibilityIdentifier("watch-request-approve")
            }
        } else if pending {
            Text("This request expired before anyone decided it.")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
        }
    }

    private func firingEstimate(_ estimate: PrivacyWatchFiringEstimate, pending: Bool) -> some View {
        DesktopSection(title: "How often it might happen") {
            Text(DesktopWatchRequestCopy.estimate(estimate, pending: pending))
                .font(DesktopDesignTokens.Typography.body)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("watch-request-estimate")
            if !estimate.samples.isEmpty {
                Text("Recent examples").font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                DesktopRowGroup {
                    ForEach(Array(estimate.samples.enumerated()), id: \.offset) { index, sample in
                        if index > 0 { DesktopRowSeparator() }
                        let identity = sample.sourceId.flatMap { $0.isEmpty ? nil : store.sourceIdentity($0) }
                        if let document = Self.document(for: sample) {
                            DesktopListRow(
                                title: document.title, detail: identity?.name, art: identity?.art ?? DesktopIdentityArt(symbol: "doc.text"),
                                documentId: document.id,
                                action: { reading = document }
                            )
                            .accessibilityIdentifier("watch-example-\(index)")
                        } else {
                            DesktopListRow(title: sample.title.flatMap { $0.isEmpty ? nil : $0 } ?? "Example unavailable",
                                           detail: identity?.name, art: identity?.art)
                        }
                    }
                }
                .documentPictures(for: estimate.samples.compactMap { Self.document(for: $0)?.id })
            }
        }
    }

    static func document(for sample: PrivacyWatchFiringEstimate.Sample) -> DesktopDocumentSelection? {
        guard let id = sample.docId, !id.isEmpty else { return nil }
        let title = sample.title.flatMap { $0.isEmpty ? nil : $0 } ?? "Untitled"
        return DesktopDocumentSelection(id: id, title: title, originalURL: nil, itemId: sample.itemId.flatMap { $0.isEmpty ? nil : $0 })
    }

    /// Sends the decision. A refusal throws so the button shows it failed; the page says why.
    private func decide(_ approve: Bool) async throws {
        guard let context = store.apiContext else {
            throw DesktopAPIError.message("Your library isn’t connected. Try again once it is.")
        }
        await model.decide(approve: approve, id: request.id, features: store.approvals.features, context: context)
        await store.approvals.watchDecided(
            model.decided ? DesktopApprovalTarget(kind: .watchRequest, id: request.id) : nil, context: context
        )
        if let failure = model.failure { throw DesktopAPIError.message(failure) }
        if model.decided, !model.taskStillWaiting { dismiss() }
    }
}

// MARK: - A change to a watch

@MainActor @Observable
final class DesktopWatchChangeModel {
    private(set) var state: WatchInstructionsState?
    private(set) var failure: String?
    private(set) var deciding = false
    private(set) var decided = false
    /// The library takes this decision only on its web page.
    private(set) var webOnly = false
    private let fixed: Bool

    init(state: WatchInstructionsState? = nil) {
        self.state = state
        fixed = state != nil
    }

    func load(watchId: String, context: DesktopAPIContext?) async {
        guard !fixed, let context else { return }
        do {
            state = try await context.perform { try await DesktopApprovalCenter.watches($0).fetchInstructions(watchId: watchId) }
            failure = state?.change == nil ? "This change no longer waits: it was decided elsewhere or replaced." : nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "This change could not be opened. It may have been decided already.")
        }
    }

    /// Shows the change that took the place of the one being read, and says so.
    func replaced(watchId: String, context: DesktopAPIContext) async {
        await load(watchId: watchId, context: context)
        if failure == nil { failure = DesktopRequestCopy.changed }
    }

    func decide(_ decision: WatchInstructionsDecision, watchId: String, context: DesktopAPIContext) async {
        guard !deciding, let change = state?.change else { return }
        deciding = true
        defer { deciding = false }
        do {
            state = try await context.perform { api in
                try await DesktopApprovalCenter.watches(api).decideInstructions(
                    watchId: watchId, changeId: change.id, decision: decision, stepUp: DesktopStepUpBrowser.confirm
                )
            }
            failure = nil
            decided = true
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            switch error as? GatewayClient.Error {
            case .notFound?:
                failure = "This change no longer waits: it was decided elsewhere or replaced."
                decided = true
            case .forbidden?:
                // A library that predates deciding this from an app takes it only on its web page.
                webOnly = true
                failure = "Your library takes this decision only on its web page."
            default:
                if let refusal = StepUpRefusal(error) {
                    failure = "\(refusal.title). \(refusal.message)"
                } else {
                    failure = DesktopStepUpMessage.watch(error)
                        ?? DesktopPlainFailure.message(error, fallback: "This change could not be saved. Try again.")
                }
            }
        }
    }
}

/// A change an assistant asked for to what its watch does when it fires: the instructions now, the
/// ones it proposes, and Keep / Use New.
struct DesktopWatchChangeView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let change: DesktopWatchChange
    @State private var model: DesktopWatchChangeModel
    @State private var gone = false
    @State private var readAttempt: UInt64 = 0

    @MainActor init(change: DesktopWatchChange, model: DesktopWatchChangeModel? = nil) {
        self.change = change
        _model = State(initialValue: model ?? DesktopWatchChangeModel())
    }

    private var decidesHere: Bool {
        store.approvals.features.capabilities?.supportsWatchInstructionsDecide ?? true
    }

    var body: some View {
        DesktopPage(title: "Change “\(change.name)”?",
                    subtitle: "Its assistant asked to change what this watch does when it fires. Until you approve, it keeps doing what it does now.",
                    width: DesktopDesignTokens.Layout.readingWidth) {
            if let failure = model.failure {
                if model.state == nil {
                    DesktopInlineFailure(message: failure, retryTitle: "Try Again") { readAttempt &+= 1 }
                } else { DesktopInlineFailure(message: failure) }
            }
            if let state = model.state, let proposed = state.change, !model.decided {
                DesktopSection(title: "Now") {
                    DesktopWatchText(text: DesktopWatchInstructionsText.describe(state.current) ?? "No instructions.",
                                     identifier: "watch-change-current")
                }
                DesktopSection(title: "Proposed") {
                    DesktopWatchText(text: DesktopWatchInstructionsText.describe(proposed.proposed) ?? "Remove its instructions.",
                                     identifier: "watch-change-proposed")
                }
                if gone, !model.deciding {
                    DesktopRequestGoneCard()
                } else {
                    decision
                }
            } else if model.state == nil, model.failure == nil {
                DesktopLoadingRows(count: 2)
            }
        }
        .desktopFollowsRequest(DesktopApprovalTarget(kind: .watchChange, id: change.watchId), in: store.approvals, gone: $gone)
        // The assistant can ask for something else while the page is open.
        .onChange(of: store.approvals.watchChanges.first { $0.watchId == change.watchId }?.changeId) { _, asked in
            guard let asked, let shown = model.state?.change?.id, asked != shown, !model.deciding, !model.decided,
                  let context = store.apiContext else { return }
            Task { await model.replaced(watchId: change.watchId, context: context) }
        }
        .task(id: [store.apiContextEpoch, readAttempt]) { await model.load(watchId: change.watchId, context: store.apiContext) }
    }

    private var decision: some View {
                HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
                    Spacer()
                    if decidesHere, !model.webOnly {
                        DesktopActionButton(title: "Keep Current", workingTitle: "Saving…", doneTitle: "Kept", showsFailure: false) {
                            try await decide(.keep)
                        }
                        .accessibilityIdentifier("watch-change-keep")
                        DesktopActionButton(
                            title: "Use New Instructions", workingTitle: "Saving…", doneTitle: "Saved", primary: true, showsFailure: false
                        ) {
                            try await decide(.approve)
                        }
                        .accessibilityIdentifier("watch-change-approve")
                    } else {
                        Button("Open in Browser") { store.openWatchInBrowser(change.watchId) }.buttonStyle(DesktopButtonStyle(primary: true))
                            .accessibilityIdentifier("watch-change-browser")
                    }
                }
    }

    /// Sends the decision. A refusal throws so the button shows it failed; the page says why.
    private func decide(_ decision: WatchInstructionsDecision) async throws {
        guard let context = store.apiContext else {
            throw DesktopAPIError.message("Your library isn’t connected. Try again once it is.")
        }
        await model.decide(decision, watchId: change.watchId, context: context)
        await store.approvals.watchDecided(
            model.decided ? DesktopApprovalTarget(kind: .watchChange, id: change.watchId) : nil, context: context
        )
        if let failure = model.failure, !model.decided { throw DesktopAPIError.message(failure) }
        if model.decided, model.failure == nil { dismiss() }
    }
}

/// A block of an assistant's own words, selectable, on the elevated surface the held answer uses.
struct DesktopWatchText: View {
    let text: String
    let identifier: String

    var body: some View {
        Text(text).font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
            .accessibilityIdentifier(identifier)
    }
}

extension DesktopStepUpMessage {
    /// What a watch page says when the passkey confirmation it needed did not happen. `action` is what needed it.
    static func watch(_ error: Error, to action: String = "approve this") -> String? {
        switch error as? GatewayStepUpError {
        case .cancelled?, .notConfirmed?: "Your passkey is needed to \(action). Try again to confirm it’s you."
        case .unavailable?:
            "Your library’s security lock is on. \(action.prefix(1).uppercased() + action.dropFirst()) from the computer that keeps your library."
        case .unexpectedResponse?, nil: nil
        }
    }
}
