// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI
import UserNotifications

/// Everything waiting for the owner's answer: answers an assistant may not receive until approved,
/// assistants asking to connect and devices asking to join. The store hands it each new connection
/// through `follow(_:)`; while the app runs (menu-bar item included, with or without a window) it
/// polls that connection itself, so the sidebar badge and notifications stay current.
@MainActor @Observable
final class DesktopApprovalCenter {
    private(set) var answers: [PrivacyApprovalSummary] = []
    private(set) var connections: [AccessPendingRequest] = []
    private(set) var deviceRequests: [GatewayPairingApprovalRequest] = []
    private(set) var working: Set<String> = []
    var failure: String?

    /// Whether following a connection also polls it. Stores that do not start the runtime leave it off.
    var pollsAutomatically = false
    /// Posts a notification for a newly waiting item; the text never carries what was asked.
    var notify: @MainActor (String) -> Void = DesktopApprovalCenter.postNotification
    private var seen: Set<String> = []
    /// The kinds of item ("answer", "connection", "device") whose first list has arrived; what that
    /// first list holds was already waiting, so it is never announced.
    private var baselined: Set<String> = []
    private var context: DesktopAPIContext?
    private var watchTask: Task<Void, Never>?

    /// Forgets everything learned through the previous connection and, when polling, keeps the list
    /// current through `context` until the next one: every few seconds while something waits,
    /// every half minute otherwise.
    func follow(_ context: DesktopAPIContext?) {
        watchTask?.cancel()
        watchTask = nil
        reset()
        self.context = context
        guard pollsAutomatically, let context else { return }
        watchTask = Task { [weak self] in
            while !Task.isCancelled, context.isCurrent {
                guard let self else { return }
                await self.refresh(context: context)
                do { try await Task.sleep(for: .seconds(self.count > 0 ? 5 : 30)) } catch { return }
            }
        }
    }

    private func reset() {
        answers = []
        connections = []
        deviceRequests = []
        working = []
        seen = []
        baselined = []
        failure = nil
    }

    /// Shows these lists as current, as a refresh would. A nil list was not read and keeps what is
    /// shown. Expired items are left out, and an item is announced only when it appears after the
    /// first list of its kind.
    func apply(
        answers: [PrivacyApprovalSummary]? = nil,
        connections: [AccessPendingRequest]? = nil,
        deviceRequests: [GatewayPairingApprovalRequest]? = nil,
        now: Date = Date()
    ) {
        let millis = Int64(now.timeIntervalSince1970 * 1000)
        if let answers { self.answers = answers.filter { $0.status == .pending && $0.expiresAt > millis } }
        if let connections { self.connections = connections.filter { $0.expiresAt > millis } }
        if let deviceRequests {
            self.deviceRequests = deviceRequests.filter { $0.status == "pending" && $0.expiresAt > Double(millis) }
        }
        let supplied = Set([answers.map { _ in "answer" }, connections.map { _ in "connection" },
                            deviceRequests.map { _ in "device" }].compactMap { $0 })
        announceNewItems(quietKinds: supplied.subtracting(baselined))
        baselined.formUnion(supplied)
    }

    var count: Int {
        answers.count + connections.count + deviceRequests.count
    }

    func refresh(context: DesktopAPIContext) async {
        async let answerPage: PrivacyApprovalPage? = try? await context.perform { api in
            try await Self.privacy(api).listApprovals(status: "pending", limit: 50)
        }
        async let overview: DesktopAccessEnvelope? = try? await context.request("GET", "admin/access")
        async let devicePage: GatewayPairingApprovals? = try? await context.perform { try await $0.admin.pairingApprovals() }
        let (page, access, devices) = await (answerPage, overview, devicePage)
        guard !Task.isCancelled, context.isCurrent, self.context === context || self.context == nil else { return }
        apply(answers: page?.approvals, connections: access.map { $0.overview.pendingRequests ?? [] }, deviceRequests: devices?.items)
    }

    private func announceNewItems(quietKinds: Set<String>) {
        let current = Set(answers.map { "answer:\($0.id)" } + connections.map { "connection:\($0.id)" }
            + deviceRequests.map { "device:\($0.id)" })
        let fresh = current.subtracting(seen).filter { id in !quietKinds.contains { id.hasPrefix("\($0):") } }
        if !fresh.isEmpty {
            let message = if fresh.count > 1 { "\(fresh.count) things are waiting for your approval." }
            else if let id = fresh.first, id.hasPrefix("device:") { "A device is asking to use your library." }
            else if let id = fresh.first, id.hasPrefix("connection:") { "An assistant is asking to connect to your library." }
            else { "An assistant is waiting for your approval to receive an answer." }
            notify(message)
        }
        seen.formUnion(current)
    }

    func decideAnswer(_ id: String, approve: Bool, context: DesktopAPIContext) async -> Bool {
        working.insert(id)
        defer { working.remove(id) }
        do {
            try await context.perform { api in
                if approve { _ = try await Self.privacy(api).approve(id: id) } else { _ = try await Self.privacy(api).deny(id: id) }
            }
            failure = nil
            answers.removeAll { $0.id == id }
            await refresh(context: context)
            return true
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return false }
            failure = DesktopPlainFailure.message(error, fallback: approve
                ? "This answer could not be approved. It may have expired."
                : "This answer could not be declined. Try again.")
            await refresh(context: context)
            return false
        }
    }

    /// Answers a device's request to join. Returns the library's secure page when the owner's
    /// passkey is needed first.
    func decideDevice(_ request: GatewayPairingApprovalRequest, approve: Bool, context: DesktopAPIContext) async -> URL? {
        working.insert(request.requestId)
        defer { working.remove(request.requestId) }
        do {
            try await context.perform { try await $0.admin.decidePairingApproval(requestId: request.requestId, approve: approve) }
            failure = nil
            deviceRequests.removeAll { $0.requestId == request.requestId }
            await refresh(context: context)
            return nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return nil }
            if StepUpRefusal(error) == .required {
                await refresh(context: context)
                return context.api.admin.approvalPage(requestId: request.requestId)
            }
            failure = DesktopPlainFailure.message(error, fallback: "\(request.name) could not be answered. It may have expired.")
            await refresh(context: context)
            return nil
        }
    }

    static func privacy(_ api: DesktopAPI) -> PrivacyClient {
        PrivacyClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
    }

    static func postNotification(_ message: String) {
        // Notifications belong to the installed app; tests and unbundled runs have no notification centre.
        guard Bundle.main.bundleIdentifier != nil, Bundle.main.bundleURL.pathExtension == "app" else { return }
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = "Omnesis"
            content.body = message
            content.sound = .default
            center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
        }
    }
}

// MARK: - Waiting for you

/// The "Waiting for you" section the Assistants page opens with.
struct DesktopApprovalsSection: View {
    @Environment(DesktopStore.self) private var store
    @Binding var openedAnswer: PrivacyApprovalSummary?
    @Binding var openedConnection: AccessPendingRequest?

    private var approvals: DesktopApprovalCenter {
        store.approvals
    }

    var body: some View {
        if approvals.count > 0 {
            DesktopSection(title: "Waiting for you") {
                if let failure = approvals.failure { DesktopInlineFailure(message: failure) }
                DesktopRowGroup {
                    ForEach(Array(approvals.answers.enumerated()), id: \.element.id) { index, approval in
                        if index > 0 { DesktopRowSeparator() }
                        DesktopListRow(
                            title: "\(Self.assistantName(approval.externalAgent)) wants an answer",
                            detail: "Asked \(DesktopFriendlyDate.relative(Date(timeIntervalSince1970: Double(approval.createdAt) / 1000)) ?? "just now") · " +
                                Self.expiry(approval.expiresAt),
                            art: DesktopAssistantBrand.art(for: approval.externalAgent?.integrationSlug ?? approval.externalAgent?.displayName),
                            status: (.attention, "Needs you"),
                            action: { openedAnswer = approval }
                        ).accessibilityIdentifier("approval-answer-\(approval.id)")
                    }
                    ForEach(Array(approvals.connections.enumerated()), id: \.element.id) { index, request in
                        if index > 0 || !approvals.answers.isEmpty { DesktopRowSeparator() }
                        DesktopListRow(
                            title: "\(request.clientName) wants to connect",
                            detail: Self.expiry(request.expiresAt),
                            art: DesktopAssistantBrand.art(for: nil),
                            status: (.attention, "Needs you"),
                            action: { openedConnection = request }
                        ).accessibilityIdentifier("approval-connection-\(request.id)")
                    }
                }
                ForEach(approvals.deviceRequests) { request in DesktopDeviceJoinCard(request: request) }
            }
        }
    }

    static func assistantName(_ agent: PrivacyExternalAgent?) -> String {
        guard let agent, !agent.displayName.isEmpty else { return "An assistant" }
        return agent.displayName
    }

    static func expiry(_ expiresAt: Int64, now: Date = Date()) -> String {
        let minutes = Int((Double(expiresAt) / 1000 - now.timeIntervalSince1970) / 60)
        if minutes < 1 { return "expires in a moment" }
        if minutes < 60 { return "expires in \(minutes) min" }
        let hours = minutes / 60
        return hours == 1 ? "expires in 1 hour" : "expires in \(hours) hours"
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

    @MainActor init(approval: PrivacyApprovalSummary, model: DesktopHeldAnswerModel? = nil) {
        self.approval = approval
        _model = State(initialValue: model ?? DesktopHeldAnswerModel())
    }

    private var assistant: String {
        DesktopApprovalsSection.assistantName(model.detail?.externalAgent ?? approval.externalAgent)
    }

    var body: some View {
        DesktopPage(title: "\(assistant) is waiting", subtitle: "Approve only if you’re happy for \(assistant) to see this answer.",
                    width: DesktopDesignTokens.Layout.readingWidth) {
            if let failure = model.failure ?? store.approvals.failure {
                DesktopInlineFailure(message: failure)
            }
            if let detail = model.detail {
                DesktopSection(title: "It asked") {
                    Text(detail.question).font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("held-answer-question")
                }
                DesktopSection(title: "It would receive") {
                    DesktopAnswerText(text: detail.candidateAnswer ?? "Nothing yet.")
                        .font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
                        .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
                        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
                        .accessibilityIdentifier("held-answer-candidate")
                }
                Text(DesktopApprovalsSection.expiry(detail.expiresAt).prefix(1).uppercased() + DesktopApprovalsSection.expiry(detail.expiresAt).dropFirst())
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                HStack(spacing: DesktopDesignTokens.Space.small) {
                    Spacer()
                    Button("Deny") { decide(false) }.buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("held-answer-deny")
                    Button("Approve") { decide(true) }.buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("held-answer-approve")
                }.disabled(store.approvals.working.contains(approval.id) || !model.answerable())
            } else if model.failure == nil {
                DesktopLoadingRows(count: 2)
            }
        }
        .task(id: store.apiContextEpoch) { await model.load(id: approval.id, context: store.apiContext) }
    }

    private func decide(_ approve: Bool) {
        store.apiContext?.run { scope in
            if await store.approvals.decideAnswer(approval.id, approve: approve, context: scope) { dismiss() }
        }
    }
}
