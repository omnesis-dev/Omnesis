// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Confirming or removing, from the phone, a Claude task an agent supplied as
/// its watch's destination once the watch request is decided: the requests
/// sent, the passkey step-up on confirming only, when the page offers the two
/// answers, and what a refused answer says.
final class WatchTaskConfirmTests: XCTestCase {
    private let baseURL = URL(string: "https://gateway.example.test:17600")!
    private let ceremony = String(repeating: "c", count: 43)
    private let confirmPath = "/admin/watch/watches/watch-invoices/hook/confirm"
    private let hookPath = "/admin/watch/watches/watch-invoices/hook"
    private let confirmed = #"{"hook":{"id":"hook-1","kind":"claude_task","awaitingOwner":false}}"#

    private struct Session: URLSessionLike {
        let http: SafariScriptedHTTP

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            try await http.perform(request)
        }
    }

    private func client(_ http: SafariScriptedHTTP) -> WatchesClient {
        WatchesClient(baseURL: baseURL, token: "omn_phone", session: Session(http: http))
    }

    private func task(awaitingOwner: Bool) -> PrivacyWatchTaskDestination {
        PrivacyWatchTaskDestination(
            watchId: "watch-invoices",
            triggerId: "trig_01Example",
            awaitingOwner: awaitingOwner,
            askGrantId: "grant-example",
            askConnectionName: "Stellar Assistant"
        )
    }

    private func capabilities(_ json: String) throws -> GatewayCapabilities {
        try JSONDecoder().decode(GatewayCapabilities.self, from: Data(json.utf8))
    }

    private func body(_ request: URLRequest) throws -> NSDictionary {
        try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? NSDictionary)
    }

    // MARK: Offering the answers

    func testStandaloneTaskConfirmsTheSelectedConnection() async throws {
        let pending = #"{"watch":{"awaitingTaskConfirmation":true}}"#
        let options = """
        {"hook":{"id":"hook-1","watchId":"watch-invoices","format":"claude_task","suppliedBy":"agent",
          "awaitingOwner":true,"triggerId":"trig_01Example","askGrantId":"grant-example"},
         "askConnections":[{"grantId":"grant-example","name":"Stellar Assistant"},{"grantId":"grant-2","name":"Studio"}]}
        """
        let http = SafariScriptedHTTP([(200, #"{"watch":{}}"#), (200, pending), (200, options), (200, confirmed)])
        let api = client(http)
        let id = "watch-invoices"
        let old = try await api.watchReview(watchId: id)
        let absent = try await api.waitingTaskOptions(watchId: id, review: old)
        XCTAssertNil(absent)
        let review = try await api.watchReview(watchId: id)
        let loaded = try await api.waitingTaskOptions(watchId: id, review: review)
        let available = try XCTUnwrap(loaded)
        XCTAssertNil(available.waitingTask(for: "other"))
        let task = try XCTUnwrap(available.waitingTask(for: id))
        XCTAssertEqual(task.hookId, "hook-1")
        XCTAssertEqual(task.askConnectionName, "Stellar Assistant")
        let choices = available.choices(for: task)
        XCTAssertEqual(choices.map(\.grantId), ["grant-2"])
        try await api.confirmWatchTask(watchId: id, askGrantId: choices.first?.grantId) { page, _ in page }
        XCTAssertEqual(http.requests.map { $0.url?.path }, [
            "/admin/watch/watches/watch-invoices", "/admin/watch/watches/watch-invoices", hookPath, confirmPath,
        ])
        XCTAssertEqual(try body(XCTUnwrap(http.requests.last)), ["askGrantId": "grant-2"])
    }

    func testScopedActivityKeepsTheWatchFilterWithItsCursor() async throws {
        let http = SafariScriptedHTTP([(200, #"{"items":[],"pageInfo":{"hasMore":false}}"#)])
        _ = try await client(http).listAgentActivity(cursor: "page&2", watchId: "watch/1")
        let url = try XCTUnwrap(http.requests.first?.url)
        let query = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems)
        XCTAssertEqual(query.first { $0.name == "watchId" }?.value, "watch/1")
        XCTAssertEqual(query.first { $0.name == "cursor" }?.value, "page&2")
    }

    func testTheGatewayAdvertisesTakingTheAppsAnswer() throws {
        XCTAssertTrue(try capabilities(#"{"watchTaskConfirm":{"min":1,"max":1}}"#).supportsWatchTaskConfirm)
        XCTAssertFalse(try capabilities(#"{"watchTaskConfirm":{"min":2,"max":2}}"#).supportsWatchTaskConfirm)
        XCTAssertFalse(try capabilities(#"{"watchTaskConfirm":"yes"}"#).supportsWatchTaskConfirm)
        XCTAssertFalse(try capabilities("{}").supportsWatchTaskConfirm)
    }

    func testTheAnswersAreOfferedOnlyForAWaitingTaskOnADecidedRequestWhereTheGatewayTakesThem() throws {
        let takes = try capabilities(#"{"watchTaskConfirm":{"min":1,"max":1}}"#)
        let older = try capabilities(#"{"watchInstructionsDecide":{"min":1,"max":1}}"#)
        let waiting = task(awaitingOwner: true)

        XCTAssertTrue(watchTaskActionsOffered(task: waiting, requestStatus: "approved", capabilities: takes))
        XCTAssertTrue(watchTaskActionsOffered(task: waiting, requestStatus: "denied", capabilities: takes))
        // While the request waits, approving it confirms the task.
        XCTAssertFalse(watchTaskActionsOffered(task: waiting, requestStatus: "pending", capabilities: takes))
        XCTAssertFalse(watchTaskActionsOffered(
            task: task(awaitingOwner: false),
            requestStatus: "approved",
            capabilities: takes
        ))
        XCTAssertFalse(watchTaskActionsOffered(task: nil, requestStatus: "approved", capabilities: takes))
        XCTAssertFalse(watchTaskActionsOffered(task: waiting, requestStatus: "approved", capabilities: older))
        XCTAssertFalse(watchTaskActionsOffered(task: waiting, requestStatus: "approved", capabilities: nil))
    }

    func testTheTaskSaysWhereTheOwnerConfirmsIt() {
        let waiting = task(awaitingOwner: true)
        XCTAssertEqual(
            PrivacyWatchTaskCopy(waiting).state,
            "Approving the watch confirms the task. Until then it receives nothing."
        )
        XCTAssertEqual(
            PrivacyWatchTaskCopy(waiting, requestPending: false, answerable: true).state,
            "Waiting for you to confirm it. Until then it receives nothing."
        )
        XCTAssertEqual(
            PrivacyWatchTaskCopy(waiting, requestPending: false, answerable: false).state,
            "Waiting for you to confirm it in your gateway's web portal. Until then it receives nothing."
        )
        XCTAssertEqual(PrivacyWatchTaskCopy(task(awaitingOwner: false), requestPending: false).state, "Confirmed.")
    }

    // MARK: Confirming

    func testConfirmingKeepsTheAgentsConnectionAndSaysThisAppConfirms() async throws {
        let http = SafariScriptedHTTP([(200, confirmed)])
        let shown = Shown()
        try await client(http).confirmWatchTask(watchId: "watch-invoices") { page, scheme in
            shown.record(page, scheme)
            return page
        }
        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(http.requests.count, 1)
        XCTAssertEqual(request.url?.path, confirmPath)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer omn_phone")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Omnesis-App-Step-Up"), "1")
        XCTAssertEqual(try body(request), NSDictionary())
        XCTAssertTrue(shown.pages.isEmpty)
    }

    func testConfirmingCanNameAnotherConnection() async throws {
        let http = SafariScriptedHTTP([(200, confirmed)])
        try await client(http).confirmWatchTask(watchId: "watch-invoices", askGrantId: "grant-other") { page, _ in
            page
        }
        XCTAssertEqual(try body(XCTUnwrap(http.requests.first)), ["askGrantId": "grant-other"])
    }

    func testConfirmingRunsThePasskeyStepUpAndSendsTheConfirmationAgain() async throws {
        let detail = #"{"method":"POST","path":"\#(confirmPath)","bodySha256":"\#(String(repeating: "0", count: 64))"}"#
        let http = SafariScriptedHTTP([
            (428, #"{"code":"STEP_UP_REQUIRED","error":"Confirm it's you","detail":\#(detail)}"#),
            (200, #"{"ceremony":"\#(ceremony)","page":"https://g-1.relay.example.test/portal/step-up#\#(ceremony)","expiresAt":1}"#),
            (200, #"{"stepUpId":"stepup_1","expiresAt":1}"#),
            (200, confirmed),
        ])
        let back = try XCTUnwrap(URL(string: "omnesis-step-up://done?ceremony=\(ceremony)"))
        try await client(http).confirmWatchTask(watchId: "watch-invoices") { _, _ in back }
        XCTAssertEqual(
            http.requests.map { $0.url?.path ?? "" },
            [confirmPath, "/admin/step-up/page", "/admin/step-up/page/result", confirmPath]
        )
        XCTAssertEqual(http.requests[3].value(forHTTPHeaderField: "X-Omnesis-Step-Up"), "stepup_1")
        XCTAssertEqual(try body(http.requests[3]), NSDictionary())
    }

    func testAStepUpThatCannotStartSaysWhy() async throws {
        let http = SafariScriptedHTTP([
            (403, #"{"code":"STEP_UP_UNAVAILABLE","error":"locked"}"#),
        ])
        do {
            try await client(http).confirmWatchTask(watchId: "watch-invoices") { page, _ in page }
            XCTFail("expected the refusal")
        } catch {
            XCTAssertEqual(StepUpRefusal(error), .unavailable)
            let guidance = try XCTUnwrap(subscriptionStepUpGuidance(error))
            XCTAssertEqual(watchTaskActionFailure(error), guidance)
        }
    }

    // MARK: Removing

    func testRemovingDeletesTheHookAndNeverAsksForAPasskey() async throws {
        let http = SafariScriptedHTTP([(200, #"{"removed":true}"#)])
        try await client(http).removeWatchTask(watchId: "watch-invoices")
        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(http.requests.count, 1)
        XCTAssertEqual(request.url?.path, hookPath)
        XCTAssertEqual(request.httpMethod, "DELETE")
        XCTAssertNil(request.httpBody)
        XCTAssertNil(request.value(forHTTPHeaderField: "X-Omnesis-App-Step-Up"))
    }

    func testRemovingNamesTheWaitingTaskTheOwnerSaw() async throws {
        let http = SafariScriptedHTTP([(200, #"{"removed":true}"#)])
        try await client(http).removeWatchTask(watchId: "watch-invoices", awaitingHookId: "whook_a/b")
        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(request.url?.path, hookPath)
        XCTAssertEqual(request.url?.query, "awaitingHookId=whook%5Fa%2Fb")
        XCTAssertEqual(request.httpMethod, "DELETE")
    }

    func testATaskConfirmedMeanwhileIsNotRemovedAndSaysSo() async throws {
        let http = SafariScriptedHTTP([
            (409, #"{"code":"TASK_NOT_AWAITING","error":"This task no longer waits for you."}"#),
        ])
        do {
            try await client(http).removeWatchTask(watchId: "watch-invoices", awaitingHookId: "whook_a")
            XCTFail("expected the conflict")
        } catch {
            XCTAssertEqual(watchTaskActionFailure(error), "This task no longer waits for you.")
        }
    }

    func testATaskThatNoLongerWaitsSaysSo() async throws {
        let http = SafariScriptedHTTP([(404, #"{"error":"This watch has no hook."}"#)])
        do {
            try await client(http).removeWatchTask(watchId: "watch-invoices")
            XCTFail("expected not found")
        } catch {
            XCTAssertEqual(watchTaskActionFailure(error), "This task no longer waits for you.")
        }
    }

    // MARK: Failures

    func testClosingThePasskeyPageSaysNothingAndOtherFailuresSayToRetry() {
        XCTAssertNil(watchTaskActionFailure(nil))
        XCTAssertNil(watchTaskActionFailure(GatewayStepUpError.cancelled))
        XCTAssertEqual(
            watchTaskActionFailure(URLError(.networkConnectionLost)),
            "Your decision could not be saved. Refresh and try again."
        )
    }
}
