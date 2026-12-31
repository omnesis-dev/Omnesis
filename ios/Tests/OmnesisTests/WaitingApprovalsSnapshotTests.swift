// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
@testable import Omnesis
import SwiftUI
import XCTest

/// The page that lists what waits for the owner's decision.
@available(iOS 17.0, *)
extension PreviewSnapshotTests {
    func testWaitingApprovalsPage() {
        snapshot(waitingApprovals(PreviewMocks.waitingApprovals), name: "approvals-page")
        snapshot(
            waitingApprovals(WaitingApprovals(devices: 0, access: 0, decisions: PendingDecisions())),
            name: "approvals-page-empty"
        )
        snapshot(
            waitingApprovals(WaitingApprovals(devices: 0, access: 0, decisions: PendingDecisions(failed: true))),
            name: "approvals-page-unread"
        )
        snapshot(
            waitingApprovals(WaitingApprovals(devices: 1, access: 2, decisions: PendingDecisions(failed: true))),
            name: "approvals-page-some-unread"
        )
        snapshot(
            waitingApprovals(PreviewMocks.waitingApprovals).environment(\.dynamicTypeSize, .accessibility3),
            name: "approvals-page-large-text",
            size: CGSize(width: 393, height: 1100)
        )
    }

    /// With the menu standing beside the section, its row says what waits and no banner repeats it.
    func testWideHomeLeavesWaitingRequestsToTheMenu() {
        PendingPairingRequests.shared.seedForPreview(PreviewMocks.pairingRequestsWithTrust.rows)
        defer { PendingPairingRequests.shared.seedForPreview(nil) }
        let store = AppStore.preview(
            sources: PreviewMocks.sources,
            statusesBySource: PreviewMocks.syncStatuses,
            deviceNames: PreviewMocks.deviceNames,
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            pendingAccessRequests: [PreviewMocks.accessPendingRequests[0]],
            agentPreview: PreviewMocks.agentConversationsRich
        )
        snapshot(
            HomeView().environment(store).environment(store.notificationRouter),
            name: "approvals-home-wide",
            size: CGSize(width: 1180, height: 820)
        )
    }

    private func waitingApprovals(_ waiting: WaitingApprovals) -> some View {
        NavigationStack {
            WaitingApprovalsContent(waiting: waiting) { _ in }
                .navigationTitle("Approvals waiting")
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}
#endif
