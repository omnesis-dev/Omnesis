// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import Foundation

/// One connected app's watch, as its own pages show it. All invented.
@available(iOS 17.0, *)
extension PreviewMocks {
    private static let watchDay = Date(timeIntervalSince1970: 1_900_000_000)

    static let watchPageAgent = PrivacyExternalAgent(
        displayName: "Studio assistant",
        connectionName: "Studio laptop",
        source: .principal
    )

    static func watchPage(
        status: String = "active",
        pausedBy: String? = nil,
        disclosureStatus: String = "active",
        route: WatchRoute = WatchRoute(kind: "webhook", host: "agent.example.com")
    )
        -> WatchPage {
        WatchPage(
            id: "watch-invoice-due",
            name: "invoice-due",
            status: status,
            request: "Tell me when an invoice I have not paid reaches its due date",
            addedAt: watchDay.addingTimeInterval(-86400 * 9),
            pausedBy: pausedBy,
            compileRunId: "run-example",
            disclosure: WatchDisclosure(
                authoredBy: "integration",
                subscriptionId: "subscription-northstar",
                status: disclosureStatus,
                integrationName: "Studio assistant",
                interpretation: "an invoice that has not been paid reaches its due date",
                instruction: "Draft a payment reminder and leave it where I will see it."
            ),
            approval: WatchApprovalRecord(
                status: "approved",
                resolvedBy: "owner",
                createdAt: watchDay.addingTimeInterval(-86400 * 9),
                resolvedAt: watchDay.addingTimeInterval(-86400 * 9 + 420)
            ),
            externalAgent: watchPageAgent,
            delivery: WatchPageDelivery(
                route: route,
                lastConnectedAt: 1_899_990_000_000,
                firingEstimate: WatchFiringEstimate(perDay: 0.4, basis: "nominations")
            )
        )
    }

    static let watchPageDrifted = WatchPage(
        id: "watch-invoice-due",
        name: "invoice-due",
        status: "paused",
        request: "Tell me when an invoice I have not paid reaches its due date",
        stoppedCause: "drifted",
        delivery: nil,
        drift: WatchDrift(
            changedEntries: [
                WatchDrift.Entry(kind: "source", name: "Example Calendar", added: ["attachment"]),
                WatchDrift.Entry(kind: "person", name: "Maya Reeves"),
            ]
        )
    )

    static let watchPageUnavailable = WatchPage(
        id: "watch-invoice-due",
        name: "invoice-due",
        status: "paused",
        request: "Tell me when an invoice I have not paid reaches its due date",
        stoppedCause: "drifted",
        delivery: nil,
        drift: WatchDrift(
            validates: false,
            diagnostics: [WatchDrift.Diagnostic(message: "source \"example-invoices\" is not one this install has")]
        )
    )

    static let watchPageInstructions = PrivacyWatchInstructions(
        instructions: "Draft a payment reminder and leave it where I will see it.",
        prefer: .freshRun
    )

    static let watchHookSigned = WatchHook(
        id: "hook-1",
        format: "signed",
        host: "hooks.example.com",
        url: "https://hooks.example.com/omnesis",
        lastDeliveryAt: watchDay,
        previousSecretSigning: true
    )

    static let watchHookSuspended = WatchHook(
        id: "hook-2",
        format: "claude_task",
        host: "api.anthropic.com",
        triggerId: "trig_01ExampleInvoices",
        askGrantId: "grant-2",
        suspended: true,
        lastError: "the task answered HTTP 401"
    )

    static let watchCompileRecord = WatchCompileRecord(
        request: "Tell me when an invoice I have not paid reaches its due date",
        status: "completed",
        model: "example/compiler-large",
        startedAt: watchDay,
        attempts: [
            WatchCompileRecord.Attempt(fileName: "attempt-1.json", attempt: 1),
            WatchCompileRecord.Attempt(fileName: "attempt-2.json", attempt: 2),
        ]
    )

    static let watchFiringRowDelivered = WatchFiringRow(
        caught: WatchFiringRecord(
            seq: 15226,
            firedAt: "2030-03-17T17:55:00.000Z",
            noticedAt: "2030-03-17T17:55:00.000Z",
            documents: [WatchFiringDocument(id: "doc-chat", title: "Studio Northstar", sourceId: "example:local")],
            items: [
                WatchFiringItem(
                    id: "m-7",
                    docId: "doc-chat",
                    at: watchDay,
                    author: "Maya Reeves",
                    excerpt: "The deposit for the rehearsal room is due on Friday."
                ),
            ]
        ),
        sent: PrivacySubscriptionFiring(
            id: "firing-northstar-002",
            subscriptionId: "subscription-northstar",
            revisionId: "revision-2",
            workflowHandle: "workflow-northstar",
            createdAt: 1_900_000_500_000,
            deliveryStatus: "delivered",
            acceptedAt: 1_900_000_501_000,
            watchId: "watch-invoice-due",
            seq: 15226
        )
    )

    /// The same firing, as the record that authorised it keeps it.
    static let watchFiringDetail: SubscriptionFiringDetail? = try? JSONDecoder().decode(
        SubscriptionFiringDetail.self,
        from: Data(
            """
            {"id":"firing-northstar-002","subscriptionId":"subscription-northstar","revision":2,"seq":15226,
             "firedAt":1900000500000,"createdAt":1900000500000,
             "connectionDelivery":{"state":"handled","deliveredAt":1900000501000,"handledAt":1900000560000,
               "route":"webhook","streamOpen":false},
             "answerTasks":[{"taskId":"task-1","conversationId":"conversation-1","status":"released",
               "question":"Which invoice reached its due date?","createdAt":1900000560000}]}
            """.utf8
        )
    )
}
#endif
