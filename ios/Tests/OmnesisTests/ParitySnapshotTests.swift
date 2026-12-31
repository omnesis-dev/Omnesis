// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

/// What the app says when something was refused, is gone, or is not there yet.
extension PreviewSnapshotTests {
    func testAnswerFailuresByCause() {
        let failures = [
            AgentTurnFailure(code: "http_api_error", message: "The provider refused the key.", provider: .init(status: 401)),
            AgentTurnFailure(code: "http_api_error", message: "Payment required.", provider: .init(status: 402)),
            AgentTurnFailure(code: "model_unavailable", message: "The model is not available."),
            AgentTurnFailure(code: "codex_usage_limited", message: "Limit reached."),
            AgentTurnFailure(code: "http_request_error", message: "Connection refused."),
        ]
        snapshot(
            VStack(spacing: 16) {
                ForEach(Array(failures.enumerated()), id: \.offset) { index, failure in
                    AgentTurnFailureView(failure: failure, showsDetails: index == 0)
                }
            }
            .padding()
            .frame(maxHeight: .infinity, alignment: .top)
            .background(Theme.bgPrimary)
            .environment(AppStore.preview()),
            name: "agent-answer-failures"
        )
    }

    func testAgentConversationGone() {
        let store = AppStore.preview(agentPreview: .init())
        store.agent.installPreviewTranscriptLoading(title: "Trip planning")
        store.agent.installPreviewFatal(error: GatewayClient.Error.notFound)
        store.agent.composerDraft = "When does the train leave?"
        XCTAssertTrue(store.agent.conversationIsGone)
        snapshot(AgentView(menuOpen: .constant(false)).environment(store), name: "agent-conversation-gone")
    }

    func testAddSourceWithNoComputer() {
        let flow = AddSourcePreviewData.flow(AddSourcePreviewData.notes, .noComputer)
        snapshot(AddSourceStagePreview(flow: flow), name: "add-source-no-computer")
    }

    func testWatchRequestTheCheckLeftToTheOwner() {
        for (cause, name) in [(PrivacyReviewFallbackCause.lowConfidence, "unsure"), (.requestFailed, "could-not-run")] {
            let asked = PreviewMocks.subscriptionWatchReviewNeedsApproval
            let review = PrivacyReviewRecord(
                recipeVersion: asked.recipeVersion,
                provider: asked.provider,
                model: asked.model,
                confidence: 0.4,
                policyRevision: asked.policyRevision,
                policyFamilyId: asked.policyFamilyId,
                policyFamilyName: asked.policyFamilyName,
                findings: asked.findings,
                rationale: cause == .lowConfidence ? "It is unclear whether the reminder says anything about health." : "",
                fallbackCause: cause
            )
            let detail = PreviewMocks.watchApprovalDetail(
                id: "watch-\(name)",
                status: "pending",
                condition: "a clinic appointment reminder arrives",
                purpose: "Add clinic appointments to the owner's planner",
                categories: ["health"],
                review: review,
                resolvedBy: nil
            )
            snapshot(
                NavigationStack { PrivacySubscriptionApprovalDetailView(previewDetail: detail) }.environment(AppStore.preview()),
                name: "watch-request-check-\(name)",
                size: CGSize(width: 393, height: 1500)
            )
        }
    }

    func testAnUnsureAnswerCheckIsNotDrawnAsFailed() {
        let base = PreviewMocks.privacyReviewFailedExchange
        let held = PrivacyExchangePresentation(
            taskId: "task-unsure",
            conversationId: base.conversationId,
            workflowId: base.workflowId,
            externalAgent: base.externalAgent,
            workflow: base.workflow,
            question: base.question,
            status: .denied,
            outcome: .notShared,
            createdAt: base.createdAt,
            resolvedAt: base.resolvedAt,
            sharedAnswer: nil,
            draftAnswer: base.draftAnswer,
            pendingCandidate: nil,
            reductions: [],
            approval: nil,
            userDecision: nil,
            denialReason: .approvalNotAvailable,
            review: PrivacyExchangeReview(fallbackCause: .lowConfidence, findings: [], rationale: "It is unclear whose route this is.")
        )
        snapshot(
            NavigationStack { PrivacyExchangeDetailView(previewExchange: held) }.environment(AppStore.preview()),
            name: "privacy-check-unsure",
            size: CGSize(width: 393, height: 1500)
        )
    }

    func testAnotherSearchModelIsConfirmed() throws {
        let overview = ModelsPreviewData.overview()
        let cap = try XCTUnwrap(overview.capabilities.first { $0.role == ModelManagement.searchRole })
        let option = try XCTUnwrap(
            ModelManagement.pickerOptions(capabilityRole: cap.role, overview: overview).first { $0.providerId != "local" }
        )
        for (scheme, suffix) in [(ColorScheme.dark, ""), (.light, "-light")] {
            renderInWindow(
                ModelPickerSheet(
                    cap: cap, overview: overview, currentlyConfigured: true, previewSelectedBackend: nil, previewSearchOption: option
                )
                .environment(AppStore.preview()),
                name: "search-model-confirmation\(suffix)",
                scheme: scheme,
                capturePresentedChrome: true
            )
        }
    }

    func testSearchScoresNameTimeAndMatchStrength() {
        snapshot(
            ScoreBreakdownStrip(breakdown: SearchScoreBreakdown(
                bm25Rank: 4,
                vectorRank: nil,
                imageRank: 2,
                imageStrength: 0.71,
                rrfScore: 0.016,
                rankBonus: nil,
                typeBoost: nil,
                relevanceBoost: nil,
                sourcePrior: nil,
                finalScore: 0.0325,
                temporalRank: 1
            ))
            .padding()
            .background(Theme.bgPrimary),
            name: "search-score-strip",
            size: CGSize(width: 393, height: 120)
        )
    }

    func testLinkedDocumentNamesItsRelation() throws {
        let store = AppStore.preview()
        let ref = try JSONDecoder().decode(OutboundRef.self, from: Data("""
        {"targetDocId":"photo-cake","targetTitle":"Birthday cake","targetSourceId":"photos:local","linkType":"same-picture",
         "rawTarget":"photo-cake","normalizedTarget":"photo-cake"}
        """.utf8))
        snapshot(
            NavigationStack { LinkedDocumentRow(ref, store: store).padding() }.environment(store),
            name: "linked-document-relation",
            size: CGSize(width: 393, height: 160)
        )
    }
}
