// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

@available(iOS 17.0, *)
struct PrivacySubscriptionApprovalRow: View {
    let approval: PrivacySubscriptionApprovalSummary

    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.md) {
            Image(systemName: "dot.radiowaves.left.and.right")
                .font(.system(size: 14))
                .foregroundStyle(Theme.warning)
                .frame(width: 26, height: 26)
                .background(Theme.warning.opacity(0.13))
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.small))
            VStack(alignment: .leading, spacing: 4) {
                Text("\(externalAgentNarrativeName(approval.integration)) wants a standing watch")
                    .scaledFont(size: 14, weight: .semibold)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(approval.interpretedCondition.summary)
                    .scaledFont(size: 11)
                    .foregroundStyle(Theme.textSecondary)
                    .lineLimit(2)
                let display = privacyWatchDecisionDisplay(privacyWatchDecision(approval))
                PrivacyChip(text: display.label, tone: display.tone)
                    .accessibilityIdentifier("privacy-watch-request-decision")
                Text(subscriptionRelativeDate(approval.createdAt))
                    .scaledFont(size: 10)
                    .foregroundStyle(Theme.textMuted)
            }
            Spacer(minLength: Theme.Spacing.sm)
            Image(systemName: "chevron.right")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(Theme.textMuted)
                .padding(.top, 5)
        }
        .padding(.vertical, Theme.Spacing.sm)
        .contentShape(Rectangle())
    }
}

@available(iOS 17.0, *)
struct PrivacySubscriptionApprovalDetailView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    let approvalId: String
    let onResolved: () -> Void
    @State private var detail: PrivacySubscriptionApprovalDetail?
    @State private var loading = true
    @State private var loadError: Error?
    @State private var actionError: Error?
    @State private var busy: String?
    @State private var gate = PrivacyApprovalRequestGate()
    @State private var loadedClient: PrivacyClient?
    /// Approving will ask for the owner's passkey on the gateway's page.
    @State private var stepUpRequired = false
    /// Other connections that may ask about the task’s firings.
    @State private var askChoices: [WatchAskConnection] = []
    @State private var askGrantId: String?
    @State private var taskBusy: PrivacyWatchTaskAction?
    /// Why the last answer on the task did not go through.
    @State private var taskMessage: String?
    private let isPreview: Bool

    init(approvalId: String, onResolved: @escaping () -> Void) {
        self.approvalId = approvalId
        self.onResolved = onResolved
        self.isPreview = false
    }

    #if DEBUG
    init(
        previewDetail: PrivacySubscriptionApprovalDetail? = nil,
        previewLoading: Bool = false,
        previewLoadError: Error? = nil,
        previewActionError: Error? = nil,
        previewStepUpRequired: Bool = false
    ) {
        self.approvalId = previewDetail?.id ?? "preview-subscription-approval"
        self._stepUpRequired = State(initialValue: previewStepUpRequired)
        self.onResolved = {}
        self._detail = State(initialValue: previewDetail)
        self._loading = State(initialValue: previewLoading)
        self._loadError = State(initialValue: previewLoadError)
        self._actionError = State(initialValue: previewActionError)
        self.isPreview = true
    }
    #endif

    var body: some View {
        Group {
            // A re-read keeps the request on screen; only the first read, with
            // nothing to show yet, is a loading screen.
            if loading, detail == nil {
                ProgressView("Loading watch request…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let loadError, detail == nil {
                GatewayErrorView(
                    context: "load the watch request",
                    error: loadError,
                    onRetry: { Task { await load() } }
                )
            } else if let detail {
                ScrollView {
                    VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                        PrivacyWatchRequestHeader(detail: detail)
                        if detail.status == "pending" {
                            privacyBanner
                        } else {
                            decidedBanner(detail)
                        }
                        if let task = detail.deliverTo {
                            PrivacyWatchTaskSection(
                                task: task,
                                requestPending: detail.status == "pending",
                                actions: taskActions(detail),
                                choices: askChoices,
                                askGrantId: $askGrantId,
                                locked: busy != nil,
                                onAction: { action in Task { await answerTask(action, task: task) } }
                            )
                        }
                        if let estimate = detail.firingEstimate {
                            trustedTextSection(title: "Expected activity", text: estimate.explanation)
                            let titles = estimate.samples.compactMap(\.title)
                            if !titles.isEmpty {
                                trustedTextSection(
                                    title: "Examples from replay",
                                    text: titles.joined(separator: "\n")
                                )
                            }
                        }
                        trustedTextSection(
                            title: "What to watch for",
                            text: detail.condition.description
                        )
                        if let purpose = statedPurpose(detail) {
                            trustedTextSection(title: "What the agent says it is for", text: purpose)
                        }
                        if let instructions = detail.instructions {
                            trustedTextSection(
                                title: "What the agent will do when it fires",
                                text: instructions.instructions ?? "No instructions.",
                                footnote: [
                                    instructions.prefer?.text,
                                    "The agent's own words. It reads them only by asking Omnesis about a firing, "
                                        + "and changing them asks you again.",
                                ].compactMap(\.self).joined(separator: " ")
                            )
                        }
                        if let review = detail.privacyReview {
                            PrivacyWatchCheckCard(review: review)
                        }
                        trustedTextSection(
                            title: "What the agent says it will do",
                            text: detail.reaction.instruction,
                            footnote: "Exact subscriber-authored text. Omnesis never adds private data to this instruction."
                        )
                        metadata(detail)
                        if let actionError {
                            Label(
                                subscriptionActionFailure(actionError),
                                systemImage: "exclamationmark.triangle"
                            )
                            .scaledFont(size: 12)
                            .foregroundStyle(Theme.warning)
                        } else if let loadError {
                            Label(
                                "Refresh failed: \(GatewayErrorView.classify(loadError).title)",
                                systemImage: "exclamationmark.triangle"
                            )
                            .scaledFont(size: 12)
                            .foregroundStyle(Theme.warning)
                        }
                        if detail.status == "pending" {
                            actionButtons(confirmsTask: detail.deliverTo?.awaitingOwner == true)
                        }
                    }
                    .padding(Theme.Spacing.lg)
                }
            }
        }
        .navigationTitle(
            (detail?.revision ?? 1) > 1
                ? "Watch revision \(detail?.revision ?? 1)"
                : "Watch request"
        )
        .navigationBarTitleDisplayMode(.inline)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
        .background(Theme.bgPrimary.ignoresSafeArea())
        .task(id: store.privacy.map(ObjectIdentifier.init)) {
            guard !isPreview else { return }
            gate.invalidate()
            busy = nil
            // Another gateway's request is not this one: only a new client
            // clears what is shown.
            if loadedClient !== store.privacy { detail = nil }
            await load(showsProgress: detail == nil)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { refresh() }
        }
        .onChange(of: store.notificationRouter.approvalRevision) { _, _ in refresh() }
        .onDisappear { gate.invalidate() }
    }

    /// The purpose the app gave when it asked, when it gave one.
    private func statedPurpose(_ detail: PrivacySubscriptionApprovalDetail) -> String? {
        let purpose = detail.workflow.purpose.trimmingCharacters(in: .whitespacesAndNewlines)
        return purpose.isEmpty ? nil : purpose
    }

    private var privacyBanner: some View {
        Label(
            "This integration can learn that the condition occurred only once you approve. "
                + "Documents, titles, people, content, and private evidence stay inside Omnesis.",
            systemImage: "shield.lefthalf.filled"
        )
        .scaledFont(size: 12)
        .foregroundStyle(Theme.warning)
        .padding(Theme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.warning.opacity(0.1))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    private func trustedTextSection(
        title: String,
        text: String,
        footnote: String? = nil
    )
        -> some View {
        FlatSection(title) {
            Text(text)
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(Theme.Spacing.md)
                .background(Theme.bgSecondary)
                .overlay {
                    RoundedRectangle(cornerRadius: Theme.Radius.medium)
                        .stroke(Theme.border, lineWidth: 1)
                }
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
            if let footnote {
                Text(footnote)
                    .scaledFont(size: 11)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
    }

    /// Approve and deny. A request showing a task waiting for the owner
    /// approves the watch and the task together.
    private func actionButtons(confirmsTask: Bool) -> some View {
        VStack(spacing: Theme.Spacing.sm) {
            Button {
                Task { await resolve(approve: true, confirmTask: confirmsTask) }
            } label: {
                Group {
                    if busy == "approve" {
                        ProgressView()
                    } else {
                        Text(watchApprovalButtonLabel(confirmsTask: confirmsTask, stepUpRequired: stepUpRequired))
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(busy != nil)
            if stepUpRequired {
                Text("Approving opens your gateway's own page, where your passkey confirms it.")
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            Button("Don’t allow", role: .destructive) {
                Task { await resolve(approve: false) }
            }
            .buttonStyle(.bordered)
            .frame(maxWidth: .infinity)
            .disabled(busy != nil)
        }
    }

    /// The answers on a task still waiting once the request is decided, where
    /// the gateway takes them from this app.
    private func taskActions(_ detail: PrivacySubscriptionApprovalDetail) -> PrivacyWatchTaskActionsState? {
        guard watchTaskActionsOffered(
            task: detail.deliverTo,
            requestStatus: detail.status,
            capabilities: store.statusSnapshot?.capabilities
        ) else { return nil }
        return PrivacyWatchTaskActionsState(busy: taskBusy, message: taskMessage)
    }

    /// Confirm or remove the watch's Claude task, then re-read the request so
    /// the section shows what the gateway now holds: a re-read also settles a
    /// lost response, and a task that no longer waits drops its answers.
    private func answerTask(_ action: PrivacyWatchTaskAction, task: PrivacyWatchTaskDestination) async {
        guard taskBusy == nil, busy == nil, let client = store.watches else { return }
        taskBusy = action
        taskMessage = nil
        do {
            switch action {
            case .confirm:
                try await client.confirmWatchTask(watchId: task.watchId, askGrantId: askGrantId, stepUp: StepUpSystemBrowser.confirm)
            case .remove:
                try await client.removeWatchTask(watchId: task.watchId, awaitingHookId: task.hookId)
            }
        } catch is CancellationError {
            taskBusy = nil
            return
        } catch {
            taskMessage = watchTaskActionFailure(error)
        }
        taskBusy = nil
        await load(showsProgress: false)
        await store.refreshPrivacyPendingCount()
    }

    /// Re-reads the request on returning to the app and on every signal,
    /// keeping it on screen meanwhile: a reconnect must not blank a request
    /// the owner is reading.
    private func refresh() {
        guard !isPreview, busy == nil, taskBusy == nil else { return }
        Task { await load(showsProgress: detail == nil) }
    }

    /// `showsProgress` false keeps the page on screen while it is re-read.
    private func load(showsProgress: Bool = true) async {
        guard let request = gate.beginLoad(resolutionInFlight: busy != nil) else { return }
        if showsProgress { loading = true }
        loadError = nil
        defer {
            if gate.owns(request) {
                gate.finishLoad(request)
                loading = false
            }
        }
        guard let client = store.privacy else {
            loadError = URLError(.cannotConnectToHost)
            return
        }
        do {
            let loaded = try await client.getSubscriptionApproval(id: approvalId)
            guard !Task.isCancelled, gate.owns(request), store.privacy === client else { return }
            if detail?.deliverTo != loaded.deliverTo || loadedClient !== client {
                askChoices = []
                askGrantId = nil
            }
            detail = loaded
            loadedClient = client
            loadError = nil
            let requiresStepUp = await watchApprovalStepUpRequired(
                client,
                supported: store.watchApprovalStepUpEnabled
            )
            guard gate.owns(request), store.privacy === client else { return }
            stepUpRequired = requiresStepUp
            if let task = loaded.deliverTo, task.awaitingOwner, let watches = store.watches,
               let options = try? await watches.watchTaskOptions(watchId: task.watchId),
               gate.owns(request), store.watches === watches, busy == nil, taskBusy == nil {
                askChoices = options.choices(for: task)
                if !askChoices.contains(where: { $0.grantId == askGrantId }) { askGrantId = nil }
            }
        } catch {
            if gate.owns(request), store.privacy === client { loadError = error }
        }
    }

    private func resolve(approve: Bool, confirmTask: Bool = false) async {
        guard busy == nil, detail?.status == "pending" else { return }
        guard let client = store.privacy else {
            actionError = URLError(.cannotConnectToHost)
            return
        }
        guard loadedClient === client else {
            await load()
            return
        }
        let request = gate.beginResolution()
        busy = approve ? "approve" : "deny"
        actionError = nil
        defer { if gate.owns(request) { busy = nil } }
        do {
            let outcome = try await resolveSubscriptionApprovalAndReconcile(
                resolve: {
                    if approve {
                        try await client.approveSubscription(
                            id: approvalId,
                            confirmTask: confirmTask,
                            askGrantId: askGrantId,
                            stepUp: store.watchApprovalStepUpEnabled ? StepUpSystemBrowser.confirm : nil
                        )
                    } else {
                        try await client.denySubscription(id: approvalId)
                    }
                },
                reload: {
                    try await client.getSubscriptionApproval(id: approvalId)
                }
            )
            guard gate.owns(request), store.privacy === client else { return }
            switch outcome {
            case .accepted:
                onResolved()
                dismiss()
            case .reconciled(let latest):
                detail = latest
                onResolved()
                dismiss()
            case .failed(let error, let latest):
                if let latest { detail = latest }
                // Closing the passkey page is a choice, not a failure.
                actionError = (error as? GatewayStepUpError) == .cancelled ? nil : error
            }
        } catch is CancellationError {
            return
        } catch {
            if gate.owns(request), store.privacy === client { actionError = error }
        }
    }
}

/// The parts of the request page that read only the request.
@available(iOS 17.0, *)
extension PrivacySubscriptionApprovalDetailView {
    /// What was decided, once the request no longer waits.
    @ViewBuilder
    private func decidedBanner(_ detail: PrivacySubscriptionApprovalDetail) -> some View {
        if let sentence = watchApprovalDecidedSentence(detail) {
            Label(sentence, systemImage: detail.status == "approved" ? "checkmark.circle" : "xmark.circle")
                .scaledFont(size: 13, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .padding(Theme.Spacing.md)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.bgSecondary)
                .overlay {
                    RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1)
                }
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
                .accessibilityIdentifier("watch-request-decided")
        }
    }

    private func metadata(_ detail: PrivacySubscriptionApprovalDetail) -> some View {
        FlatSection("Approval envelope") {
            metadataRow("Owner", detail.integration.displayName)
            if let device = detail.integrationDevice {
                metadataRow("Owner device", device.name)
            } else if let connection = detail.connection {
                metadataRow("Connected app", connection.name)
            }
            metadataRow("Workflow", detail.workflow.name)
            metadataRow("Workflow handle", shortSubscriptionId(detail.workflowHandle))
            metadataRow("Disclosure", detail.interpretedCondition.pushDetail)
            metadataRow("Expires", detail.expiresAt > 0 ? subscriptionDate(detail.expiresAt) : "Never")
            metadataRow("Revision", detail.revision.formatted())
            metadataRow("Policy", shortSubscriptionId(detail.policyRevision))
            if !detail.categories.isEmpty {
                metadataRow("Categories", detail.categories.joined(separator: ", "))
            }
        }
    }

    private func metadataRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .top) {
            Text(label).foregroundStyle(Theme.textSecondary)
            Spacer()
            Text(value)
                .foregroundStyle(Theme.textPrimary)
                .multilineTextAlignment(.trailing)
        }
        .scaledFont(size: 12)
    }
}

/// Why a decision did not go through.
func subscriptionActionFailure(_ error: Error) -> String {
    subscriptionStepUpGuidance(error) ?? "Request failed: \(GatewayErrorView.classify(error).title)"
}

@available(iOS 17.0, *)
extension AppStore {
    /// Whether approving a watch request should tell the gateway this app
    /// runs the passkey step-up. False until `/status` has been read, and on
    /// a gateway that does not guard watch approvals, which then sees exactly
    /// the requests an older app sends.
    var watchApprovalStepUpEnabled: Bool {
        statusSnapshot?.capabilities.supportsWatchApprovalStepUp ?? false
    }
}

private func subscriptionRelativeDate(_ millis: Int64) -> String {
    Date(timeIntervalSince1970: TimeInterval(millis) / 1000).formatted(.relative(presentation: .named))
}

#if DEBUG
#Preview("Watch approval — high activity") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(previewDetail: PreviewMocks.subscriptionApprovalHighRateDetail)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Watch approval — incomplete replay") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(previewDetail: PreviewMocks.subscriptionApprovalIncompleteReplayDetail)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - pending") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(previewDetail: PreviewMocks.subscriptionApprovalDetail)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - passkey") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewDetail: PreviewMocks.subscriptionApprovalDetail,
            previewStepUpRequired: true
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - revision") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewDetail: PreviewMocks.subscriptionApprovalRevisionDetail
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - connected app") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewDetail: PreviewMocks.subscriptionApprovalConnectionDetail
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - policy allowed") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewDetail: PreviewMocks.subscriptionApprovalPolicyAllowedDetail
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - policy asked") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewDetail: PreviewMocks.subscriptionApprovalPolicyAskedDetail
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - policy refused") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewDetail: PreviewMocks.subscriptionApprovalPolicyRefusedDetail
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - Claude task") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewDetail: PreviewMocks.subscriptionApprovalClaudeTaskDetail
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - Claude task still waiting") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewDetail: PreviewMocks.subscriptionApprovalClaudeTaskApprovedDetail
        )
    }
    .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotWatchTaskConfirm))
    .omnesisColorScheme()
}

#Preview("Subscription approval - Claude task, portal only") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewDetail: PreviewMocks.subscriptionApprovalClaudeTaskApprovedDetail
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - loading") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(previewLoading: true)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - error") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewLoadError: URLError(.cannotConnectToHost)
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Subscription approval - action failure") {
    NavigationStack {
        PrivacySubscriptionApprovalDetailView(
            previewDetail: PreviewMocks.subscriptionApprovalDetail,
            previewActionError: URLError(.cannotConnectToHost)
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#endif
#endif
