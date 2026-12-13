// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import UIKit
import XCTest

/// A paired phone with an active watch and a separate Claude task confirmation.
private actor WatchReviewSession: URLSessionLike {
    static let hook = """
    {"hook":{"id":"hook-1","watchId":"watch-invoices","format":"claude_task","suppliedBy":"agent",
     "awaitingOwner":true,"triggerId":"trig_01ExampleInvoices","askGrantId":"grant-example"},
     "askConnections":[{"grantId":"grant-example","name":"Studio laptop"},{"grantId":"grant-2","name":"Workspace assistant"}]}
    """

    private(set) var paths: [String] = []

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let url = try XCTUnwrap(request.url)
        paths.append(url.path)
        let body = switch url.path {
        case "/admin/watch/watches":
            """
            {"watches":[{"id":"watch-invoices","name":"Invoices","status":"active","firings":0,
              "delivery":"agent-wake","request":"A new invoice arrives","awaitingTaskConfirmation":true}]}
            """
        case "/admin/watch/watches/watch-invoices":
            #"{"watch":{"awaitingTaskConfirmation":true}}"#
        case "/admin/watch/watches/watch-invoices/firings": #"{"firings":[]}"#
        case "/admin/watch/watches/watch-invoices/hook": Self.hook
        case "/admin/privacy/subscription-approvals": #"{"approvals":[],"totalCount":0}"#
        default: ""
        }
        let response = try XCTUnwrap(HTTPURLResponse(
            url: url,
            statusCode: body.isEmpty ? 404 : 200,
            httpVersion: nil,
            headerFields: nil
        ))
        return (Data(body.utf8), response)
    }
}

extension PreviewSnapshotTests {
    /// Exercise the app delegate, cold tap buffer, router and the real Watches navigation stack.
    func testWatchTaskTapFromColdStart() async throws {
        let store = AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotWatchTaskConfirm)
        let session = WatchReviewSession()
        let url = try XCTUnwrap(URL(string: "https://gateway.example.test"))
        store.adminCoord.installPrivacyPreviewClient(
            PrivacyClient(baseURL: url, token: "example", session: session),
            watches: WatchesClient(baseURL: url, token: "example", session: session)
        )
        let router = store.notificationRouter
        let delegate = OmnesisAppDelegate()
        let notification = ClaimedNotification(
            id: "notice",
            kind: "watch",
            targetId: "watch-invoices",
            title: "Watch",
            body: "Open to review",
            collapseId: "review",
            remaining: 1,
            route: .watch(watchId: "watch-invoices", firingKey: nil, conversationId: nil)
        )
        delegate.handleNotificationTap(userInfo: notification.userInfo)
        delegate.onDidReceiveTarget = { target in
            Task { @MainActor in
                XCTAssertEqual(homeTab(for: target), .watches)
                router.pendingTarget = target
            }
        }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(
            rootView: WatchesView(menuOpen: .constant(false)).environment(store).environment(router)
        )
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let endpoint = "/admin/watch/watches/watch-invoices/hook"
        let deadline = Date().addingTimeInterval(8)
        while Date() < deadline {
            if await session.paths.contains(endpoint) { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        let paths = await session.paths
        XCTAssertTrue(paths.contains(endpoint))
        XCTAssertNil(router.pendingTarget)
        XCTAssertNotNil(router.lastConsumedAt)
        XCTAssertFalse(paths.contains { $0.hasSuffix("/confirm") })

        // Let the navigation animation finish before capturing the actual destination.
        try await Task.sleep(for: .milliseconds(600))
        for (style, suffix) in [(UIUserInterfaceStyle.dark, ""), (.light, "-light")] {
            window.overrideUserInterfaceStyle = style
            try await Task.sleep(for: .milliseconds(350))
            window.layoutIfNeeded()
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            try writeSnapshotPNG(image, to: Self.outputDir.appendingPathComponent("watch-task-cold-tap\(suffix).png"))
        }
    }

    func testWatchTaskStandaloneReview() throws {
        let options = try JSONDecoder().decode(WatchTaskOptions.self, from: Data(WatchReviewSession.hook.utf8))
        let view = NavigationStack {
            WatchDetailContent(
                watch: nil,
                firings: [],
                firingSeq: nil,
                loading: false,
                loadError: nil,
                onRetry: {},
                onAudit: {},
                waitingTask: options.waitingTask(for: "watch-invoices"),
                taskOptions: options,
                taskActions: PrivacyWatchTaskActionsState(),
                askGrantId: .constant("grant-2")
            )
            .navigationTitle("Invoices")
            .navigationBarTitleDisplayMode(.inline)
        }
        snapshot(view, name: "watch-task-standalone")
    }

    func testWatchOffToAskReview() {
        let rules: [AccessGrantRule] = [.answer(sources: .init(mode: .all, sourceIds: []), release: .unreviewed)]
        let level = AccessConnectionFixtures.level("level-watch", name: "Studio", rules: rules)
        let overview = AccessConnectionFixtures().overview(levels: [level])
        let view = AccessLevelEditorView(
            level: level,
            overview: overview,
            offerWatches: true,
            previewStep: .review,
            previewChange: { draft in
                if let answer = draft.rule("answer") { draft.setRule(answer.replacing(watches: .ask)) }
            }
        )
        .environment(AppStore.preview())
        snapshot(view, name: "watch-off-to-ask-review")
    }

    func testAuditForOneWatch() {
        let view = NavigationStack {
            PrivacyActivityPane(
                previewExchanges: PreviewMocks.privacyExchangeFeed,
                previewWatchActivity: PreviewMocks.auditWatchActivity,
                previewWatchReviews: [PreviewMocks.subscriptionApprovalDeclined],
                scope: WatchAuditScope(
                    watchId: "watch-invoices",
                    subscriptionId: "subscription-invoices",
                    title: "Studio Northstar invoices"
                )
            )
            .navigationTitle("Watch audit")
            .navigationBarTitleDisplayMode(.inline)
        }
        .environment(AppStore.preview())
        snapshot(view, name: "audit-single-watch")
    }
}
