// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// The Audit screen's content: what is waiting on you, then one timeline of
// what agents did.
//
// Anything pending is pinned at the top — a held answer as a full review card
// with both decisions inline, a watch request in the requests section —
// because putting a decision behind a filter is what hides it. Below, Answer
// exchanges, Direct sessions, watch reviews and watch activity share one
// chronology, grouped by local day, newest first, and narrowed by kind and by
// agent (`AuditTimelineModel`, matching the portal's Audit timeline).

@available(iOS 17.0, *)
struct PrivacyActivityPane: View {
    @Environment(AppStore.self) private var store

    let refreshToken: Int
    let scope: WatchAuditScope?

    @State private var model: AuditTimelineModel?
    @State private var modelKey: String?
    @State private var filter = AuditTimelineFilter()
    @State private var busy: String?
    @State private var actionErrors: [String: String] = [:]
    @State private var resolution: PrivacyResolutionCopy?
    /// Bumped by pull-to-refresh. The watch-request section loads itself, so
    /// the gesture has to reach it too or it refreshes only half the screen.
    @State private var pullRefreshCount = 0

    private let isPreview: Bool

    #if DEBUG
    private let previewSubscriptionApprovals: [PrivacySubscriptionApprovalSummary]
    #endif

    init(refreshToken: Int, scope: WatchAuditScope? = nil) {
        self.scope = scope
        self.refreshToken = refreshToken
        self.isPreview = false
        #if DEBUG
        self.previewSubscriptionApprovals = []
        #endif
    }

    #if DEBUG
    /// A pane holding what each ledger returned. Watch rows appear when either
    /// watch ledger is given; a non-`.all` outcome filter opens on Answers.
    init(
        previewExchanges: [PrivacyExchangePresentation],
        previewNextCursor: String? = nil,
        previewSubscriptionApprovals: [PrivacySubscriptionApprovalSummary] = [],
        previewLoading: Bool = false,
        previewLoadError: Error? = nil,
        previewResolution: PrivacyResolutionCopy? = nil,
        previewFilter: PrivacyFeedFilter = .all,
        previewKind: AuditTimelineKind? = nil,
        previewDirectSessions: [DirectAuditSessionSummary] = [],
        previewDirectUnavailable: Bool = false,
        previewDirectError: Error? = nil,
        previewWatchActivity: [WatchAgentActivity]? = nil,
        previewWatchReviews: [PrivacySubscriptionApprovalSummary]? = nil,
        scope: WatchAuditScope? = nil
    ) {
        self.scope = scope
        self.refreshToken = 0
        var streams: [AuditTimelineSource: AuditTimelineModel.Stream] = [
            .answer: AuditTimelineModel.Stream(
                entries: previewExchanges.map(AuditTimelineEntry.answer),
                paging: CursorPagingState(nextCursor: previewNextCursor),
                loaded: !previewLoading,
                error: previewLoadError
            ),
            .direct: previewDirectUnavailable
                ? AuditTimelineModel.Stream(loaded: true, unavailable: true)
                : AuditTimelineModel.Stream(
                    entries: previewDirectSessions.map(AuditTimelineEntry.direct),
                    loaded: !previewLoading,
                    error: previewDirectError
                ),
        ]
        let watches = previewWatchActivity != nil || previewWatchReviews != nil
        if watches {
            streams[.reviews] = AuditTimelineModel.Stream(
                entries: (previewWatchReviews ?? []).map(AuditTimelineEntry.review),
                loaded: true
            )
            streams[.watches] = AuditTimelineModel.Stream(
                entries: (previewWatchActivity ?? [])
                    .filter(auditTimelineShowsActivity)
                    .map(AuditTimelineEntry.activity),
                loaded: true
            )
        }
        self._model = State(initialValue: AuditTimelineModel(
            preview: streams,
            loaders: watches ? .previewWithWatches : .unavailable,
            scope: scope
        ))
        self._resolution = State(initialValue: previewResolution)
        self._filter = State(initialValue: AuditTimelineFilter(
            kind: previewKind ?? (previewFilter == .all ? .all : .answer),
            outcome: previewFilter
        ))
        self.isPreview = true
        self.previewSubscriptionApprovals = previewSubscriptionApprovals
    }
    #endif

    /// What the self-loading watch-request section watches. Both inputs only
    /// ever increase, so their sum changes exactly when either does.
    private var sectionRefreshToken: Int {
        refreshToken + pullRefreshCount
    }

    /// The paired clients a model reads through, and whether Watches is on:
    /// a change to any of them is a different timeline.
    private var clientKey: String {
        let privacy = store.privacy.map { "\(ObjectIdentifier($0).hashValue)" } ?? "none"
        let watches = store.watches.map { "\(ObjectIdentifier($0).hashValue)" } ?? "none"
        return "\(privacy)/\(watches)/\(store.watchesEnabled)"
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Theme.Spacing.md) {
                if let scope {
                    Label(scope.title, systemImage: "eye")
                        .scaledFont(size: 15, weight: .semibold)
                        .foregroundStyle(Theme.textPrimary)
                        .padding(.top, Theme.Spacing.sm)
                }
                if let resolution {
                    PrivacyBanner(
                        text: "\(resolution.title) — \(resolution.message)",
                        tone: resolution.ok ? .ok : .warning
                    )
                }
                content
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.bottom, Theme.Spacing.xl)
        }
        .refreshable {
            pullRefreshCount += 1
            await load()
        }
        .task(id: "\(refreshToken)/\(clientKey)") {
            guard !isPreview else { return }
            await load()
        }
    }

    @ViewBuilder
    private var content: some View {
        if let model {
            AuditTimelineContent(
                model: model,
                filter: $filter,
                pinned: Group { if scope == nil { pinnedReviews(model) } },
                watchRequests: Group { if scope == nil { watchRequests } },
                onRetry: { source in Task { await model.refresh(source) } }
            )
        } else if store.privacy == nil {
            GatewayErrorView(
                context: "load audit activity",
                error: URLError(.cannotConnectToHost),
                onRetry: { Task { await load() } }
            )
            .frame(minHeight: GatewayErrorView.minScrollHeight)
        } else {
            LoadingSkeleton(style: .list, label: "Loading audit activity…")
        }
    }

    /// A watch request is the other thing waiting on a decision, so it sits
    /// with the held answers rather than among what already happened.
    @ViewBuilder
    private var watchRequests: some View {
        #if DEBUG
        if isPreview {
            PrivacyWatchRequestsSection(previewApprovals: previewSubscriptionApprovals)
        } else {
            PrivacyWatchRequestsSection(refreshToken: sectionRefreshToken)
        }
        #else
        PrivacyWatchRequestsSection(refreshToken: sectionRefreshToken)
        #endif
    }

    // MARK: Pinned

    private func pending(_ model: AuditTimelineModel) -> [PrivacyPendingReview] {
        model.pinnedAnswers.compactMap { PrivacyPendingReview(exchange: $0) }
    }

    @ViewBuilder
    private func pinnedReviews(_ model: AuditTimelineModel) -> some View {
        let items = pending(model)
        let count = max(model.waitingCount, items.count)
        if let error = model.heldError {
            VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                PrivacyBanner(
                    text: String(
                        localized: "Could not load the answers waiting for you: \(GatewayErrorView.classify(error).title)"
                    ),
                    tone: .error
                )
                Button("Retry") { Task { await model.refreshHeld() } }
                    .scaledFont(size: 13, weight: .semibold)
                    .foregroundStyle(Theme.accent)
                    .frame(minHeight: 44)
            }
        }
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                Text(
                    count == 1
                        ? "One answer is waiting for you"
                        : "\(count) answers are waiting for you"
                )
                .scaledFont(size: 17, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .padding(.top, Theme.Spacing.sm)
                ForEach(items, id: \.approvalId) { item in
                    PrivacyReviewCard(
                        review: item,
                        busy: busyAction(for: item.approvalId),
                        error: actionErrors[item.approvalId],
                        onApprove: { resolve(item, approve: true) },
                        onDeny: { resolve(item, approve: false) }
                    )
                }
            }
        }
    }

    private func busyAction(for approvalId: String) -> String? {
        guard let busy, busy.hasPrefix("\(approvalId):") else { return nil }
        return String(busy.dropFirst(approvalId.count + 1))
    }

    // MARK: Loading

    private func load() async {
        guard !isPreview, let privacy = store.privacy else { return }
        let key = clientKey
        let current: AuditTimelineModel
        if let model, modelKey == key {
            current = model
        } else {
            current = AuditTimelineModel(loaders: .gateway(
                privacy: privacy,
                watches: store.watches,
                watchesEnabled: store.watchesEnabled,
                watchId: scope?.watchId
            ), scope: scope)
            model = current
            modelKey = key
        }
        await current.refresh()
        // The pinned reviews and the drawer badge describe the same backlog;
        // a fresh page is the moment to make sure the badge agrees with it.
        Task { await store.refreshPendingDecisions() }
    }

    // MARK: Deciding

    private func resolve(_ item: PrivacyPendingReview, approve: Bool) {
        guard busy == nil, let client = store.privacy else { return }
        let action = approve ? "approve" : "deny"
        busy = "\(item.approvalId):\(action)"
        actionErrors[item.approvalId] = nil
        Task {
            defer { busy = nil }
            do {
                let response = approve
                    ? try await client.approve(id: item.approvalId)
                    : try await client.deny(id: item.approvalId)
                resolution = privacyResolutionCopy(response, agentName: item.agentName)
                await model?.refresh(.answer)
            } catch {
                actionErrors[item.approvalId] = GatewayErrorView.classify(error).title
            }
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
private struct PrivacyActivityPaneHarness<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        NavigationStack { content }
            .background(Theme.bgPrimary)
            .environment(AppStore.preview())
            .omnesisColorScheme()
    }
}

#Preview("Audit — pinned review and timeline") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(
            previewExchanges: PreviewMocks.privacyExchangeFeed,
            previewNextCursor: "activity-next",
            previewSubscriptionApprovals: [PreviewMocks.subscriptionApproval]
        )
    }
}

// The pinned review card above the timeline, with citations the check partly withheld.
#Preview("Audit — pinned review with citations") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(
            previewExchanges: [PreviewMocks.privacyPendingCitationExchange, PreviewMocks.privacyExchanges[1]]
        )
    }
}

// Nothing is waiting: the timeline carries the whole screen, with no pinned
// card and no watch-request section above it.
#Preview("Audit — timeline only") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(
            previewExchanges: PreviewMocks.privacyExchangeFeed.filter {
                !privacyExchangeIsPendingReview($0)
            }
        )
    }
}

// Narrowing the timeline never removes the review pinned above it.
#Preview("Audit — failed filter with pinned review") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(
            previewExchanges: PreviewMocks.privacyExchangeFeed,
            previewFilter: .failed
        )
    }
}

#Preview("Audit — filter with no matches") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(
            previewExchanges: [PreviewMocks.privacyExchanges[1]],
            previewFilter: .failed
        )
    }
}

// The current page holds only the review pinned above the timeline. A cursor
// means the ledger is not definitively empty, so the timeline offers older
// activity instead of claiming there is none.
#Preview("Audit — only pinned row with older activity") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(
            previewExchanges: [PreviewMocks.privacyExchanges[0]],
            previewNextCursor: "older-activity"
        )
    }
}

#Preview("Audit — loading") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(previewExchanges: [], previewLoading: true)
    }
}

#Preview("Audit — error") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(
            previewExchanges: [],
            previewLoadError: URLError(.cannotConnectToHost)
        )
    }
}

// The decision landed. The card is replaced by what happened, so the operator
// cannot be offered the same choice twice.
#Preview("Audit — just decided") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(
            previewExchanges: PreviewMocks.privacyExchangeFeed,
            previewResolution: PreviewMocks.privacyApprovedResolution
        )
    }
}

// Every ledger at once: answers, Direct sessions, a watch review and each
// kind of watch activity, merged newest first.
#Preview("Audit — every ledger") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(
            previewExchanges: PreviewMocks.privacyExchangeFeed,
            previewDirectSessions: PreviewMocks.directAuditSessions,
            previewWatchActivity: PreviewMocks.auditWatchActivity,
            previewWatchReviews: [PreviewMocks.subscriptionApprovalDeclined]
        )
    }
}

// A gateway from before Direct transcripts and Watches.
#Preview("Audit — older gateway") {
    PrivacyActivityPaneHarness {
        PrivacyActivityPane(previewExchanges: PreviewMocks.privacyExchangeFeed, previewDirectUnavailable: true)
    }
}

extension AuditTimelineModel.Loaders {
    /// Loaders that say this gateway has Watches, without ever being read.
    static var previewWithWatches: Self {
        var loaders = Self.unavailable
        loaders.reviews = { _ in throw GatewayClient.Error.notFound }
        loaders.activity = { _ in throw GatewayClient.Error.notFound }
        return loaders
    }
}
#endif

#endif
