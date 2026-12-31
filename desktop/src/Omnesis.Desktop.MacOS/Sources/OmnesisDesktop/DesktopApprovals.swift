// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
import SwiftUI

// MARK: - Waiting for you

/// The "Waiting for you" section the Assistants page opens with: answers, assistants asking to
/// connect, and watches asked for or asked to change. Devices wait on the Devices page.
struct DesktopApprovalsSection: View {
    @Environment(DesktopStore.self) private var store
    var title: String? = "Waiting for you"
    @Binding var openedAnswer: PrivacyApprovalSummary?
    @Binding var openedConnection: AccessPendingRequest?
    @Binding var openedWatch: DesktopWatchDecision?
    /// Whether the person turned Omnesis's notifications off, read when the section appears and again
    /// whenever Omnesis comes to the front, as after a visit to System Settings.
    var notificationsDenied: @MainActor () async -> Bool? = { await DesktopApprovalNotifications.shared.authorizationDenied() }
    var activations: NotificationCenter = .default
    @State private var notificationsOff = false
    @State private var activation = 0

    private var approvals: DesktopApprovalCenter {
        store.approvals
    }

    private enum Row: Identifiable {
        case connection(AccessPendingRequest), answer(PrivacyApprovalSummary), watch(DesktopWatchDecision)
        var id: String {
            switch self {
            case .connection(let request): "connection:\(request.id)"
            case .answer(let approval): "answer:\(approval.id)"
            case .watch(let decision): decision.id
            }
        }
    }

    private var rows: [Row] {
        approvals.connections.map(Row.connection) + approvals.answers.map(Row.answer)
            + approvals.watchRequests.map { .watch(.request($0)) } + approvals.watchChanges.map { .watch(.change($0)) }
    }

    var body: some View {
        if approvals.assistantCount > 0 || approvals.failure != nil {
            DesktopSection(title: title) {
                if let failure = approvals.failure { DesktopInlineFailure(message: failure) }
                if notificationsOff, approvals.assistantCount > 0 {
                    DesktopStatusStrip(
                        kind: .attention,
                        text: "Notifications are off for Omnesis, so requests only show here.",
                        actionTitle: "Turn On…",
                        identifier: "approval-notifications-off"
                    ) { DesktopApprovalNotifications.openSystemSettings() }
                }
                if !rows.isEmpty {
                    DesktopRowGroup {
                        ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                            if index > 0 { DesktopRowSeparator() }
                            self.row(row)
                        }
                    }
                }
            }
            .task(id: activation) { notificationsOff = await notificationsDenied() == true }
            .onReceive(activations.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in activation += 1 }
        }
    }

    @ViewBuilder
    private func row(_ row: Row) -> some View {
        switch row {
        case .connection(let request):
            DesktopListRow(
                title: "\(request.clientName) wants to connect",
                detail: Self.expirySentence(request.expiresAt),
                art: DesktopAssistantBrand.art(for: request.clientName),
                status: (.attention, "Needs you"),
                action: { openedConnection = request }
            ).accessibilityIdentifier("approval-connection-\(request.id)")
        case .answer(let approval):
            DesktopListRow(
                title: "\(Self.assistantName(approval.externalAgent)) wants an answer",
                detail: "Asked \(DesktopFriendlyDate.relative(Date(timeIntervalSince1970: Double(approval.createdAt) / 1000)) ?? "just now") · " +
                    Self.expiry(approval.expiresAt),
                art: DesktopAssistantBrand.art(for: approval.externalAgent),
                status: (.attention, "Needs you"),
                action: { openedAnswer = approval }
            ).accessibilityIdentifier("approval-answer-\(approval.id)")
        case .watch(let decision):
            switch decision {
            case .request(let request):
                DesktopListRow(
                    title: "\(Self.assistantName(request.integration)) wants a watch",
                    detail: request.interpretedCondition.summary + " · " + Self.expiry(request.expiresAt),
                    art: DesktopAssistantBrand.art(for: request.integration),
                    status: (.attention, "Needs you"),
                    action: { openedWatch = decision }
                ).accessibilityIdentifier("approval-watch-request-\(request.id)")
            case .change(let change):
                DesktopListRow(
                    title: "Change “\(change.name)”?",
                    detail: "Its assistant asked to change what it does when it fires",
                    art: DesktopIdentityArt(symbol: "eye"),
                    status: (.attention, "Needs you"),
                    action: { openedWatch = decision }
                ).accessibilityIdentifier("approval-watch-change-\(change.watchId)")
            }
        }
    }

    static func assistantName(_ agent: PrivacyExternalAgent?) -> String {
        guard let agent, !agent.displayName.isEmpty else { return "An assistant" }
        return agent.displayName
    }

    /// The expiry on its own line, where it starts the sentence.
    static func expirySentence(_ expiresAt: Int64, now: Date = Date()) -> String {
        let text = expiry(expiresAt, now: now)
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    static func expiry(_ expiresAt: Int64, now: Date = Date()) -> String {
        let minutes = Int((Double(expiresAt) / 1000 - now.timeIntervalSince1970) / 60)
        if minutes < 1 { return "expires in a moment" }
        if minutes < 60 { return "expires in \(minutes) min" }
        let hours = minutes / 60
        return hours == 1 ? "expires in 1 hour" : "expires in \(hours) hours"
    }
}

// MARK: - One request's page

/// What a page that decides one request says when the request is no longer what it showed.
enum DesktopRequestCopy {
    static let gone = "This request was already answered or has expired."
    static let changed = "This request changed while you were reading it. Look at it again before you decide."
}

/// Stands in place of the buttons once there is nothing left to decide.
struct DesktopRequestGoneCard: View {
    var body: some View {
        DesktopStatusCard(kind: .off, title: DesktopRequestCopy.gone).accessibilityIdentifier("request-gone")
    }
}

extension View {
    /// Tells when the request this page shows left its list: it was answered on another device, or its time ran out.
    /// One the list never held is not reported.
    func desktopFollowsRequest(
        _ target: DesktopApprovalTarget?, in approvals: DesktopApprovalCenter, gone: Binding<Bool>
    ) -> some View {
        modifier(DesktopRequestFollowing(target: target, approvals: approvals, gone: gone))
    }
}

private struct DesktopRequestFollowing: ViewModifier {
    let target: DesktopApprovalTarget?
    let approvals: DesktopApprovalCenter
    @Binding var gone: Bool
    @State private var seen: DesktopApprovalTarget?

    func body(content: Content) -> some View {
        let waiting = target.flatMap { approvals.stillWaits($0) ? $0 : nil }
        content.onChange(of: [target, waiting], initial: true) {
            if let waiting { seen = waiting }
            gone = target != nil && waiting == nil && seen == target
        }
    }
}

// MARK: - One held answer

@MainActor @Observable
final class DesktopHeldAnswerModel {
    private(set) var detail: PrivacyApprovalDetail?
    private(set) var failure: String?
    /// A model made with a detail shows only that detail and never reads one.
    private let fixed: Bool
    private var shownContext: DesktopAPIContext?

    init(detail: PrivacyApprovalDetail? = nil) {
        self.detail = detail
        fixed = detail != nil
    }

    /// Shows request `id` as read through `context`; what an earlier connection showed is dropped first.
    func load(id: String, context: DesktopAPIContext?) async {
        guard !fixed else { return }
        if shownContext !== context {
            detail = nil
            failure = nil
            shownContext = context
        }
        guard let context, detail == nil else { return }
        failure = nil
        do {
            let read = try await context.perform { try await DesktopApprovalCenter.privacy($0).getApproval(id: id) }
            guard shownContext === context else { return }
            detail = read
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error), shownContext === context else { return }
            failure = DesktopPlainFailure.message(error, fallback: "This request could not be opened. It may have expired.")
        }
    }

    /// Reads the request again before it is approved, since approving sends what the library holds and not what was
    /// shown. When that changed, shows what it says now and throws, for the owner to read it first.
    func confirm(id: String, context: DesktopAPIContext) async throws {
        guard !fixed, let shown = detail else { return }
        failure = nil
        let now: PrivacyApprovalDetail
        do {
            now = try await context.perform { try await DesktopApprovalCenter.privacy($0).getApproval(id: id) }
            try context.check()
        } catch {
            if !DesktopPlainFailure.isCancellation(error) {
                failure = DesktopPlainFailure.message(error, fallback: "This answer could not be approved. It may have expired.")
            }
            throw error
        }
        detail = now
        guard now.status == .pending else { throw DesktopAPIError.message(DesktopRequestCopy.gone) }
        guard now.externalAgent?.displayName == shown.externalAgent?.displayName, now.question == shown.question,
              now.candidateAnswer == shown.candidateAnswer, now.candidateCitations == shown.candidateCitations else {
            failure = DesktopRequestCopy.changed
            throw DesktopAPIError.message(DesktopRequestCopy.changed)
        }
    }

    /// Whether the request can still be answered: it is waiting and has not expired.
    func answerable(now: Date = Date()) -> Bool {
        guard let detail else { return false }
        return detail.status == .pending && Double(detail.expiresAt) / 1000 > now.timeIntervalSince1970
    }
}

/// One answer held for approval: what the assistant asked, what it would receive, and Approve / Deny.
struct DesktopHeldAnswerView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let approval: PrivacyApprovalSummary
    @State private var model: DesktopHeldAnswerModel
    @State private var gone = false
    @State private var deciding = false
    @State private var readAttempt: UInt64 = 0

    @MainActor init(approval: PrivacyApprovalSummary, model: DesktopHeldAnswerModel? = nil) {
        self.approval = approval
        _model = State(initialValue: model ?? DesktopHeldAnswerModel())
    }

    private var assistant: String {
        DesktopApprovalsSection.assistantName(model.detail?.externalAgent ?? approval.externalAgent)
    }

    /// Nothing is left to decide: it was answered, or its time ran out.
    private var over: Bool {
        !deciding && (gone || (model.detail != nil && !model.answerable()))
    }

    var body: some View {
        DesktopPage(title: over ? "\(assistant) asked a question" : "\(assistant) is waiting",
                    subtitle: over ? nil : "Approve only if you’re happy for \(assistant) to see this answer.",
                    width: DesktopDesignTokens.Layout.readingWidth) {
            if model.detail == nil, let failure = model.failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { readAttempt &+= 1 }
            } else if let failure = model.failure ?? store.approvals.failure {
                DesktopInlineFailure(message: failure)
            }
            if let detail = model.detail {
                DesktopSection(title: "It asked") {
                    Text(detail.question).font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("held-answer-question")
                }
                DesktopSection(title: "It would receive") {
                    DesktopAnswerText(text: detail.candidateAnswer ?? "Nothing yet.", showsDestinations: true)
                        .font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
                        .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
                        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
                        .accessibilityIdentifier("held-answer-candidate")
                }
                if !detail.candidateCitations.isEmpty { DesktopHeldAnswerSources(citations: detail.candidateCitations) }
                DesktopReviewedUnderRow(familyId: detail.review.policyFamilyId, name: detail.review.policyFamilyName)
                if gone, !deciding, detail.status == .pending {
                    DesktopRequestGoneCard()
                } else if model.answerable() {
                    Text(DesktopApprovalsSection.expiry(detail.expiresAt).prefix(1).uppercased() + DesktopApprovalsSection.expiry(detail.expiresAt).dropFirst())
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
                        Spacer()
                        DesktopActionButton(title: "Deny", workingTitle: "Denying…", doneTitle: "Denied", showsFailure: false) {
                            try await decide(false)
                        }
                        .accessibilityIdentifier("held-answer-deny")
                        DesktopActionButton(title: "Approve", workingTitle: "Approving…", doneTitle: "Approved", primary: true, showsFailure: false) {
                            try await decide(true)
                        }
                        .accessibilityIdentifier("held-answer-approve")
                    }
                } else {
                    Text(detail.status == .pending ? "This request expired before anyone decided it." : "This request was already decided.")
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                }
            } else if model.failure == nil {
                DesktopLoadingRows(count: 2)
            }
        }
        .desktopFollowsRequest(DesktopApprovalTarget(kind: .answer, id: approval.id), in: store.approvals, gone: $gone)
        .task(id: [store.apiContextEpoch, readAttempt]) { await model.load(id: approval.id, context: store.apiContext) }
    }

    /// Sends the answer. A refusal throws so the button shows it failed; the page says why.
    private func decide(_ approve: Bool) async throws {
        guard let context = store.apiContext else {
            throw DesktopAPIError.message("Your library isn’t connected. Try again once it is.")
        }
        deciding = true
        defer { deciding = false }
        if approve { try await model.confirm(id: approval.id, context: context) }
        guard await store.approvals.decideAnswer(approval.id, approve: approve, context: context) else {
            throw DesktopAPIError.message(store.approvals.failure ?? "This answer could not be decided. Try again.")
        }
        dismiss()
    }
}

// MARK: - Opening a waiting item

/// Opens the item a notification, the sidebar or an arrival asked for, once the page that decides it
/// is on screen and the item's list has been read.
struct DesktopApprovalOpening: ViewModifier {
    @Environment(DesktopStore.self) private var store
    let kinds: Set<DesktopApprovalKind>
    let open: (DesktopApprovalTarget) -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: store.approvals.opening, initial: true) { take() }
            .onChange(of: store.approvals.revision) { take() }
    }

    private func take() {
        if let target = store.approvals.takeOpening(kinds) { open(target) }
    }
}

extension View {
    func desktopOpensApprovals(_ kinds: Set<DesktopApprovalKind>, open: @escaping (DesktopApprovalTarget) -> Void) -> some View {
        modifier(DesktopApprovalOpening(kinds: kinds, open: open))
    }
}

// MARK: - Devices waiting

/// The devices waiting to join: sign-ins through the Omnesis account and computers on the owner's
/// Tailscale network.
struct DesktopWaitingDevices: View {
    @Environment(DesktopStore.self) private var store
    @Binding var opened: DesktopDevicePage?
    /// Off where the page already says what could not be checked or decided.
    var showsFailure = true

    var body: some View {
        if showsFailure, store.approvals.deviceCount > 0, let failure = store.approvals.failure { DesktopInlineFailure(message: failure) }
        ForEach(store.approvals.deviceRequests) { request in DesktopDeviceJoinCard(request: request, opened: $opened) }
        ForEach(store.approvals.joinRequests) { request in DesktopTailscaleJoinCard(request: request, opened: $opened) }
    }
}

/// A computer on the owner's Tailscale network asking to join as a collector.
struct DesktopTailscaleJoinCard: View {
    @Environment(DesktopStore.self) private var store
    let request: DesktopTailscaleJoinRequest
    @Binding var opened: DesktopDevicePage?

    var body: some View {
        DesktopStatusCard(
            kind: .attention,
            title: "\(request.name) wants to collect for your library",
            message: "\(request.computer) asks through Tailscale as \(request.login). Approve only if you are setting it up now.",
            icon: AnyView(DesktopIdentityIcon(art: DesktopIdentityArt(symbol: "desktopcomputer"), size: 26))
        ) {
            Button("Details") { opened = .join(request) }
                .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                .accessibilityLabel("Details of the request from \(request.name)")
                .accessibilityIdentifier("tailscale-join-\(request.id)")
            DesktopActionButton(title: "Deny", workingTitle: "Denying…", doneTitle: "Denied", showsFailure: false) {
                try await store.answerJoin(request, approve: false)
            }
            DesktopActionButton(title: "Approve", workingTitle: "Approving…", doneTitle: "Approved", primary: true, showsFailure: false) {
                try await store.answerJoin(request, approve: true)
            }
        }
    }
}

extension DesktopStore {
    /// Answers a computer that asks to collect. Throws why it could not be answered.
    func answerJoin(_ request: DesktopTailscaleJoinRequest, approve: Bool) async throws {
        guard let context = apiContext else {
            throw DesktopAPIError.message("Your library isn’t connected. Try again once it is.")
        }
        guard await approvals.decideJoin(request, approve: approve, context: context) else {
            throw DesktopAPIError.message(approvals.failure ?? "\(request.name) could not be answered. Try again.")
        }
    }
}

extension DesktopApprovalCenter {
    /// The page of the device or computer a notification led to, while it still asks.
    func devicePage(_ target: DesktopApprovalTarget) -> DesktopDevicePage? {
        switch target.kind {
        case .device: deviceRequests.first { $0.requestId == target.id }.map(DesktopDevicePage.request)
        case .tailscaleJoin: joinRequests.first { $0.id == target.id }.map(DesktopDevicePage.join)
        default: nil
        }
    }
}
