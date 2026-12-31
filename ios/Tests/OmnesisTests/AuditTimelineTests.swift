// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class AuditTimelineTests: XCTestCase {
    // MARK: Decoding

    func testActivityPageSkipsRowsItCannotRead() throws {
        let json = """
        {"items":[
          {"id":"c1","at":30,"kind":"call","method":"create_watch","outcome":"ok",
           "connection":{"grantId":"g1","externalAgent":{"displayName":"Maya Reeves","source":"principal",
             "clientName":"Claude Code","futureField":1}},
           "subject":{"compiling":true},"watch":null,"webhookHost":null,"somethingNew":true},
          {"id":"x1","at":29,"kind":"teleport","connection":{}},
          {"id":"d1","at":28,"kind":"delivery","deliveryKind":"event","status":"delivered","attempts":2,
           "connection":{"grantId":"g1","externalAgent":{"displayName":"Maya Reeves","source":"principal"}},
           "watch":{"watchId":"w1","condition":"An invoice arrives","label":"Invoices"},
           "watchId":"w1","firingId":"f1","subscriptionId":"s1","webhookHost":"hooks.example.com"},
          {"id":"broken","kind":"call"},
          {"id":"o1","at":27,"kind":"decision","decision":"instructions_approved",
           "connection":{"externalAgent":{"displayName":"Maya Reeves","source":"principal"}},
           "watch":{"watchId":"w1","condition":"An invoice arrives","label":null}}
        ],"pageInfo":{"hasMore":true,"limit":50,"nextCursor":"next-1"}}
        """
        let page = try JSONDecoder().decode(WatchAgentActivityPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.items.map(\.id), ["c1", "d1", "o1"])
        XCTAssertEqual(page.nextCursor, "next-1")
        XCTAssertEqual(page.items[0].connection.externalAgent?.clientName, "Claude Code")
        XCTAssertEqual(auditAgentChoices(page.items.map(AuditTimelineEntry.activity)).first?.clientName, "Claude Code")
        XCTAssertEqual(page.items[1].watchId, "w1")
        XCTAssertEqual(page.items[1].firing?.firingId, "f1")
        let scope = WatchAuditScope(watchId: "w1", subscriptionId: nil, title: "Invoices")
        XCTAssertEqual(page.items.filter { scope.matches(.activity($0)) }.map(\.id), ["d1", "o1"])
        let older = WatchAuditScope(watchId: "other", subscriptionId: "s1", title: "Invoices")
        XCTAssertEqual(page.items.filter { older.matches(.activity($0)) }.map(\.id), ["d1"])
        let unrelated = WatchAuditScope(watchId: "w2", subscriptionId: nil, title: "Other")
        XCTAssertFalse(page.items.contains { unrelated.matches(.activity($0)) })
    }

    func testDecisionStillBelongsToTheWatchAfterItsLabelIsGone() throws {
        let json = """
        {"items":[{"kind":"decision","id":"decision-1","at":40,"decision":"instructions_approved",
          "watchId":"w1","watch":null}],"pageInfo":{"hasMore":false}}
        """
        let page = try JSONDecoder().decode(WatchAgentActivityPage.self, from: Data(json.utf8))
        let scope = WatchAuditScope(watchId: "w1", subscriptionId: nil, title: "Updates")
        let entry = try XCTUnwrap(page.items.first)
        XCTAssertTrue(scope.matches(.activity(entry)))
    }

    func testActivityPageWithoutMoreHasNoCursor() throws {
        let json = #"{"items":[],"pageInfo":{"hasMore":false,"limit":50,"nextCursor":"stale"}}"#
        let page = try JSONDecoder().decode(WatchAgentActivityPage.self, from: Data(json.utf8))
        XCTAssertNil(page.nextCursor)
    }

    func testExternalAgentFromAnOlderGatewayHasNoLogoIdentity() throws {
        let json = #"{"displayName":"Atlas (openclaw)","source":"token"}"#
        let agent = try JSONDecoder().decode(PrivacyExternalAgent.self, from: Data(json.utf8))
        XCTAssertNil(agent.clientName)
        XCTAssertNil(agent.deviceKind)
    }

    // MARK: Which rows show

    func testTicketCallsAndHandledOutcomesAreNotRows() {
        let ticket = Self.activity(id: "t", detail: .call(method: "get_watch_ticket", outcome: "ok", subject: nil, webhookHost: nil))
        let handled = Self.activity(id: "h", detail: .outcome(outcome: "handled", reason: nil, firing: firing))
        let followedUp = Self.activity(id: "f", detail: .outcome(outcome: "followed_up", reason: "unhandled", firing: firing))
        let created = Self.activity(id: "c", detail: .call(method: "create_watch", outcome: "ok", subject: nil, webhookHost: nil))
        XCTAssertFalse(auditTimelineShowsActivity(ticket))
        XCTAssertFalse(auditTimelineShowsActivity(handled))
        XCTAssertTrue(auditTimelineShowsActivity(followedUp))
        XCTAssertTrue(auditTimelineShowsActivity(created))
    }

    // MARK: The merge

    func testWindowHoldsBackRowsOlderThanAPartialLedgersTail() {
        let answers = AuditTimelineStream(
            source: .answer,
            entries: [entry("a1", 100, .answer), entry("a2", 50, .answer)],
            hasMore: true,
            partial: true
        )
        let watches = AuditTimelineStream(
            source: .watches,
            entries: [entry("w1", 90, .watches), entry("w2", 40, .watches)],
            hasMore: false,
            partial: false
        )
        let window = auditTimelineWindow([answers, watches])
        XCTAssertEqual(window.entries.map(\.id), ["a1", "w1"])
        XCTAssertEqual(window.boundary, 50)
        XCTAssertEqual(window.next, [.answer])
    }

    func testWindowShowsEverythingOnceEveryLedgerIsComplete() {
        let streams = [
            AuditTimelineStream(source: .answer, entries: [entry("a", 10, .answer)], hasMore: false, partial: false),
            AuditTimelineStream(source: .direct, entries: [entry("d", 10, .direct)], hasMore: false, partial: false),
        ]
        let window = auditTimelineWindow(streams)
        XCTAssertEqual(window.entries.map(\.id), ["a", "d"], "a tie sorts by id")
        XCTAssertEqual(window.boundary, Int64.min)
        XCTAssertTrue(window.next.isEmpty)
    }

    func testAnEmptyPartialLedgerHoldsBackEverything() {
        let streams = [
            AuditTimelineStream(source: .answer, entries: [entry("a", 10, .answer)], hasMore: false, partial: false),
            AuditTimelineStream(source: .reviews, entries: [], hasMore: true, partial: true),
        ]
        let window = auditTimelineWindow(streams)
        XCTAssertTrue(window.entries.isEmpty)
        XCTAssertEqual(window.next, [.reviews])
    }

    func testACappedDirectListBoundsTheWindowWithoutPaging() {
        let streams = [
            AuditTimelineStream(source: .answer, entries: [entry("a", 10, .answer)], hasMore: false, partial: false),
            AuditTimelineStream(source: .direct, entries: [entry("d", 20, .direct)], hasMore: false, partial: true),
        ]
        let window = auditTimelineWindow(streams)
        XCTAssertEqual(window.entries.map(\.id), [])
        XCTAssertTrue(window.next.isEmpty)
    }

    func testFilterNarrowsByKindAndAgent() {
        let entries = [
            entry("a", 3, .answer, agent: "Maya"),
            entry("w", 2, .watches, agent: "Jamie"),
            entry("d", 1, .direct, agent: "Maya"),
        ]
        XCTAssertEqual(entries.filter(AuditTimelineFilter(kind: .watches).matches).map(\.id), ["w"])
        XCTAssertEqual(entries.filter(AuditTimelineFilter(agent: "Maya").matches).map(\.id), ["a", "d"])
        XCTAssertEqual(auditTimelineAgents(entries), ["Jamie", "Maya"])
    }

    func testDaysGroupConsecutiveEntries() {
        let now: Int64 = 1_700_000_000_000
        let days = auditTimelineDays([entry("a", now, .answer), entry("b", now - 1, .direct), entry("c", 0, .direct)], now: now)
        XCTAssertEqual(days.map(\.heading), ["Today", "Date unknown"])
        XCTAssertEqual(days.first?.entries.count, 2)
    }

    // MARK: Sentences

    func testDeliveryAndUnsentSentences() {
        let delivered = watchActivityDisplay(Self.activity(
            id: "d",
            watch: WatchActivityWatch(watchId: "w1", condition: "An invoice arrives", label: "Invoices"),
            detail: .delivery(
                channel: nil,
                deliveryKind: "event",
                status: "delivered",
                attempts: 2,
                lastError: nil,
                webhookHost: "hooks.example.com",
                firing: firing
            )
        ))
        XCTAssertEqual(delivered.sentence, "Omnesis told Maya Reeves that “Invoices” fired")
        XCTAssertEqual(delivered.status, AuditTimelineStatus(label: "Delivered", tone: .done))
        XCTAssertEqual(delivered.detail, "to hooks.example.com · after 2 attempts")

        let abandoned = watchActivityDisplay(Self.activity(
            id: "a",
            detail: .delivery(
                channel: nil,
                deliveryKind: "event",
                status: "abandoned",
                attempts: 5,
                lastError: "HTTP 500",
                webhookHost: nil,
                firing: nil
            )
        ))
        XCTAssertEqual(abandoned.sentence, "Omnesis told Maya Reeves a watch fired")
        XCTAssertEqual(abandoned.status?.tone, .failed)
        XCTAssertEqual(abandoned.detail, "HTTP 500")
    }

    func testCallSentences() {
        let paused = watchActivityDisplay(Self.activity(
            id: "p",
            watch: WatchActivityWatch(watchId: "w1", condition: "A package ships"),
            detail: .call(
                method: "update_watch",
                outcome: "ok",
                subject: WatchActivityCallSubject(watchId: "w1", paused: true),
                webhookHost: nil
            )
        ))
        XCTAssertEqual(paused.sentence, "Maya Reeves paused “A package ships”")
        XCTAssertNil(paused.status)

        let refused = watchActivityDisplay(Self.activity(
            id: "r",
            detail: .call(
                method: "update_watch",
                outcome: "refused",
                subject: WatchActivityCallSubject(watchId: "gone", instructionsChange: true),
                webhookHost: nil
            )
        ))
        XCTAssertEqual(refused.sentence, "Maya Reeves tried to ask to change what a watch does when it fires")
        XCTAssertEqual(refused.status, AuditTimelineStatus(label: "Refused", tone: .review))
        XCTAssertEqual(refused.detail, "That watch no longer exists.")

        let digest = watchActivityDisplay(
            Self.activity(id: "s", detail: .call(method: "sha256:abc", outcome: "ok", subject: nil, webhookHost: nil))
        )
        XCTAssertEqual(digest.sentence, "Maya Reeves made a watch call")
    }

    func testOwnerDecisionSentences() {
        let watch = WatchActivityWatch(watchId: "w1", condition: "An invoice arrives", label: "Invoices")
        let approved = watchActivityDisplay(
            Self.activity(id: "a", watch: watch, detail: .instructionDecision(decision: "instructions_approved"))
        )
        XCTAssertEqual(approved.status?.label, "You approved")
        let kept = watchActivityDisplay(Self.activity(id: "k", watch: watch, detail: .instructionDecision(decision: "instructions_kept")))
        XCTAssertEqual(kept.sentence, "You kept the current instructions for “Invoices”")
    }

    func testReviewStatusNamesWhoDecided() {
        XCTAssertEqual(watchReviewStatus(approval(status: "denied", by: .owner)).label, "You declined")
        XCTAssertEqual(watchReviewStatus(approval(status: "denied", by: .policy)).label, "Refused by your privacy policy")
        XCTAssertEqual(watchReviewStatus(approval(status: "approved", by: nil)).label, "Approved")
        XCTAssertEqual(watchReviewStatus(approval(status: "expired", by: nil)).tone, .neutral)
        XCTAssertEqual(watchReviewStatus(approval(status: "later", by: nil)).label, "Unknown")
    }

    // MARK: Logos

    func testAgentBrandMatchesRegisteredAppNamesOnly() {
        XCTAssertEqual(agentBrandMark(clientName: "Claude Code"), .provider(id: "anthropic"))
        XCTAssertEqual(agentBrandMark(clientName: "Claude Code 14"), .provider(id: "anthropic"))
        XCTAssertEqual(agentBrandMark(clientName: "claude_cli_8"), .provider(id: "anthropic"))
        XCTAssertEqual(agentBrandMark(clientName: "Claude Apps 8"), .portalImage(path: "portal/img/agents/claude.svg"))
        XCTAssertEqual(agentBrandMark(clientName: "Muse 14"), .provider(id: "meta"))
        XCTAssertNil(agentBrandMark(clientName: "Muse Tools"))
        XCTAssertEqual(agentBrandMark(clientName: "codex_cli_rs"), .provider(id: "openai"))
        XCTAssertEqual(agentBrandMark(clientName: "Anthropic Workbench"), .portalImage(path: "portal/img/agents/claude.svg"))
        XCTAssertEqual(agentBrandMark(clientName: "Hermes Agent"), .portalImage(path: "portal/img/agents/hermes.png"))
        XCTAssertNil(agentBrandMark(clientName: "Studio Northstar"))
        XCTAssertNil(agentBrandMark(clientName: nil))
    }

    func testFilterIncludesDirectAndUsesFirstRecognisedRegisteredClientOnly() {
        func direct(_ name: String, _ client: String?) -> AuditTimelineEntry {
            .direct(DirectAuditSessionSummary(
                id: "session-\(name)-\(client ?? "legacy")",
                ownerId: "owner",
                principalId: "principal",
                principalName: name,
                credentialId: "credential",
                grantId: "grant",
                explicitKey: nil,
                heuristicKey: "group",
                createdAt: 1,
                lastEventAt: 2,
                eventCount: 1,
                clientName: client
            ))
        }

        let entries = [
            direct("Terminal", nil),
            direct("Terminal", "Claude CLI 8"),
            direct("Terminal", "Muse 8"),
            direct("Muse 14", nil),
            direct("Notebook", "Muse 14"),
        ]
        XCTAssertEqual(auditAgentChoices(entries), [
            AuditAgentChoice(name: "Muse 14", clientName: nil, deviceKind: nil),
            AuditAgentChoice(name: "Notebook", clientName: "Muse 14", deviceKind: nil),
            AuditAgentChoice(name: "Terminal", clientName: "Claude CLI 8", deviceKind: nil),
        ])
        XCTAssertNil(auditAgentChoices([entries[0]]).first?.clientName)
    }

    // MARK: The model

    @MainActor
    func testOldGatewayWithoutWatchLedgersShowsAnswersAndDirect() async {
        let model = AuditTimelineModel(loaders: AuditTimelineModel.Loaders(
            answers: { _ in AuditTimelineModel.Page(items: [], nextCursor: nil) },
            direct: { _ in throw GatewayClient.Error.notFound },
            reviews: { _ in throw GatewayClient.Error.notFound },
            activity: { _ in throw GatewayClient.Error.notFound }
        ))
        await model.refresh()
        XCTAssertEqual(model.kinds, [.all, .answer])
        XCTAssertTrue(model.isLoaded(.all))
        XCTAssertNil(model.stream(.watches).error)
    }

    @MainActor
    func testFailingLedgerKeepsItsErrorToItself() async {
        let model = AuditTimelineModel(loaders: AuditTimelineModel.Loaders(
            answers: { _ in throw GatewayClient.Error.serverError(status: 500, body: "") },
            direct: { _ in [] },
            reviews: nil,
            activity: { _ in
                AuditTimelineModel.Page(items: [
                    Self.activity(id: "t", detail: .call(method: "get_watch_ticket", outcome: "ok", subject: nil, webhookHost: nil)),
                    Self.activity(id: "c", detail: .call(method: "list_watches", outcome: "ok", subject: nil, webhookHost: nil)),
                ], nextCursor: "more")
            }
        ))
        await model.refresh()
        XCTAssertNotNil(model.stream(.answer).error)
        XCTAssertEqual(model.kinds, [.all, .answer, .direct, .watches])
        XCTAssertEqual(model.stream(.watches).entries.map(\.id), ["watch:call:c"])
        XCTAssertTrue(model.stream(.watches).paging.canLoadMore)
    }

    // MARK: Held answers beyond the loaded ones

    private static func held(_ number: Int, status: PrivacyApprovalStatus = .pending) -> PrivacyApprovalDetail {
        PrivacyApprovalDetail(
            id: "approval-\(number)", taskId: "held-\(number)", workflowId: "w", conversationId: "c", workflowName: "Answer",
            status: status, createdAt: Int64(number), expiresAt: Int64(number), resolvedAt: nil, workflowPurpose: "Answer",
            question: "Invented question \(number)", candidateAnswer: "An invented held answer.",
            review: PrivacyReviewRecord(
                recipeVersion: "1", provider: nil, model: nil, confidence: nil, policyRevision: "1", findings: [], rationale: ""
            )
        )
    }

    private static func waiting(_ numbers: [Int]) -> PrivacyApprovalPage {
        PrivacyApprovalPage(approvals: numbers.map { number in
            PrivacyApprovalSummary(
                id: "approval-\(number)", taskId: "held-\(number)", workflowId: "w", conversationId: "c", workflowName: "Answer",
                status: .pending, createdAt: Int64(number), expiresAt: Int64(number), resolvedAt: nil
            )
        }, nextCursor: nil, totalCount: numbers.count)
    }

    @MainActor
    private func heldModel(
        loaded: [Int],
        waiting: @escaping @Sendable () async throws -> PrivacyApprovalPage,
        held: @escaping @Sendable (String) async throws -> PrivacyApprovalDetail
    ) async
        -> AuditTimelineModel {
        let exchanges = loaded.map { PrivacyExchangePresentation(held: Self.held($0)) }
        let model = AuditTimelineModel(loaders: AuditTimelineModel.Loaders(
            answers: { _ in AuditTimelineModel.Page(items: exchanges, nextCursor: "older") },
            direct: { _ in [] },
            waiting: waiting,
            held: held
        ))
        await model.refresh()
        return model
    }

    @MainActor
    func testAnAnswerHeldBeforeTheLoadedOnesIsPinnedOnce() async {
        let model = await heldModel(loaded: [1], waiting: { Self.waiting([1, 90]) }, held: { id in
            XCTAssertEqual(id, "approval-90", "A loaded one needs no second read")
            return Self.held(90)
        })
        XCTAssertEqual(model.pinnedAnswers.compactMap(\.approval?.id), ["approval-90", "approval-1"])
        XCTAssertEqual(model.waitingCount, 2)
        XCTAssertNil(model.heldError)
    }

    @MainActor
    func testTheSoonestToLapseArePinnedAndTheRestAreCounted() async {
        let model = await heldModel(loaded: [], waiting: { Self.waiting([7, 6, 5, 4, 3, 2]) }, held: { id in
            Self.held(Int(id.dropFirst("approval-".count)) ?? 0)
        })
        XCTAssertEqual(model.pinnedAnswers.compactMap(\.approval?.id), (2...6).map { "approval-\($0)" })
        XCTAssertEqual(model.waitingCount, 6)
    }

    @MainActor
    func testAGatewayWithoutTheListPinsTheLoadedAnswersAndReportsNothing() async {
        for failure in [GatewayClient.Error.notFound, .decoding("no totalCount")] {
            let model = await heldModel(loaded: [1], waiting: { throw failure }, held: { _ in throw failure })
            XCTAssertEqual(model.pinnedAnswers.compactMap(\.approval?.id), ["approval-1"])
            XCTAssertNil(model.heldError)
        }
    }

    @MainActor
    func testAHeldAnswerThatCannotBeReadIsReportedAndOneAlreadyDecidedIsNot() async {
        let model = await heldModel(loaded: [], waiting: { Self.waiting([1, 2, 3]) }, held: { id in
            switch id {
            case "approval-1": throw GatewayClient.Error.notFound
            case "approval-2": throw GatewayClient.Error.serverError(status: 500, body: "")
            default: Self.held(3)
            }
        })
        XCTAssertEqual(model.pinnedAnswers.compactMap(\.approval?.id), ["approval-3"])
        XCTAssertEqual(model.heldError as? GatewayClient.Error, .serverError(status: 500, body: ""))
    }

    // MARK: Fixtures

    private let firing = WatchActivityFiring(watchId: "w1", firingId: "f1", subscriptionId: "s1")

    private static func activity(id: String, watch: WatchActivityWatch? = nil, detail: WatchAgentActivityDetail) -> WatchAgentActivity {
        WatchAgentActivity(
            id: id,
            at: 1_700_000_000_000,
            connection: WatchActivityConnection(
                externalAgent: PrivacyExternalAgent(displayName: "Maya Reeves", source: .principal)
            ),
            watch: watch,
            detail: detail
        )
    }

    private func entry(_ id: String, _ at: Int64, _ source: AuditTimelineSource, agent: String = "Maya") -> AuditTimelineEntry {
        AuditTimelineEntry(
            id: id,
            source: source,
            at: at,
            agent: agent,
            value: .activity(Self.activity(id: id, detail: .unsent(firing: firing)))
        )
    }

    private func approval(status: String, by: PrivacySubscriptionResolver?) -> PrivacySubscriptionApprovalSummary {
        PrivacySubscriptionApprovalSummary(
            id: "approval-example",
            subscriptionId: "subscription-example",
            workflowHandle: "workflow-example",
            integration: PrivacyExternalAgent(displayName: "Maya Reeves", source: .principal),
            status: status,
            interpretedCondition: PrivacyInterpretedCondition(summary: "An invoice from Studio Northstar arrives"),
            revisionId: "revision-example",
            revision: 1,
            createdAt: 1_700_000_000_000,
            expiresAt: 1_700_000_600_000,
            resolvedAt: nil,
            resolvedBy: by
        )
    }
}
