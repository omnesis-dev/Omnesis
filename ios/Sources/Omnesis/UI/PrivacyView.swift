// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// SwiftUI and URLSession use distinct cancellation errors. Neither is
/// evidence of a gateway failure, so a canceled retry preserves prior state.
func privacyRefreshFailure(previous: Error?, caught error: Error) -> Error? {
    if error is CancellationError {
        return previous
    }
    let nsError = error as NSError
    if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled {
        return previous
    }
    return error
}

func replacePrivacyReviewPage<Item>(
    items: inout [Item],
    totalCount: inout Int,
    pageItems: [Item],
    pageTotalCount: Int
) {
    items = pageItems
    totalCount = pageTotalCount
}

@discardableResult
func appendPrivacyReviewPage<Item>(
    items: inout [Item],
    totalCount: inout Int,
    pageItems: [Item],
    pageTotalCount: Int,
    id: (Item) -> some Hashable
)
    -> [Item] {
    let fresh = appendUnique(pageItems, to: &items, id: id)
    totalCount = pageTotalCount
    return fresh
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Audit screen: what is waiting on a decision, pinned on top — held
/// answers and requests for a new watch — then one timeline of everything
/// agents did: Answer exchanges, Direct reads and watch activity.
///
/// Only events live here. The rules an event was judged against — who may ask,
/// over what, under which policy, and the policy documents themselves — are
/// settings, and are reached through Settings rather than from this feed. A
/// running watch lives on the Watches tab; its activity rows link there.
@available(iOS 17.0, *)
struct PrivacyView: View {
    @Environment(AppStore.self) private var store

    @State private var reviewerHealth: PrivacyReviewerHealth?
    @State private var reviewerHealthGeneration = 0
    @State private var refreshToken = 0
    @State private var path: [PrivacyRoute] = []

    @Binding var menuOpen: Bool
    private let isPreview: Bool

    #if DEBUG
    private let previewPane: PrivacyActivityPane?
    #endif

    init(menuOpen: Binding<Bool>) {
        self._menuOpen = menuOpen
        self.isPreview = false
        #if DEBUG
        self.previewPane = nil
        #endif
    }

    #if DEBUG
    init(
        menuOpen: Binding<Bool>,
        previewReviewerHealth: PrivacyReviewerHealth? = nil,
        previewPane: PrivacyActivityPane
    ) {
        self._menuOpen = menuOpen
        self._reviewerHealth = State(initialValue: previewReviewerHealth)
        self.isPreview = true
        self.previewPane = previewPane
    }
    #endif

    var body: some View {
        NavigationStack(path: $path) {
            VStack(spacing: 0) {
                healthBanner
                activityPane
            }
            .navigationTitle("Audit")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    MenuToolbarButton(isOpen: $menuOpen)
                }
            }
            .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationDestination(for: PrivacyRoute.self) { destination(for: $0) }
            .task {
                guard !isPreview else { return }
                await loadReviewerHealth()
            }
            // The badge count moves when a decision is made or expires —
            // here, in a review the app opened on its own, or on another
            // device — and each of those is a feed that needs re-reading.
            .onChange(of: store.privacyPendingCount) { _, _ in refreshToken += 1 }
        }
    }

    @ViewBuilder
    private var healthBanner: some View {
        if reviewerHealth?.status == .attention {
            PrivacyBanner(
                text: "Some recent automatic privacy checks could not complete. Any affected "
                    + "answer stays inside Omnesis and requires your review."
            )
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.bottom, Theme.Spacing.sm)
        }
    }

    @ViewBuilder
    private var activityPane: some View {
        #if DEBUG
        if let previewPane {
            previewPane
        } else {
            PrivacyActivityPane(refreshToken: refreshToken)
        }
        #else
        PrivacyActivityPane(refreshToken: refreshToken)
        #endif
    }

    private func destination(for route: PrivacyRoute) -> some View {
        PrivacyRouteDestination(route: route) { refreshToken += 1 }
    }

    private func loadReviewerHealth() async {
        reviewerHealthGeneration += 1
        let generation = reviewerHealthGeneration
        guard let client = store.privacy else { return }
        // Health is advisory; the feed remains usable when it fails.
        guard let loaded = try? await client.getReviewerHealth() else { return }
        guard generation == reviewerHealthGeneration else { return }
        reviewerHealth = loaded
    }
}

@available(iOS 17.0, *)
enum PrivacyRoute: Hashable {
    case exchange(conversationId: String, taskId: String)
    case approval(String)
    case subscriptionApproval(String)
    /// The text one review was judged against, opened from the exchange or
    /// the approval that names it. The name is the family's at review time,
    /// absent on a record that did not keep it.
    case policy(familyId: String, name: String?)
    /// One Direct transcript session, opened from the Direct session list.
    /// The summary rides along for the detail header; nil on a deep link the
    /// list did not produce.
    case directSession(String, DirectAuditSessionSummary?)
    /// The watch an Audit row is about, opened from its activity row.
    case watch(watchId: String, name: String)
}

/// The screen a `PrivacyRoute` pushes, wherever the route is followed from —
/// the Privacy feed's stack or a review the app opened on its own. Every
/// destination reports back through `onChanged` when it decides or deletes
/// something, so the host can re-read whatever it shows.
@available(iOS 17.0, *)
struct PrivacyRouteDestination: View {
    let route: PrivacyRoute
    let onChanged: () -> Void

    var body: some View {
        switch route {
        case .exchange(let conversationId, let taskId):
            PrivacyExchangeDetailView(conversationId: conversationId, taskId: taskId, onChanged: onChanged)
        case .approval(let id):
            PrivacyApprovalRoute(approvalId: id) { _ in onChanged() }
        case .subscriptionApproval(let id):
            PrivacySubscriptionApprovalDetailView(approvalId: id, onResolved: onChanged)
        case .policy(let familyId, let name):
            PrivacyPolicyScreen(familyId: familyId, name: name)
        case .directSession(let id, let session):
            DirectTranscriptView(sessionId: id, session: session, onChanged: onChanged)
        case .watch(let watchId, let name):
            WatchDetailView(watchId: watchId, name: name, watch: nil, firingSeq: nil)
        }
    }
}

#if DEBUG
#Preview("Audit — pending review and timeline") {
    PrivacyView(
        menuOpen: .constant(false),
        previewReviewerHealth: PreviewMocks.privacyReviewerHealthAttention,
        previewPane: PrivacyActivityPane(
            previewExchanges: PreviewMocks.privacyExchangeFeed,
            previewNextCursor: "activity-next",
            previewSubscriptionApprovals: [PreviewMocks.subscriptionApproval],
            previewDirectSessions: PreviewMocks.directAuditSessions,
            previewWatchActivity: PreviewMocks.auditWatchActivity,
            previewWatchReviews: [PreviewMocks.subscriptionApprovalDeclined]
        )
    )
    .environment(AppStore.preview())
    .environment(NotificationRouter())
    .omnesisColorScheme()
}

#Preview("Audit — empty") {
    PrivacyView(menuOpen: .constant(false), previewPane: PrivacyActivityPane(previewExchanges: []))
        .environment(AppStore.preview())
        .environment(NotificationRouter())
        .omnesisColorScheme()
}

#endif

#endif
