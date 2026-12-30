// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

@available(iOS 17.0, *)
extension AppStore {
    /// Everything this phone can show that waits for the owner's decision. A request read a while ago can have run out
    /// since, so what still waits is judged at `now`.
    func waitingApprovals(now: Date = Date()) -> WaitingApprovals {
        let nowMillis = now.timeIntervalSince1970 * 1000
        return WaitingApprovals(
            devices: PendingPairingRequests.shared.waitingCount(nowMillis: nowMillis),
            access: accessLivePendingRequests(pendingAccessRequests, nowMillis: Int64(nowMillis)).count,
            decisions: pendingDecisions,
            failed: PendingPairingRequests.shared.failed || adminCoord.pendingAccess.failed
        )
    }

    /// Reads every kind again.
    func refreshWaitingApprovals() async {
        PendingPairingRequests.shared.requestRefresh()
        async let decisions: Void = refreshPendingDecisions()
        async let access: Void = refreshPendingAccessRequests()
        _ = await (decisions, access)
    }
}

/// Approvals waiting: one row per kind of decision that waits for the owner, with how many wait. Each opens the place
/// that decides it.
@available(iOS 17.0, *)
struct WaitingApprovalsView: View {
    @Environment(AppStore.self) private var store
    @Environment(NotificationRouter.self) private var router
    @Binding var menuOpen: Bool
    let onOpen: (WaitingApprovalKind) -> Void

    /// How often requests that could not be read are read again while the page is open.
    private static let retryInterval: Duration = .seconds(20)

    var body: some View {
        let waiting = store.waitingApprovals()
        NavigationStack {
            WaitingApprovalsContent(waiting: waiting, onOpen: onOpen)
                .navigationTitle("Approvals waiting")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        MenuToolbarButton(isOpen: $menuOpen)
                    }
                }
                .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
                .refreshable { await store.refreshWaitingApprovals() }
                .task(id: router.approvalRevision) { await store.refreshWaitingApprovals() }
                .task(id: waiting.failed) {
                    while waiting.failed, await (try? Task.sleep(for: Self.retryInterval)) != nil {
                        await store.refreshWaitingApprovals()
                    }
                }
        }
    }
}

/// Rendering split from the store so every state is previewable.
@available(iOS 17.0, *)
struct WaitingApprovalsContent: View {
    let waiting: WaitingApprovals
    let onOpen: (WaitingApprovalKind) -> Void

    var body: some View {
        Form {
            if waiting.failed {
                Section {
                    GroupedRow(
                        title: String(localized: "Some requests could not be checked. Omnesis keeps trying."),
                        symbol: "exclamationmark.triangle",
                        titleColor: Theme.danger,
                        symbolColor: Theme.danger
                    )
                    .accessibilityIdentifier("approvals.unread")
                }
                .groupedRows()
            }
            if !waiting.entries.isEmpty {
                Section {
                    ForEach(waiting.entries) { entry in
                        GroupedOpenRow { onOpen(entry.kind) } label: {
                            GroupedRow(title: entry.kind.title, value: entry.count.formatted())
                        }
                        .accessibilityIdentifier("approvals.\(entry.kind.rawValue)")
                    }
                }
                .groupedRows()
            } else if !waiting.failed {
                Section {
                    PageHeader(
                        title: String(localized: "Nothing is waiting for you"),
                        detail: String(localized: "When an app or a device needs your approval, it shows here.")
                    )
                }
            }
        }
        .groupedPage()
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Approvals waiting — every kind") {
    NavigationStack {
        WaitingApprovalsContent(waiting: PreviewMocks.waitingApprovals) { _ in }
            .navigationTitle("Approvals waiting")
            .navigationBarTitleDisplayMode(.inline)
    }
}

@available(iOS 17.0, *)
#Preview("Approvals waiting — could not be checked") {
    NavigationStack {
        WaitingApprovalsContent(waiting: WaitingApprovals(devices: 0, access: 0, decisions: PendingDecisions(failed: true))) { _ in }
            .navigationTitle("Approvals waiting")
            .navigationBarTitleDisplayMode(.inline)
    }
}

@available(iOS 17.0, *)
#Preview("Approvals waiting — nothing") {
    NavigationStack {
        WaitingApprovalsContent(waiting: WaitingApprovals(devices: 0, access: 0, decisions: PendingDecisions())) { _ in }
            .navigationTitle("Approvals waiting")
            .navigationBarTitleDisplayMode(.inline)
    }
}
#endif
#endif
