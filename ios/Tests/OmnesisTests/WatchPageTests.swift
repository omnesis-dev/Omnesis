// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Managing one watch from the phone: what each action sends, how the page is
/// read from gateways that say more or less, and the words it is shown in.
final class WatchPageTests: XCTestCase {
    private let baseURL = URL(string: "https://gateway.example.test:17600")!
    private let root = "/admin/watch/watches/watch-invoices"

    private struct Session: URLSessionLike {
        let http: SafariScriptedHTTP

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            try await http.perform(request)
        }
    }

    private func client(_ http: SafariScriptedHTTP) -> WatchesClient {
        WatchesClient(baseURL: baseURL, token: "omn_phone", session: Session(http: http))
    }

    private func decode<T: Decodable>(_: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    private func page(_ json: String) throws -> WatchPage {
        try decode(WatchPage.self, json)
    }

    // MARK: What changed under it

    func testDriftSaysWhatChangedOnceEach() throws {
        let drift = try decode(WatchDrift.self, """
        {"reason":"surface-moved","validates":true,"changedEntries":[
          {"kind":"source","name":"Example Calendar","added":["attachment"],"removed":["event"],"label":"gateway words"},
          {"kind":"source","name":"Example Mail","label":"gateway words"},
          {"kind":"metadata-field","name":"Example Mail","label":"gateway words"},
          {"kind":"person","name":"Maya Reeves","label":"gateway words"},
          {"kind":"person","name":null,"label":"Someone this watch names has changed in People."},
          {"kind":"source","target":"mail","label":"Source profile mail"}]}
        """)
        XCTAssertEqual(watchDriftSentences(drift), [
            "Example Calendar now also includes: Attachment. If you resume, this watch checks those too.",
            "Example Calendar no longer includes: Event.",
            "What Example Mail provides has changed.",
            "Maya Reeves has changed in People.",
            "Someone this watch names has changed in People.",
            "Source profile mail",
        ])
        XCTAssertEqual(watchDriftSentences(nil), [])
        XCTAssertFalse(try decode(WatchDrift.self, #"{"validates":false}"#).validates)
    }

    // MARK: The page

    func testPageFromAFullGateway() throws {
        let watch = try page("""
        {"id":"w","name":"invoice-due","status":"paused","addedAt":"2030-01-02T10:00:00.000Z","pausedBy":"agent",
         "stoppedCause":null,"compileRunId":"run-1",
         "disclosure":{"authoredBy":"integration","subscriptionId":"s","status":"active","integrationName":"Assistant",
           "approval":{"status":"approved","resolvedBy":"policy","createdAt":1900000000000,"resolvedAt":1900000001000}},
         "delivery":{"route":{"kind":"webhook","host":"agent.example.com","suspended":true},
           "firings":[{"state":"handled","firingId":"f1"},{"nothing":true}],
           "firingEstimate":{"perDay":2.3,"basis":"firings","unavailableRevisions":1,"shortWindowDays":0.5}},
         "drift":{"reason":"surface-moved","changedEntries":[{"kind":"source","target":"mail"},{"kind":"x"}]}}
        """)
        XCTAssertEqual(watch.approval?.resolvedBy, "policy")
        XCTAssertEqual(watch.delivery?.route?.suspended, true)
        XCTAssertEqual(watch.delivery?.firings.map(\.firingId), ["f1"])
        XCTAssertEqual(watch.drift?.changedEntries.map(\.text), ["mail"])
        XCTAssertEqual(watch.drift?.validates, true)
        XCTAssertEqual(watchPausedByLabel(watch), "Paused by Assistant")
        XCTAssertTrue(watchOwnerPausable(watch))
        XCTAssertNotNil(watch.addedAt)
        XCTAssertEqual(
            watchFiringEstimateText(watch.delivery?.firingEstimate, locale: Locale(identifier: "en_US")),
            "About 2.3 a day, judging by recent history. Some older documents could not be read, so this is a rough guess. "
                + "Based on less than a day of history."
        )
    }

    func testPageReadsItsDefinitionAndItsHook() throws {
        let watch = try page("""
        {"id":"w","name":"invoice-due","status":"active",
         "dsl":{"watch":{"nl_query":"Tell me when an invoice is due","delivery":{"kind":"omnesis-notify","label":"Invoice due"}}},
         "delivery":{"grantId":"g1","hook":{"id":"h1","format":"signed","host":"hooks.example.com"}}}
        """)
        XCTAssertEqual(
            watch.definition,
            WatchDefinition(request: "Tell me when an invoice is due", label: "Invoice due", reaction: "omnesis-notify")
        )
        XCTAssertEqual(watch.delivery?.hook?.host, "hooks.example.com")
        XCTAssertEqual(watch.delivery?.grantId, "g1")
        XCTAssertNil(try page(#"{"id":"w","dsl":{"watch":{"delivery":null}}}"#).definition?.reaction)
    }

    func testARowSaysWhoKeepsItAndWhoPausedIt() throws {
        func row(_ agent: String) throws -> WatchRecord {
            try decode(WatchRecord.self, """
            {"id":"w","name":"n","status":"paused","firings":0,"pausedBy":"owner",
             "disclosure":{"authoredBy":"integration","subscriptionId":"s","status":"active","externalAgent":\(agent)}}
            """)
        }
        let watch = try row(#"{"displayName":"Assistant","source":"principal"}"#)
        XCTAssertEqual(watch.externalAgent?.displayName, "Assistant")
        XCTAssertEqual(watch.pausedBy, "owner")
        XCTAssertNil(try row("7").externalAgent, "An agent this build cannot read does not cost the list its row")
    }

    func testPageFromAGatewayThatSaysAlmostNothing() throws {
        let watch = try page(#"{"id":"w","name":"n","status":"active","delivery":"agent-wake","drift":7,"addedAt":1900000000000}"#)
        XCTAssertNil(watch.delivery)
        XCTAssertNil(watch.drift)
        XCTAssertEqual(watch.addedAt, Date(timeIntervalSince1970: 1_900_000_000))
        XCTAssertNil(watchPausedByLabel(watch))
    }

    func testOnlyWatchesHeldOnPurposeResume() throws {
        let drifted = #"{"id":"w","name":"n","status":"paused","stoppedCause":"drifted"}"#
        let older = #"{"id":"w","name":"n","status":"paused","note":"no longer validates: x"}"#
        let waiting = """
        {"id":"w","name":"n","status":"active","disclosure":{"authoredBy":"integration","subscriptionId":"s","status":"pending_approval"}}
        """
        for json in [drifted, older, waiting, #"{"id":"w","name":"n","status":"retired"}"#] {
            XCTAssertFalse(try watchOwnerPausable(page(json)), json)
        }
        // Paused by the owner or the agent, as a gateway that names the cause
        // and one that does not both say it.
        for json in [#"{"id":"w","name":"n","status":"paused"}"#, #"{"id":"w","name":"n","status":"paused","stoppedCause":"held"}"#] {
            XCTAssertTrue(try watchOwnerPausable(page(json)), json)
        }
        XCTAssertFalse(try watchOwnerPausable(page(#"{"id":"w","name":"n","status":"paused","stoppedCause":"failed"}"#)))
        XCTAssertTrue(isDriftedWatch(status: "paused", stoppedCause: nil, note: "the ontology it reads has changed: x"))
        XCTAssertFalse(isDriftedWatch(status: "active", stoppedCause: "drifted", note: nil))
    }

    func testStoppedWatchesSayWhyInPlainWords() {
        func sentence(_ status: String, _ cause: String?, _ note: String?) -> String? {
            watchStopSentence(watchStop(status: status, stoppedCause: cause, note: note))
        }
        XCTAssertNil(sentence("active", nil, "held by an operator"))
        XCTAssertNil(sentence("paused", "held", "held by an operator"))
        XCTAssertNil(sentence("paused", "held", "paused by the agent that keeps it"))
        XCTAssertEqual(
            sentence("paused", "drifted", "no longer validates: x"),
            "Omnesis was updated and this watch needs your OK to continue."
        )
        for (cause, note) in [("failed", "node 'spend' failed (query) — see `watch trace`"), (nil, "node 'x' failed (query)")] {
            XCTAssertEqual(sentence("paused", cause, note), "It stopped because Omnesis could not check it.")
        }
        XCTAssertEqual(sentence("retired", "retired", "its horizon passed"), "Its end date passed.")
        // A reason this build has not heard of is still said.
        XCTAssertEqual(sentence("paused", nil, "a new reason"), "a new reason")
    }

    func testAttentionIsForWhatNeedsIt() {
        func watch(_ status: String, note: String? = nil, verdict: WatchVerdict? = nil) -> WatchRecord {
            WatchRecord(id: "w", name: "n", status: status, firings: 0, note: note, request: nil, verdict: verdict)
        }
        XCTAssertNil(watchAttention(watch("paused", note: "held by an operator")))
        XCTAssertNil(watchAttention(watch("retired", note: "fired once and was done")))
        XCTAssertNil(watchAttention(watch("active", verdict: WatchVerdict(name: "healthy", because: "x", actionable: false))))
        XCTAssertEqual(
            watchAttention(watch(
                "active",
                verdict: WatchVerdict(name: "never-matched", because: "x", label: "Never matched", actionable: true)
            )),
            "Has never matched anything"
        )
        XCTAssertEqual(
            watchAttention(watch("active", verdict: WatchVerdict(name: "from-the-future", because: "x", label: "Odd", actionable: true))),
            "Odd"
        )
    }

    func testFiringSubjectCountsWhatItLeavesOut() {
        let documents = [
            WatchFiringDocument(id: "a", title: "Your quote for the roof", sourceId: "example:local"),
            WatchFiringDocument(id: "b", title: "Schedule of works.pdf", sourceId: "example:local"),
        ]
        XCTAssertEqual(watchFiringSubject(documents: documents, items: []), "Your quote for the roof and 1 more")
        XCTAssertNil(watchFiringSubject(documents: [], items: []))
        XCTAssertEqual(watchFiringReach(WatchFiringDelivery(kind: "omnesis-notify", delivered: 0, attempted: 2)).tone, .bad)
    }

    // MARK: Actions

    func testActionsAreSentToTheirRoutes() async throws {
        let paused = #"{"watch":{"id":"watch-invoices","name":"n","status":"paused","pausedBy":"owner"}}"#
        let http = SafariScriptedHTTP([
            (200, paused), (200, #"{"watch":{"id":"watch-invoices","name":"n","status":"active"}}"#), (200, "{}"),
            (200, #"{"restamped":[{"id":"a","resumed":true},{"id":"b","resumed":false}],"refused":[{"id":"c"}]}"#),
            (200, #"{"test":{"route":{"kind":"webhook"},"results":[{"host":"a.example.com","delivered":false,"failure":"timeout"}]}}"#),
            (204, ""),
        ])
        let api = client(http)
        let id = "watch-invoices"
        let held = try await api.setWatchPaused(true, watchId: id)
        XCTAssertEqual(held.pausedBy, "owner")
        _ = try await api.setWatchPaused(false, watchId: id)
        try await api.restampWatch(watchId: id)
        let report = try await api.restampAllWatches()
        XCTAssertEqual(watchRestampSummary(report), "Resumed: 1. Still paused: 2.")
        let test = try await api.testWatchRoute(watchId: id)
        XCTAssertEqual(watchRouteTestLine(test).label, "a.example.com did not accept it: timeout")
        try await api.removeWatch(watchId: id)
        let sent = http.requests.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" }
        XCTAssertEqual(sent, [
            "POST \(root)/pause", "POST \(root)/resume", "POST \(root)/restamp", "POST /admin/watch/restamp",
            "POST \(root)/route-test", "DELETE \(root)",
        ])
    }

    func testHookSaveAndRotateSayThisAppConfirms() async throws {
        let hook = #"{"id":"h","format":"signed","host":"hooks.example.com","url":"https://hooks.example.com/omnesis"}"#
        let http = SafariScriptedHTTP([
            (200, #"{"hook":\#(hook),"secret":"whsec_example"}"#),
            (200, #"{"hook":\#(hook),"secret":"whsec_second"}"#),
            (200, #"{"result":{"delivered":false,"status":500,"failure":null}}"#),
        ])
        let api = client(http)
        let saved = try await api.saveWatchHook(
            .claudeTask(url: "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire", token: "example", askGrantId: nil),
            watchId: "watch-invoices"
        ) { page, _ in
            XCTFail("no confirmation was asked for")
            return page
        }
        XCTAssertEqual(saved.secret, "whsec_example")
        let rotated = try await api.rotateWatchHookSecret(watchId: "watch-invoices") { page, _ in page }
        XCTAssertEqual(rotated.secret, "whsec_second")
        let test = try await api.testWatchHook(watchId: "watch-invoices")
        XCTAssertEqual(
            watchHookTestLine(test, hook: saved.hook).label,
            "Test not accepted by the webhook at hooks.example.com: it answered HTTP 500."
        )
        let requests = http.requests
        XCTAssertEqual(requests.map(\.httpMethod), ["PUT", "POST", "POST"])
        let sent = try XCTUnwrap(
            JSONSerialization.jsonObject(with: XCTUnwrap(requests[0].httpBody)) as? [String: String]
        )
        XCTAssertEqual(sent["format"], "claude_task")
        XCTAssertEqual(sent["token"], "example")
        XCTAssertNil(sent["askGrantId"])
        for (name, value) in PrivacyClient.appStepUpHeaders {
            XCTAssertEqual(requests[0].value(forHTTPHeaderField: name), value)
            XCTAssertEqual(requests[1].value(forHTTPHeaderField: name), value)
        }
    }

    // MARK: The controller

    @MainActor
    func testControllerKeepsTheSecretUntilClosedAndTheGatewaysWords() async {
        let hook = #"{"id":"h","format":"signed","host":"hooks.example.com"}"#
        let http = SafariScriptedHTTP([
            (200, #"{"hook":\#(hook),"secret":"whsec_example"}"#),
            (409, #"{"error":"Omnesis already stopped this watch for another reason; resolve that first.","code":"CONFLICT"}"#),
            (404, ""),
            (404, ""), (200, #"{"watches":[{"id":"watch-invoices","name":"n","status":"active","firings":0}]}"#),
            (404, ""), (200, #"{"watches":[]}"#),
        ])
        let api = client(http)
        let controller = WatchPageController(watchId: "watch-invoices")
        let saved = await controller.saveHook(.signed(url: "https://hooks.example.com"), client: api) { page, _ in page }
        XCTAssertTrue(saved)
        XCTAssertEqual(controller.secret, "whsec_example")
        let held = await controller.setPaused(true, client: api)
        XCTAssertNil(held)
        XCTAssertEqual(controller.failure, "Omnesis already stopped this watch for another reason; resolve that first.")
        controller.forgetSecret()
        XCTAssertNil(controller.secret)
        await controller.testRoute(client: api)
        XCTAssertEqual(controller.failure, watchActionNotFound)
        let kept = await controller.remove(client: api)
        XCTAssertFalse(kept, "a gateway that cannot remove it still lists it")
        XCTAssertEqual(controller.failure, watchActionNotFound)
        let removed = await controller.remove(client: api)
        XCTAssertTrue(removed, "a watch already gone is removed")
        XCTAssertNil(controller.busy)
    }

    func testClosingThePasskeyPageSaysNothing() {
        XCTAssertNil(watchActionFailure(GatewayStepUpError.cancelled, fallback: "x"))
        XCTAssertEqual(watchActionFailure(URLError(.timedOut), fallback: "x"), "x")
    }

    func testAnActionAnOlderGatewayKeepsForThePortalSaysToUpdate() {
        let message = watchActionFailure(GatewayClient.Error.forbidden, fallback: "x")
        XCTAssertEqual(message?.contains("Update the gateway"), true)
    }

    // MARK: A firing

    func testReceiptTellsWaitingFromInFlight() {
        let sending = WatchDeliveryReceipt(state: "sending")
        XCTAssertEqual(
            watchFiringOutcome(sending, route: WatchRoute(kind: "stream"), app: "Assistant").label,
            "Waiting for Assistant…"
        )
        XCTAssertEqual(
            watchFiringOutcome(sending, route: WatchRoute(kind: "webhook"), app: "Assistant").label,
            "Sending to Assistant…"
        )
        XCTAssertEqual(watchFiringOutcome(WatchDeliveryReceipt(state: "from-the-future"), route: nil, app: nil).label, "Unknown")
    }

    func testFiringRecordReadsItemsReceiptAndTests() throws {
        let firing = try decode(WatchFiringRecord.self, """
        {"seq":4,"firedAt":"2030-01-02T10:00:00.000Z","noticedAt":null,"forced":true,
         "documents":[{"id":"d","title":"Studio","sourceId":"example:local"}],
         "items":[{"id":"m","docId":"d","excerpt":"Hello"},{"broken":1}],
         "delivery":{"kind":"agent-wake","delivered":1,"received":{"state":"delivered","receivedAt":1900000000000}}}
        """)
        XCTAssertTrue(firing.forced)
        XCTAssertEqual(firing.items.map(\.id), ["m"])
        XCTAssertEqual(firing.receipt?.deliveredAt, 1_900_000_000_000)
        XCTAssertEqual(
            watchFiringSubject(documents: firing.documents, items: firing.items),
            "Hello"
        )
        XCTAssertTrue(watchFiringEvidence(documents: firing.documents, items: firing.items).documents.isEmpty)
    }

    func testFiringDetailReadsTheConnectionsDelivery() async throws {
        let http = SafariScriptedHTTP([(200, """
        {"firing":{"id":"f","subscriptionId":"s","seq":9,"createdAt":1900000000000,
          "connectionDelivery":{"state":"gave_up","gaveUpAt":1900000000000,"route":"stream","streamOpen":true},
          "delivery":{"status":"delivered","attempts":2},
          "answerTasks":[{"taskId":"t","status":"released","question":"Which?"},{"status":"x"}]}}
        """)])
        let firing = try await client(http).subscriptionFiring(subscriptionId: "s", firingId: "f")
        XCTAssertEqual(firing.connection?.receipt.state, "gave_up")
        XCTAssertEqual(firing.connection?.streamOpen, true)
        XCTAssertEqual(firing.answerTasks.map(\.taskId), ["t"])
        XCTAssertEqual(firing.outbox.map(watchOutboxReceipt)?.state, "delivered")
    }

    // MARK: How it was compiled

    func testStoredTranscriptJoinsStreamedPieces() async throws {
        let http = SafariScriptedHTTP([(200, """
        {"transcript":{"events":[
          {"type":"agent.user.message","payload":{"text":"Watch invoices"}},
          {"type":"agent.text.delta","payload":{"messageId":"1","delta":"Look"}},
          {"type":"agent.text.delta","payload":{"messageId":"1","delta":"ing"}},
          {"type":"agent.tool.start","payload":{"toolCallId":"c","tool":"probe","argsSummary":"mail"}},
          {"type":"agent.tool.result","payload":{"toolCallId":"c","result":"3 found"}},
          {"type":"agent.user.message","payload":{"text":"Not valid yet"}},
          {"type":"something.new","payload":{}}]}}
        """)])
        let entries = try await client(http).watchCompileTranscript(runId: "run-1", fileName: "attempt-1.json")
        XCTAssertEqual(entries.map(\.kind), ["request", "reply", "tool_call", "tool_result", "feedback"])
        XCTAssertEqual(entries.map(\.text), ["Watch invoices", "Looking", "probe mail", "probe: 3 found", "Not valid yet"])
    }

    // MARK: The list

    func testPastWatchesAndDismissedRequestsLeaveTheList() {
        func watch(_ id: String, status: String, disclosure: String? = nil, cause: String? = nil) -> WatchRecord {
            WatchRecord(
                id: id,
                name: id,
                status: status,
                firings: 0,
                note: nil,
                request: nil,
                disclosure: disclosure.map { WatchDisclosure(authoredBy: "integration", subscriptionId: id, status: $0) },
                stoppedCause: cause
            )
        }
        let sections = watchesListSections(
            watches: [
                watch("done", status: "retired"),
                watch("revoked", status: "active", disclosure: "revoked"),
                watch("stopped", status: "paused", cause: "drifted"),
                watch("live", status: "active", disclosure: "active"),
            ],
            pendingApprovals: [],
            requests: []
        )
        XCTAssertEqual(sections.watches.map(\.id), ["live", "stopped"])
        XCTAssertEqual(Set(sections.past.map(\.id)), ["done", "revoked"])
        XCTAssertEqual(sections.driftedCount, 1)
    }

    func testStatusSaysWhetherAModelCompilesWatches() throws {
        let documents = #""documents":{"total":0,"bySource":{}}"#
        let silent = try decode(StatusSnapshot.self, "{\(documents)}")
        XCTAssertNil(silent.watchCompilerAssigned)
        let told = try decode(
            StatusSnapshot.self,
            #"{\#(documents),"watchCompiler":{"modelAssigned":false}}"#
        )
        XCTAssertEqual(told.watchCompilerAssigned, false)
    }
}
