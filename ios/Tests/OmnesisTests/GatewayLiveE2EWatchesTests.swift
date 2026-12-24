// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The watch page of a watch an agent keeps, against a live gateway.
final class GatewayLiveE2EWatchesTests: GatewayLiveE2ECase {
    private static let request = "Tell me whenever a new email arrives so I can file invoices"

    private var watches: WatchesClient {
        WatchesClient(baseURL: baseURL, token: token, session: session)
    }

    private func subscription(of watchId: String) async throws -> String {
        try await required(watches.watchPage(watchId: watchId).disclosure).subscriptionId
    }

    func testTheGatewaySaysWhatItsWatchesCanDo() async throws {
        let status = try await search.getStatus()
        XCTAssertEqual(status.watchCompilerAssigned, true)
        XCTAssertEqual(status.lab?.watches, true)
        XCTAssertTrue(status.capabilities.supportsOwnerActions)
        XCTAssertTrue(status.capabilities.supportsWatchInstructionsDecide)
        XCTAssertTrue(status.capabilities.supportsWatchOwnerPause)
        XCTAssertTrue(status.capabilities.supportsWatchCompileTranscript)
    }

    func testAWatchPageSaysWhatItWaitsForAndWhoAsked() async throws {
        let listed = try await watches.listWatches().first { $0.id == fixture.watchId }
        XCTAssertEqual(listed?.status, "active")
        XCTAssertEqual(listed?.request, Self.request)
        let page = try await watches.watchPage(watchId: fixture.watchId)
        XCTAssertEqual(page.id, fixture.watchId)
        XCTAssertEqual(page.disclosure?.interpretation, Self.request)
        XCTAssertEqual(page.approval?.status, "approved")
        XCTAssertNotNil(page.approval?.resolvedAt)
        XCTAssertEqual(page.externalAgent?.displayName, "Fictional mail assistant")
        XCTAssertEqual(page.disclosure?.subscriptionId.isEmpty, false)
        XCTAssertNotNil(page.addedAt)
        XCTAssertNotNil(page.delivery?.route)
        XCTAssertNil(page.drift)
        let definition = try await watches.fetchDefinition(watchId: fixture.watchId)
        XCTAssertTrue(definition.contains("file-new-invoices"))
    }

    func testAFiringNamesItsDocumentsAndHowItTravelled() async throws {
        let firings = try await watches.listFirings(watchId: fixture.watchId)
        XCTAssertFalse(firings.isEmpty)
        let documents = firings.filter { !$0.forced }.flatMap(\.documents)
        XCTAssertTrue(documents.allSatisfy { !$0.id.isEmpty && !$0.sourceId.isEmpty })
        let activity = try await watches.listAgentActivity(limit: 50, watchId: fixture.watchId).items
        XCTAssertFalse(activity.isEmpty)
        XCTAssertTrue(activity.allSatisfy {
            $0.at > 0 && $0.connection.externalAgent?.displayName == "Fictional mail assistant"
        })
        let firingId = try XCTUnwrap(activity.lazy.compactMap(\.firing).first).firingId
        let subscription = try await subscription(of: fixture.watchId)
        let firing = try await watches.subscriptionFiring(subscriptionId: subscription, firingId: firingId)
        XCTAssertEqual(firing.id, firingId)
        XCTAssertEqual(firing.subscriptionId, subscription)
        XCTAssertNotNil(firing.connection)
    }

    func testHowAWatchWasWrittenIsKept() async throws {
        let runId = try await required(watches.watchPage(watchId: fixture.watchId).compileRunId)
        let record = try await watches.watchCompileRecord(runId: runId)
        XCTAssertEqual(record.request, Self.request)
        XCTAssertEqual(record.model?.contains("scripted-watch-compiler"), true)
        XCTAssertNotNil(record.startedAt)
        let attempt = try XCTUnwrap(record.attempts.first)
        let steps = try await watches.watchCompileTranscript(runId: runId, fileName: attempt.fileName)
        XCTAssertEqual(steps.first?.kind, "request")
        XCTAssertTrue(steps.contains { $0.kind == "reply" && $0.text.contains("file-new-invoices") })
        // The gateway forgets a finished compile's live transcript after a while.
        do {
            let live = try await watches.fetchLiveCompile(watchId: fixture.watchId)
            XCTAssertEqual(live.state, "done")
        } catch GatewayClient.Error.notFound {}
        let requests = try await watches.listAgentRequests()
        XCTAssertTrue(requests.allSatisfy { !$0.id.isEmpty })
    }

    func testAWatchPausesResumesAndIsAcceptedAgain() async throws {
        let paused = try await watches.setWatchPaused(true, watchId: fixture.watchId)
        XCTAssertEqual(paused.status, "paused")
        XCTAssertEqual(paused.pausedBy, "owner")
        let resumed = try await watches.setWatchPaused(false, watchId: fixture.watchId)
        XCTAssertEqual(resumed.status, "active")
        try await watches.restampWatch(watchId: fixture.watchId)
        let report = try await watches.restampAllWatches()
        XCTAssertTrue(report.refused.isEmpty)
        let after = try await watches.watchPage(watchId: fixture.watchId)
        XCTAssertEqual(after.status, "active")
    }

    func testAWatchReportsToAWebhook() async throws {
        let id = fixture.watchId
        let before = try await watches.watchHookState(watchId: id)
        XCTAssertNil(before.hook)
        let unrouted = try await watches.testWatchRoute(watchId: id)
        XCTAssertEqual(unrouted.route?.kind, "none")
        let saved = try await watches.saveWatchHook(
            .signed(url: "\(fixture.receiverOrigin)/watch"),
            watchId: id,
            stepUp: noPasskey
        )
        XCTAssertEqual(saved.secret?.isEmpty, false)
        let set = try await watches.watchHookState(watchId: id)
        XCTAssertEqual(set.hook?.id, saved.hook.id)
        let rotated = try await watches.rotateWatchHookSecret(watchId: id, stepUp: noPasskey)
        XCTAssertNotEqual(rotated.secret, saved.secret)
        let tested = try await watches.testWatchHook(watchId: id)
        XCTAssertTrue(tested.delivered, "\(tested)")
        let routed = try await watches.watchPage(watchId: id)
        XCTAssertEqual(routed.delivery?.route?.kind, "watch_hook")
        try await watches.removeWatchTask(watchId: id)
        let after = try await watches.watchHookState(watchId: id)
        XCTAssertNil(after.hook)
    }

    func testChangedInstructionsWaitForTheOwner() async throws {
        let id = fixture.watchId
        let pending = try await watches.pendingDecisions()
        XCTAssertTrue(pending.watchIds.contains(id))
        let listed = try await watches.listWatches().first { $0.id == id }
        XCTAssertNotNil(listed?.instructionsChange)
        let waiting = try await watches.fetchInstructions(watchId: id)
        XCTAssertEqual(waiting.current?.instructions, "File the invoice under Bills.")
        let change = try XCTUnwrap(waiting.change)
        XCTAssertEqual(change.proposed?.instructions, "File the invoice under Bills and note its due date.")
        XCTAssertNotNil(change.requestedAt)
        let decided = try await watches.decideInstructions(watchId: id, changeId: change.id, decision: .approve, stepUp: noPasskey)
        XCTAssertNil(decided.change)
        let served = try await watches.fetchInstructions(watchId: id)
        XCTAssertEqual(served.current?.instructions, "File the invoice under Bills and note its due date.")
        let after = try await watches.pendingDecisions()
        XCTAssertFalse(after.watchIds.contains(id))
    }

    func testARemovedWatchLeavesARecordThatCanBeErased() async throws {
        let spare = fixture.spareWatchId
        let subscription = try await subscription(of: spare)
        try await watches.removeWatch(watchId: spare)
        let listed = try await watches.listWatches()
        XCTAssertFalse(listed.contains { $0.id == spare && $0.status == "active" })
        try await watches.purgeSubscription(id: subscription)
        let gone = try await refusal { try await watches.purgeSubscription(id: subscription) }
        XCTAssertEqual(gone.status, 404)
        let activity = try await watches.listAgentActivity(watchId: spare).items
        XCTAssertFalse(activity.contains { $0.firing?.subscriptionId == subscription })
    }
}
