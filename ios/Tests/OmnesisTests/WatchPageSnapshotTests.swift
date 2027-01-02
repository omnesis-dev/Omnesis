// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

/// Managing a watch: its page, where its firings go, its history and one firing.
extension PreviewSnapshotTests {
    private func framed(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        NavigationStack {
            content()
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
        }
        .environment(AppStore.preview())
    }

    private func detail(_ page: WatchPage, controls: WatchPageControls) -> some View {
        framed("Watch") {
            WatchDetailContent(
                watch: nil,
                firings: [PreviewMocks.watchFiringRowDelivered.caught].compactMap(\.self),
                firingSeq: nil,
                loading: false,
                loadError: nil,
                onRetry: {},
                disclosure: page.disclosure,
                disclosed: page.disclosure != nil,
                onAudit: {},
                page: page,
                controls: controls
            )
        }
    }

    func testWatchPageManaged() {
        snapshot(detail(PreviewMocks.watchPage(), controls: WatchPageControls(canPause: true)), name: "watch-page-running")
        snapshot(
            detail(
                PreviewMocks.watchPage(status: "paused", pausedBy: "agent"),
                controls: WatchPageControls(lastAction: .resume, failure: "The watch could not be resumed.", canPause: true)
            ),
            name: "watch-page-paused-by-agent"
        )
        snapshot(detail(PreviewMocks.watchPageDrifted, controls: WatchPageControls(canPause: true)), name: "watch-page-drifted")
        snapshot(detail(PreviewMocks.watchPageUnavailable, controls: WatchPageControls(canPause: true)), name: "watch-page-unavailable")
        snapshot(
            detail(PreviewMocks.watchPage(), controls: WatchPageControls(canPause: true)).environment(\.dynamicTypeSize, .accessibility2),
            name: "watch-page-large-text",
            size: CGSize(width: 393, height: 1500)
        )
    }

    /// A busy watch: more firings than the page shows at once, one of them the
    /// notified one, and one nobody was told about.
    func testWatchPageManyFirings() {
        let firings = (0 ..< 9).map { index in
            WatchFiringRecord(
                seq: 100 + index,
                firedAt: "2030-03-\(10 + index)T09:30:00.000Z",
                noticedAt: "2030-03-\(10 + index)T09:30:00.000Z",
                delivery: WatchFiringDelivery(kind: "omnesis-notify", delivered: index == 7 ? 0 : 2, attempted: 2),
                documents: index == 4 ? [] : [WatchFiringDocument(
                    id: "doc-\(index)",
                    title: "Invoice \(2041 + index) from Stellar Sound for the spring rehearsal sessions",
                    sourceId: "example:local"
                )]
            )
        }
        let page = framed("Watch") {
            WatchDetailContent(
                watch: PreviewMocks.watches[1],
                firings: firings,
                firingSeq: 107,
                loading: false,
                loadError: nil,
                onRetry: {}
            )
        }
        snapshot(page, name: "watch-page-many-firings", size: CGSize(width: 393, height: 1100))
    }

    func testWatchDeliveryPages() {
        let agent = "Studio assistant"
        snapshot(framed("Delivery") {
            WatchDeliveryContent(
                page: PreviewMocks.watchPage(),
                app: agent,
                hookState: WatchHookState(hook: nil),
                canEditHook: true,
                lastAction: .testRoute,
                notice: WatchDeliveryLine(label: "The webhook at agent.example.com accepted the test.", tone: .good)
            )
        }, name: "watch-delivery-app")
        snapshot(framed("Delivery") {
            WatchDeliveryContent(
                page: PreviewMocks.watchPage(route: WatchRoute(kind: "watch_hook", host: "hooks.example.com", format: "signed")),
                app: agent,
                hookState: WatchHookState(hook: PreviewMocks.watchHookSigned),
                canEditHook: true,
                secret: "whsec_ZXhhbXBsZS1zaWduaW5nLXNlY3JldA"
            )
        }, name: "watch-delivery-secret")
        snapshot(framed("Delivery") {
            WatchDeliveryContent(
                page: PreviewMocks.watchPage(route: WatchRoute(kind: "watch_hook", format: "claude_task", suspended: true)),
                app: agent,
                hookState: WatchHookState(
                    hook: PreviewMocks.watchHookSuspended,
                    askConnections: [WatchAskConnection(grantId: "grant-2", name: "Workspace assistant")]
                ),
                canEditHook: true
            )
        }, name: "watch-delivery-suspended")
        snapshot(framed("Delivery") {
            WatchDeliveryContent(
                page: PreviewMocks.watchPage(route: WatchRoute(kind: "none")),
                app: agent,
                hookState: WatchHookState(hook: nil)
            )
        }, name: "watch-delivery-older-gateway")
        snapshot(
            WatchHookEditor(
                app: agent,
                hook: PreviewMocks.watchHookSigned,
                askConnections: [],
                takesNewHook: false,
                busy: false,
                failure: nil,
                onSave: { _ in },
                onUseApp: {},
                onCancel: {}
            ),
            name: "watch-hook-editor-older-gateway"
        )
    }

    func testWatchHookEditor() {
        for (choice, name) in [(WatchDestinationChoice.claudeTask, "claude"), (.signed, "signed"), (.app, "app")] {
            snapshot(
                WatchHookEditor(
                    app: "Studio assistant",
                    hook: nil,
                    askConnections: [WatchAskConnection(grantId: "grant-2", name: "Workspace assistant")],
                    busy: false,
                    failure: choice == .signed ? "The address must use https." : nil,
                    initialChoice: choice,
                    onSave: { _ in },
                    onUseApp: {},
                    onCancel: {}
                ),
                name: "watch-hook-editor-\(name)"
            )
        }
    }

    func testWatchHistoryAndCompile() {
        snapshot(framed("Instructions & approvals") {
            WatchHistoryContent(
                page: PreviewMocks.watchPage(),
                instructions: PreviewMocks.watchPageInstructions,
                activity: [],
                activityError: nil,
                onOpenCompile: {}
            )
        }, name: "watch-history")
        snapshot(framed("Compilation transcript") {
            WatchCompileRecordContent(
                record: PreviewMocks.watchCompileRecord,
                entries: PreviewMocks.watchCompileTranscript.entries,
                attempt: .constant("attempt-2.json"),
                loadError: nil,
                onRetry: {}
            )
        }, name: "watch-compile-record")
    }

    func testWatchFiringPage() {
        snapshot(framed("Firing") {
            WatchFiringContent(
                row: PreviewMocks.watchFiringRowDelivered,
                page: PreviewMocks.watchPage(),
                detail: PreviewMocks.watchFiringDetail
            )
        }, name: "watch-firing")
        snapshot(framed("Firing") {
            WatchFiringContent(
                row: WatchFiringRow(caught: PreviewMocks.watchFirings[0], sent: nil),
                page: PreviewMocks.watchPageDrifted,
                detail: nil
            )
        }, name: "watch-firing-ledger-only")
    }

    func testWatchesListPastAndNotices() {
        let stopped = WatchRecord(
            id: "w-stopped",
            name: "invoice-due",
            status: "paused",
            firings: 2,
            note: nil,
            request: "Tell me when an invoice I have not paid reaches its due date",
            delivery: "omnesis-notify",
            stoppedCause: "drifted"
        )
        snapshot(framed("Watches") {
            WatchesListContent(
                sections: watchesListSections(watches: PreviewMocks.watches + [stopped], pendingApprovals: [], requests: []),
                loading: false,
                loadError: nil,
                onSelect: { _ in },
                onRetry: {},
                compilerMissing: true
            )
        }, name: "watches-notices")
    }
}
