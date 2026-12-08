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

@MainActor @Observable
final class DesktopWatchRequestModel {
    private(set) var detail: PrivacySubscriptionApprovalDetail?
    private(set) var failure: String?
    private(set) var deciding = false
    private(set) var decided = false
    /// A model made with a detail shows only that detail and never reads one.
    private let fixed: Bool

    init(detail: PrivacySubscriptionApprovalDetail? = nil) {
        self.detail = detail
        fixed = detail != nil
    }

    func load(id: String, context: DesktopAPIContext?) async {
        guard !fixed, let context else { return }
        do {
            detail = try await context.perform { try await DesktopApprovalCenter.privacy($0).getSubscriptionApproval(id: id) }
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "This watch request could not be opened. It may have expired.")
        }
    }

    /// Whether approving also confirms the Claude task the assistant named as the watch's destination.
    func confirmsTask(_ features: DesktopApprovalFeatures) -> Bool {
        detail?.deliverTo?.awaitingOwner == true && features.capabilities?.supportsWatchTaskConfirm == true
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
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            let latest = try? await context.perform { try await DesktopApprovalCenter.privacy($0).getSubscriptionApproval(id: id) }
            if let latest, latest.status != "pending" {
                detail = latest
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
}

/// One watch an assistant asked for: what it watches, what happens when it fires, and Approve / Deny.
struct DesktopWatchRequestView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let request: PrivacySubscriptionApprovalSummary
    @State private var model: DesktopWatchRequestModel

    @MainActor init(request: PrivacySubscriptionApprovalSummary, model: DesktopWatchRequestModel? = nil) {
        self.request = request
        _model = State(initialValue: model ?? DesktopWatchRequestModel())
    }

    private var assistant: String {
        DesktopApprovalsSection.assistantName(model.detail?.integration ?? request.integration)
    }

    var body: some View {
        DesktopPage(title: "\(assistant) wants a watch",
                    subtitle: "Approve only if you want \(assistant) to hear when this happens in your library.",
                    width: DesktopDesignTokens.Layout.readingWidth) {
            if let failure = model.failure { DesktopInlineFailure(message: failure) }
            if let detail = model.detail {
                DesktopSection(title: "It watches for") {
                    DesktopWatchText(text: detail.interpretedCondition.summary, identifier: "watch-request-condition")
                }
                DesktopSection(title: "When it fires") {
                    DesktopWatchText(text: DesktopWatchInstructionsText.describe(detail.instructions) ?? detail.reaction.instruction,
                                     identifier: "watch-request-reaction")
                }
                DesktopSection(title: "Why") {
                    DesktopWatchText(text: detail.workflow.purpose, identifier: "watch-request-purpose")
                }
                if model.confirmsTask(store.approvals.features), let task = detail.deliverTo {
                    DesktopSection(title: "Claude task") {
                        DesktopWatchText(text: "It sends each firing to the Claude task \(task.triggerId). Approving confirms that task too.",
                                         identifier: "watch-request-task")
                    }
                }
                if model.decided {
                    DesktopStatusCard(kind: detail.status == "approved" ? .ready : .off,
                                      title: detail.status == "approved" ? "Watch approved." : "Watch declined.")
                } else {
                    Text(DesktopApprovalsSection.expiry(detail.expiresAt).prefix(1).uppercased()
                        + DesktopApprovalsSection.expiry(detail.expiresAt).dropFirst())
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        Spacer()
                        Button("Deny") { decide(false) }.buttonStyle(DesktopButtonStyle())
                            .accessibilityIdentifier("watch-request-deny")
                        Button(model.confirmsTask(store.approvals.features) ? "Approve Watch and Task" : "Approve Watch") { decide(true) }
                            .buttonStyle(DesktopButtonStyle(primary: true))
                            .accessibilityIdentifier("watch-request-approve")
                    }.disabled(model.deciding || !model.answerable())
                }
            } else if model.failure == nil {
                DesktopLoadingRows(count: 3)
            }
        }
        .task(id: store.apiContextEpoch) { await model.load(id: request.id, context: store.apiContext) }
    }

    private func decide(_ approve: Bool) {
        store.apiContext?.run { scope in
            await model.decide(approve: approve, id: request.id, features: store.approvals.features, context: scope)
            await store.approvals.watchDecided(context: scope)
            if model.decided, model.failure == nil { dismiss() }
        }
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
            if let failure = model.failure { DesktopInlineFailure(message: failure) }
            if let state = model.state, let proposed = state.change, !model.decided {
                DesktopSection(title: "Now") {
                    DesktopWatchText(text: DesktopWatchInstructionsText.describe(state.current) ?? "No instructions.",
                                     identifier: "watch-change-current")
                }
                DesktopSection(title: "Proposed") {
                    DesktopWatchText(text: DesktopWatchInstructionsText.describe(proposed.proposed) ?? "Remove its instructions.",
                                     identifier: "watch-change-proposed")
                }
                HStack(spacing: DesktopDesignTokens.Space.small) {
                    Spacer()
                    if decidesHere, !model.webOnly {
                        Button("Keep Current") { decide(.keep) }.buttonStyle(DesktopButtonStyle())
                            .accessibilityIdentifier("watch-change-keep")
                        Button("Use New Instructions") { decide(.approve) }.buttonStyle(DesktopButtonStyle(primary: true))
                            .accessibilityIdentifier("watch-change-approve")
                    } else {
                        Button("Open in Browser") { store.openPortal() }.buttonStyle(DesktopButtonStyle(primary: true))
                            .accessibilityIdentifier("watch-change-browser")
                    }
                }.disabled(model.deciding)
            } else if model.state == nil, model.failure == nil {
                DesktopLoadingRows(count: 2)
            }
        }
        .task(id: store.apiContextEpoch) { await model.load(watchId: change.watchId, context: store.apiContext) }
    }

    private func decide(_ decision: WatchInstructionsDecision) {
        store.apiContext?.run { scope in
            await model.decide(decision, watchId: change.watchId, context: scope)
            await store.approvals.watchDecided(context: scope)
            if model.decided, model.failure == nil { dismiss() }
        }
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
    /// What a watch page says when the passkey confirmation it needed did not happen.
    static func watch(_ error: Error) -> String? {
        switch error as? GatewayStepUpError {
        case .cancelled?, .notConfirmed?: "Your passkey is needed to approve this. Try again to confirm it’s you."
        case .unavailable?: "Your library’s security lock is on. Approve this from the computer that keeps your library."
        case .unexpectedResponse?, nil: nil
        }
    }
}
