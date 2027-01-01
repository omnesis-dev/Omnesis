// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Renders what waits for the owner: the Assistants page with every kind waiting, a watch request,
/// a watch change, the devices waiting to join, the page that lists all of it, and the sidebar's row. Invented data only.
@MainActor
final class DesktopApprovalRenderTests: XCTestCase {
    private let size = CGSize(width: 1080, height: 740)
    private typealias Fixture = ApprovalFixtures

    private func render(_ view: some View, _ name: String, store: DesktopStore,
                        validate: ((NSView) throws -> Void)? = nil) async throws {
        try await DesktopSnapshotRenderer.render(NavigationStack { view }.environment(store), name: name, size: size, validate: validate)
    }

    /// A store whose lists hold one item of every kind, read as the first lists so nothing is announced.
    private func waitingStore() throws -> DesktopStore {
        let store = DesktopStore.preview()
        store.approvals.notifier = RecordingApprovalNotifier()
        let now = Date()
        let millis = Int64(now.timeIntervalSince1970 * 1000)
        let device = try JSONDecoder().decode(GatewayPairingApprovalRequest.self, from: Data(
            #"{"requestId":"6f1c2b8e-1d4a-4c55-9a2e-0b7c1d2e3f40","kind":"ios","name":"Maya's iPhone","status":"pending","verificationCode":"4821-1937","expiresAt":\#(Double(millis) + 540_000)}"#
                .utf8
        ))
        let formatter = ISO8601DateFormatter()
        store.approvals.apply(
            answers: [PrivacyApprovalSummary(
                id: "a1", taskId: "t1", workflowId: "w1", conversationId: "c1", workflowName: "Answer",
                externalAgent: PrivacyExternalAgent(displayName: "ChatGPT", integrationSlug: "chatgpt", source: .principal),
                status: .pending, createdAt: millis - 120_000, expiresAt: millis + 3_000_000, resolvedAt: nil
            )],
            connections: [AccessPendingRequest(id: "r1", clientName: "Claude", createdAt: millis - 60000, expiresAt: millis + 540_000)],
            deviceRequests: [device],
            joinRequests: [DesktopTailscaleJoinRequest(
                id: "j1", name: "studio-mac", machine: "studio-mac", os: "macOS", login: "maya@example.com",
                requestedAt: formatter.string(from: now), expiresAt: formatter.string(from: now.addingTimeInterval(500))
            )],
            watchRequests: [PrivacySubscriptionApprovalSummary(
                id: "w1", subscriptionId: "s1", workflowHandle: "invoices",
                integration: PrivacyExternalAgent(displayName: "Claude", integrationSlug: nil, source: .token),
                status: "pending", interpretedCondition: PrivacyInterpretedCondition(summary: "A new invoice from Stellar Sound arrives"),
                revisionId: "r", revision: 1, createdAt: millis - 30000, expiresAt: millis + 3_000_000, resolvedAt: nil
            )],
            watchChanges: [Fixture.watchChange("watch-2")],
            now: now
        )
        return store
    }

    func testAssistantsPageListsEveryAssistantDecisionWaiting() async throws {
        let store = try waitingStore()
        let connections = DesktopConnections()
        connections.overview = try JSONDecoder().decode(AccessOverview.self, from: Data(#"{"principals":[],"sources":[],"policyFamilies":[]}"#.utf8))
        try await render(DesktopAssistantsView(context: nil, connections: connections), "approvals-assistants-waiting", store: store) {
            for text in ["Waiting for you", "Claude wants to connect", "ChatGPT wants an answer", "Claude wants a watch",
                         "Change “Invoices from Stellar Sound”?"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(text, in: $0), text)
            }
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("studio-mac", in: $0), "Devices wait on the Devices page")
        }
    }

    func testDevicesWaitingShowAccountSignInsAndTailscaleJoins() async throws {
        let store = try waitingStore()
        try await render(DesktopPage(title: "Devices", subtitle: "Phones and computers that use your library.") {
            DesktopWaitingDevices(opened: .constant(nil))
        },
                         "approvals-devices-waiting", store: store) {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Maya's iPhone wants to use your library", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("studio-mac wants to collect for your library", in: $0))
        }
    }

    func testTheApprovalsPageListsEverythingThatWaits() async throws {
        let store = try waitingStore()
        try await render(DesktopApprovalsPage(), "approvals-page", store: store) {
            for text in ["Approvals waiting", "Claude wants to connect", "Expires in", "ChatGPT wants an answer", "Claude wants a watch",
                         "Maya's iPhone wants to use your library", "studio-mac wants to collect for your library"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(text, in: $0), text)
            }
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Waiting for you", in: $0), "The page's title says it already")
        }
        let quiet = DesktopStore.preview()
        try await render(DesktopApprovalsPage(), "approvals-page-empty", store: quiet) {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Nothing is waiting for you", in: $0))
        }
    }

    func testTheSidebarHasOneRowWithTheNumberOnlyWhileSomethingWaits() async throws {
        let store = try waitingStore()
        try await render(DesktopSidebar().frame(width: 230), "approvals-sidebar", store: store) {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Approvals waiting", in: $0))
        }
        try await render(DesktopSidebar().frame(width: 230), "approvals-sidebar-none", store: DesktopStore.preview()) {
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Approvals waiting", in: $0))
        }
    }

    func testWatchExampleOpensTheMatchedItemAndStillOpensOlderSamplesWithoutMetadata() throws {
        let samples = try JSONDecoder().decode([PrivacyWatchFiringEstimate.Sample].self, from: Data("""
        [
          {"seq":1, "docId":"doc-1", "sourceId":"inbox:projects", "title":"Plans", "itemId":"part-2"},
          {"seq":2, "docId":"doc-2"},
          {"seq":3, "title":"No longer available"}
        ]
        """.utf8))
        XCTAssertEqual(samples[0].sourceId, "inbox:projects")
        XCTAssertEqual(DesktopWatchRequestView.document(for: samples[0]),
                       DesktopDocumentSelection(id: "doc-1", title: "Plans", originalURL: nil, itemId: "part-2"))
        XCTAssertNil(samples[1].sourceId)
        XCTAssertEqual(DesktopWatchRequestView.document(for: samples[1]),
                       DesktopDocumentSelection(id: "doc-2", title: "Untitled", originalURL: nil))
        XCTAssertNil(DesktopWatchRequestView.document(for: samples[2]))
    }

    func testWatchRequestPage() async throws {
        let store = try waitingStore()
        let millis = Int64(Date().timeIntervalSince1970 * 1000)
        let detail = PrivacySubscriptionApprovalDetail(
            id: "w1", subscriptionId: "s1", workflowHandle: "invoices",
            integration: PrivacyExternalAgent(displayName: "Claude", integrationSlug: nil, source: .token),
            status: "pending", interpretedCondition: PrivacyInterpretedCondition(summary: "A new invoice from Stellar Sound arrives"),
            interpretation: PrivacyInterpretedCondition(summary: "A new invoice from Stellar Sound arrives"),
            workflowId: "wf1", integrationDeviceId: nil, integrationDevice: nil,
            connection: PrivacySubscriptionConnection(grantId: "g1", name: "Claude"),
            workflow: PrivacySubscriptionWorkflow(id: "wf1", name: "Invoices", purpose: "Keep the Q4 budget review current."),
            revisionId: "r", revision: 1, createdAt: millis - 30000, expiresAt: millis + 3_000_000, resolvedAt: nil,
            condition: PrivacySubscriptionCondition(description: "An invoice from Stellar Sound"),
            reaction: PrivacySubscriptionReaction(instruction: "Add the amount to the Q4 budget review."),
            categories: [], policyRevision: "p1",
            privacyReview: PrivacyReviewRecord(
                recipeVersion: "v1", provider: "example", model: "reviewer-1", confidence: 0.4, policyRevision: "p1",
                policyFamilyId: "work", policyFamilyName: "Work safe",
                findings: [PrivacyFinding(category: "finance", detailLevel: .existence, subject: .user, disposition: .approval,
                                          description: "That an invoice arrived.")],
                rationale: "The amount could be read from the signal.", fallbackCause: .lowConfidence
            )
        )
        try await render(DesktopWatchRequestView(request: store.approvals.watchRequests[0], model: DesktopWatchRequestModel(detail: detail)),
                         "approvals-watch-request", store: store) {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Approve this watch?", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Claude wants a watch on your private library.", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Approve Watch", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Don’t Allow", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Workflow handle", in: $0))
            for text in ["Privacy check", "was not sure enough to decide, so it left the decision to you",
                         "The amount could be read", "Finance", "Reviewed under Work safe"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(text, in: $0), text)
            }
        }
    }

    func testADecidedWatchRequestShowsItsOutcomeAndNoButtons() async throws {
        let store = try waitingStore()
        let millis = Int64(Date().timeIntervalSince1970 * 1000)
        let detail = PrivacySubscriptionApprovalDetail(
            id: "w1", subscriptionId: "s1", workflowHandle: "invoices",
            integration: PrivacyExternalAgent(displayName: "Claude", integrationSlug: nil, source: .token),
            status: "approved", interpretedCondition: PrivacyInterpretedCondition(summary: "A new invoice arrives"),
            interpretation: PrivacyInterpretedCondition(summary: "A new invoice arrives"),
            workflowId: "wf1", integrationDeviceId: nil, integrationDevice: nil,
            workflow: PrivacySubscriptionWorkflow(id: "wf1", name: "Invoices", purpose: "Keep the Q4 budget review current."),
            revisionId: "r", revision: 1, createdAt: millis - 30000, expiresAt: millis + 3_000_000, resolvedAt: millis - 1000,
            condition: PrivacySubscriptionCondition(description: "An invoice"),
            reaction: PrivacySubscriptionReaction(instruction: "Add the amount to the Q4 budget review."),
            categories: ["finance"], policyRevision: "p1", resolvedBy: .owner,
            deliverTo: PrivacyWatchTaskDestination(
                watchId: "s1", triggerId: "trig_invented", awaitingOwner: true, askGrantId: "g1", askConnectionName: "Claude"
            ),
            firingEstimate: PrivacyWatchFiringEstimate(
                watchId: "s1", perDay: 1.5, basis: "firings",
                samples: [.init(seq: 1, docId: "doc-1", title: "Invoice 42", sourceId: "inbox:projects")],
                requiresOwnerApproval: true
            )
        )
        try await render(DesktopWatchRequestView(request: store.approvals.watchRequests[0], model: DesktopWatchRequestModel(detail: detail)),
                         "approvals-watch-request-decided", store: store) {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("You approved", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains(DesktopWatchRequestCopy.taskStillWaiting, in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("trig_invented", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Invoice 42", in: $0))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("You need to approve", in: $0))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("watch-example-0", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Privacy categories: finance", in: $0))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Approve Watch", in: $0), "A decided request offers no decision")
        }
    }

    func testWatchChangePage() async throws {
        let store = try waitingStore()
        let state = WatchInstructionsState(
            current: PrivacyWatchInstructions(instructions: "Summarise each invoice in one line.", prefer: .freshRun),
            change: WatchInstructionsChange(
                id: "c1",
                proposed: PrivacyWatchInstructions(instructions: "Summarise each invoice and add it to the Q4 budget review.",
                                                   prefer: .sameConversation),
                requestedAt: Date()
            )
        )
        try await render(DesktopWatchChangeView(change: store.approvals.watchChanges[0], model: DesktopWatchChangeModel(state: state)),
                         "approvals-watch-change", store: store) {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Use New Instructions", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Summarise each invoice in one line.", in: $0))
        }
    }

    /// A library that takes this decision only in the browser is opened at the watch, not at its first page.
    func testAWatchChangeDecidedInTheBrowserOpensItsWatch() async throws {
        let store = try waitingStore()
        let change = try XCTUnwrap(store.approvals.watchChanges.first)
        let fixture = try PortalFixture { _ in .status(404) }
        defer { fixture.cleanup() }
        store.api = fixture.api
        store.approvals.features.capabilities = try JSONDecoder().decode(GatewayCapabilities.self, from: Data("{}".utf8))
        var opened: [URL] = []
        store.openURL = { opened.append($0); return true }
        let state = WatchInstructionsState(
            current: nil,
            change: WatchInstructionsChange(
                id: "c1", proposed: PrivacyWatchInstructions(instructions: "Add each invoice to the Q4 budget review.", prefer: .freshRun),
                requestedAt: Date()
            )
        )
        try await DrawnPage.press(
            DesktopWatchChangeView(change: change, model: DesktopWatchChangeModel(state: state)), store, "watch-change-browser"
        ) { !opened.isEmpty }
        XCTAssertTrue(try XCTUnwrap(opened.first).path.hasSuffix("/" + change.watchId), "\(opened)")
    }
}
