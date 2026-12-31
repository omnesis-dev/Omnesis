// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A single approval opened by id. Kept so a link minted before the review card
/// moved onto the landing feed — a push notification, a bookmark — still lands
/// on the decision it names.
@available(iOS 17.0, *)
struct PrivacyApprovalRoute: View {
    @Environment(AppStore.self) private var store

    let approvalId: String
    let onResolved: (String) -> Void

    @State private var detail: PrivacyApprovalDetail?
    @State private var awaitingInitialLoad = true
    @State private var loadError: Error?
    @State private var actionError: String?
    @State private var busy: String?
    @State private var resolution: PrivacyResolutionCopy?
    @State private var gate = PrivacyApprovalRequestGate()
    @State private var refreshState = PrivacyApprovalRefreshState()
    @State private var refreshRequested = false
    @State private var refreshTask: Task<Void, Never>?

    private var loading: Bool {
        awaitingInitialLoad || gate.loading
    }

    private let isPreview: Bool

    init(approvalId: String, onResolved: @escaping (String) -> Void = { _ in }) {
        self.approvalId = approvalId
        self.onResolved = onResolved
        self.isPreview = false
    }

    #if DEBUG
    init(
        previewDetail: PrivacyApprovalDetail? = nil,
        previewLoading: Bool = false,
        previewLoadError: Error? = nil
    ) {
        self.approvalId = previewDetail?.id ?? "preview-approval"
        self.onResolved = { _ in }
        self._detail = State(initialValue: previewDetail)
        self._awaitingInitialLoad = State(initialValue: previewLoading)
        self._loadError = State(initialValue: previewLoadError)
        self.isPreview = true
    }
    #endif

    var body: some View {
        content
            .navigationTitle("Review")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .task {
                guard !isPreview else { return }
                await load()
            }
            .onChange(of: store.notificationRouter.approvalRevision) { _, _ in requestRefresh() }
            .rereadsWhileShown(enabled: !isPreview && detail?.status == .pending && resolution == nil) { requestRefresh() }
            .onDisappear {
                refreshTask?.cancel()
                refreshRequested = false
                gate.invalidate()
            }
    }

    @ViewBuilder
    private var content: some View {
        if loading, detail == nil {
            LoadingSkeleton(style: .detail).page
        } else if let loadError, detail == nil {
            GatewayErrorView(
                context: "load the review",
                error: loadError,
                onRetry: requestRefresh
            )
        } else if let detail {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    if let resolution {
                        PrivacyBanner(
                            text: "\(resolution.title) — \(resolution.message)",
                            tone: resolution.ok ? .ok : .warning
                        )
                    }
                    if let policy = detail.review.reviewedPolicy {
                        PrivacyReviewedUnderRow(policy: policy)
                            .padding(Theme.Spacing.md)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Theme.bgSecondary)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
                    }
                    if detail.status == .pending, resolution == nil {
                        PrivacyReviewCard(
                            review: PrivacyPendingReview(detail: detail),
                            busy: busy,
                            error: actionError,
                            onApprove: { resolve(approve: true) },
                            onDeny: { resolve(approve: false) }
                        )
                        .controlSize(.large)
                    } else {
                        decidedNotice(detail)
                    }
                }
                .padding(.horizontal, Theme.Spacing.lg)
                .padding(.top, Theme.Spacing.sm)
                .padding(.bottom, Theme.Spacing.xl)
            }
            .defaultScrollAnchor(detail.status == .pending ? .bottom : .top)
        }
    }

    private func decidedNotice(_ detail: PrivacyApprovalDetail) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text("This review is already decided.")
                .scaledFont(size: 14, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
            NavigationLink(
                value: PrivacyRoute.exchange(
                    conversationId: detail.conversationId,
                    taskId: detail.taskId
                )
            ) {
                Label("See what happened", systemImage: "arrow.right.circle")
                    .scaledFont(size: 13, weight: .semibold)
            }
            .foregroundStyle(Theme.accent)
        }
        .padding(Theme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bgSecondary)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    private func requestRefresh() {
        guard !isPreview else { return }
        refreshRequested = true
        guard !loading, busy == nil,
              let generation = gate.beginLoad(resolutionInFlight: false) else { return }
        refreshTask = Task { await load(generation: generation) }
    }

    private func load(generation requestedGeneration: Int? = nil) async {
        guard !Task.isCancelled else { return }
        guard let generation = requestedGeneration ?? gate.beginLoad(resolutionInFlight: busy != nil) else {
            refreshRequested = true
            return
        }
        guard gate.owns(generation) else { return }
        refreshRequested = false
        guard let client = store.privacy else {
            if gate.owns(generation) {
                awaitingInitialLoad = false
                gate.finishLoad(generation)
                loadError = URLError(.cannotConnectToHost)
            }
            return
        }
        defer {
            if gate.owns(generation) {
                awaitingInitialLoad = false
                gate.finishLoad(generation)
                if refreshRequested { requestRefresh() }
            }
        }
        do {
            let loaded = try await client.getApproval(id: approvalId)
            guard !Task.isCancelled, gate.owns(generation), store.privacy === client else { return }
            let resolvedElsewhere = refreshState.receive(status: loaded.status)
            detail = loaded
            loadError = nil
            if resolvedElsewhere {
                refreshRequested = false
                onResolved(loaded.conversationId)
            }
        } catch {
            if gate.owns(generation) { loadError = error }
        }
    }

    private func resolve(approve: Bool) {
        guard busy == nil, let client = store.privacy, let detail else { return }
        let generation = gate.beginResolution()
        busy = approve ? "approve" : "deny"
        actionError = nil
        Task {
            defer {
                if gate.owns(generation) {
                    busy = nil
                    if refreshRequested { requestRefresh() }
                }
            }
            do {
                let response = approve
                    ? try await client.approve(id: approvalId)
                    : try await client.deny(id: approvalId)
                guard gate.owns(generation), store.privacy === client else { return }
                refreshRequested = false
                onResolved(response.conversationId)
                resolution = privacyResolutionCopy(
                    response,
                    agentName: externalAgentNarrativeName(detail.externalAgent)
                )
            } catch {
                if gate.owns(generation) {
                    actionError = GatewayErrorView.classify(error).title
                    refreshRequested = true
                }
            }
        }
    }
}

#if DEBUG
#Preview("Privacy approval deep link") {
    NavigationStack {
        PrivacyApprovalRoute(previewDetail: PreviewMocks.privacyApprovalDetail)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Privacy approval — Markdown answer") {
    NavigationStack {
        PrivacyApprovalRoute(previewDetail: PreviewMocks.privacyMarkdownApproval)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Privacy approval — long answer, controls visible") {
    NavigationStack {
        PrivacyApprovalRoute(previewDetail: PreviewMocks.privacyLongApprovalDetail)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

// A link minted while the review was pending, opened after it was decided.
#Preview("Privacy approval — already decided") {
    NavigationStack {
        PrivacyApprovalRoute(previewDetail: PreviewMocks.privacyDecidedApprovalDetail)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}
#endif

#endif
