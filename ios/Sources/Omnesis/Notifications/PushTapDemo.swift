// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// DEBUG-only root for `PushTapUITests` — a real APNs push cannot reach
/// the simulator, so this harness drives the production tap chain from
/// the point the notification-center delegate hands the payload over:
/// `OmnesisAppDelegate.handleNotificationTap` → `NotificationRouter` →
/// `HomeView` section flip → destination-view consumption.
///
/// Launching with `DEMO_PUSH_TAP=<mode>` boots the real `HomeView` over
/// a preview store, wires the real `OmnesisAppDelegate` callbacks (the
/// same `bindAppDelegate` path the production root uses), then feeds the
/// delegate the exact `omnesis` payload a gateway push carries. Modes:
///
///   - `warm` — warm app: `/status` already resolved (experimental
///     gateway), callbacks bound, then a trigger-firing tap lands.
///   - `cold` — cold tap-launch: the trigger-firing tap lands BEFORE
///     the callbacks are bound (exercising the delegate's pre-bind
///     buffer) and `/status` never resolves. The tap must still
///     navigate: the push's existence is itself proof the gateway runs
///     the feature.
///   - `privacy-cold` — a privacy-approval tap with `/status` never
///     resolving: the Privacy section must mount and consume even
///     though the drawer would not show its entry yet.
@available(iOS 17.0, *)
struct PushTapDemoRoot: View {
    // @State so re-evaluations of the WindowGroup body reuse one store
    // (and one NotificationRouter) instead of discarding queued state.
    @State private var store: AppStore
    private let mode: String
    private let delegate: OmnesisAppDelegate
    @State private var approvalSession: ApprovalDemoSession
    @State private var approvalRequested = false

    init(mode: String, delegate: OmnesisAppDelegate) {
        self.mode = mode
        self.delegate = delegate
        let approvalSession = ApprovalDemoSession(
            proactive: ["privacy-proactive", "privacy-foreground", "privacy-launch-invalidation"].contains(mode),
            initiallyPending: mode != "privacy-foreground"
        )
        self._approvalSession = State(initialValue: approvalSession)
        let store = AppStore.preview(
            pairedDeviceId: mode.hasPrefix("privacy-") ? "preview-phone" : nil,
            statusSnapshot: mode == "warm" ? PreviewMocks.statusSnapshotExperimental : nil
        )
        if mode.hasPrefix("privacy-") {
            store.installPrivacyPreviewClient(PrivacyClient(
                baseURL: URL(string: "https://gateway.example.com")!,
                token: "omn_preview",
                session: approvalSession
            ))
        }
        self._store = State(wrappedValue: store)
    }

    /// The `userInfo` a gateway push arrives with (the `aps` alert plus
    /// the top-level `omnesis` dict the APNs client embeds).
    private var probePayload: [AnyHashable: Any] {
        let omnesis: [String: Any] = mode.hasPrefix("pairing")
            ? ["kind": "device-pairing", "targetId": "pairing"]
            : mode.hasPrefix("privacy-")
            ? ["kind": "privacy-approval", "approvalId": "approval-demo"]
            : ["kind": "watch-firing", "watchId": "w_demo", "firingKey": "w_demo:1"]
        return [
            "aps": ["alert": ["title": "Omnesis: Demo watch", "body": "1 matched"]],
            "omnesis": omnesis,
        ]
    }

    /// Repeated taps exercise a task destination that is already mounted and
    /// may consume the target before HomeView observes pendingTarget.
    private var widgetTarget: PushTarget {
        .taskJournal(TaskWidgetDeepLink(view: .today, day: "2026-11-01", taskId: "task-demo"))
    }

    var body: some View {
        HomeView()
            .environment(store)
            .environment(store.notificationRouter)
            .overlay(alignment: .bottomTrailing) {
                if mode == "privacy-foreground" {
                    Button(approvalRequested ? "Approval requested" : "Simulate approval request") {
                        Task {
                            await approvalSession.makePending()
                            store.bindAppDelegate(delegate)
                            delegate.handleForegroundNotification(userInfo: probePayload)
                            approvalRequested = true
                        }
                    }
                    .accessibilityIdentifier("demo.approvalRequest")
                    .accessibilityValue(approvalRequested ? "requested" : "idle")
                } else if mode == "widget-menu" {
                    Button("Simulate widget task tap") {
                        store.notificationRouter.pendingTarget = widgetTarget
                    }
                    .accessibilityIdentifier("demo.widgetTaskTap")
                }
            }
            .task {
                if mode == "widget-menu" {
                    store.notificationRouter.pendingTarget = widgetTarget
                } else if mode == "privacy-proactive" {
                    store.bindAppDelegate(delegate)
                } else if mode == "privacy-foreground" {
                    store.bindAppDelegate(delegate)
                } else if mode == "privacy-launch-invalidation" {
                    store.bindAppDelegate(delegate)
                    delegate.handleForegroundNotification(userInfo: probePayload)
                } else if mode == "cold" || mode == "pairing-cold" || mode == "privacy-cold" {
                    // Cold shape: the tap arrives before the SwiftUI task
                    // binds the delegate — buffered, then drained by the
                    // bind. The drain hands the target over via a deferred
                    // main-actor Task (bindAppDelegate), so pendingTarget
                    // lands on a later turn and HomeView's onChange — not
                    // its onAppear — performs the flip.
                    delegate.handleNotificationTap(userInfo: probePayload)
                    store.bindAppDelegate(delegate)
                } else {
                    // Bound-callback shape: the tap lands after wiring.
                    store.bindAppDelegate(delegate)
                    delegate.handleNotificationTap(userInfo: probePayload)
                }
            }
    }
}

/// A stalled automatic ledger/status read must never delay an explicit notification target.
private actor ApprovalDemoSession: URLSessionLike {
    let proactive: Bool
    private var pending: Bool

    init(proactive: Bool, initiallyPending: Bool) {
        self.proactive = proactive
        self.pending = initiallyPending
    }

    func makePending() {
        pending = true
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let url = request.url!
        let body: String
        if url.path.hasSuffix("/approvals/approval-demo") {
            let answer = String(repeating: "An invented project update is awaiting review. ", count: 100)
            body = """
            {"approval":{"id":"approval-demo","taskId":"task-example","workflowId":"workflow-example",
            "conversationId":"conversation-example","workflowName":"Example project update","status":"pending",
            "createdAt":100,"expiresAt":9999999999999,"resolvedAt":null,"workflowPurpose":"Review an invented update",
            "question":"May I share the project update?","candidateAnswer":"\(answer)",
            "review":{"recipeVersion":"v1","provider":"example","model":"reviewer-example",
            "confidence":0.9,"policyRevision":"revision-example","envelopeDigest":"digest-example",
            "findings":[],"rationale":"Approval is required.","fallbackCause":"policy_requires_review"}}}
            """
        } else if proactive, url.path.hasSuffix("/approvals"), !pending {
            body = #"{"approvals":[],"totalCount":0,"nextCursor":null}"#
        } else if proactive, url.path.hasSuffix("/approvals") {
            body = """
            {"approvals":[{"id":"approval-demo","taskId":"task-example","workflowId":"workflow-example",
            "conversationId":"conversation-example","workflowName":"Example project update","status":"pending",
            "createdAt":100,"expiresAt":9999999999999,"resolvedAt":null}],"totalCount":1,"nextCursor":null}
            """
        } else {
            try await Task.sleep(for: .seconds(30))
            throw URLError(.timedOut)
        }
        return (Data(body.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

#endif
#endif
