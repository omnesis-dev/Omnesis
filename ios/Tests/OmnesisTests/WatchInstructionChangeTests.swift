// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Deciding, from the phone, a change an agent asked for to what its watch does
/// when it fires: reading the current and proposed instructions, sending the
/// owner's answer for the change they read, the passkey step-up on approve
/// only, and a gateway without the surface reading as nothing waiting.
final class WatchInstructionChangeTests: XCTestCase {
    private let baseURL = URL(string: "https://gateway.example.test:17600")!
    private let ceremony = String(repeating: "c", count: 43)
    private let decidePath = "/admin/watch/watches/w-invoice/instructions/decide"

    private struct Session: URLSessionLike {
        let http: SafariScriptedHTTP

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            try await http.perform(request)
        }
    }

    private func client(_ http: SafariScriptedHTTP) -> WatchesClient {
        WatchesClient(baseURL: baseURL, token: "omn_phone", session: Session(http: http))
    }

    private let waiting = #"""
    {"instructions":"Remind me two days before it is due.","prefer":"same_conversation",
     "change":{"id":"change-1","instructions":"File it under Bills.","prefer":"fresh_run",
               "requestedAt":"2026-03-02T09:15:00.000Z"}}
    """#

    private let settled = #"{"instructions":"File it under Bills.","prefer":"fresh_run","change":null}"#

    private func decode(_ json: String) throws -> WatchInstructionsState {
        try JSONDecoder().decode(WatchInstructionsState.self, from: Data(json.utf8))
    }

    // MARK: Reading

    func testTheAppDecidesOnlyWhereTheGatewayTakesAnAppsDecision() throws {
        func capabilities(_ json: String) throws -> GatewayCapabilities {
            try JSONDecoder().decode(GatewayCapabilities.self, from: Data(json.utf8))
        }
        XCTAssertTrue(try capabilities(#"{"watchInstructionsDecide":{"min":1,"max":1}}"#).supportsWatchInstructionsDecide)
        XCTAssertFalse(try capabilities(#"{"watchInstructionsDecide":{"min":2,"max":2}}"#).supportsWatchInstructionsDecide)
        XCTAssertFalse(try capabilities("{}").supportsWatchInstructionsDecide)
    }

    func testAStatusNotReadYetOffersTheDecisionAndOnlyAnOlderGatewayWithdrawsIt() throws {
        func capabilities(_ json: String) throws -> GatewayCapabilities {
            try JSONDecoder().decode(GatewayCapabilities.self, from: Data(json.utf8))
        }
        XCTAssertTrue(gatewayTakesWatchInstructionsDecision(nil))
        try XCTAssertTrue(gatewayTakesWatchInstructionsDecision(capabilities(#"{"watchInstructionsDecide":{"min":1,"max":1}}"#)))
        try XCTAssertFalse(gatewayTakesWatchInstructionsDecision(capabilities("{}")))
    }

    func testTheChangeSaysWhetherApprovingAsksForThePasskey() throws {
        XCTAssertFalse(try XCTUnwrap(decode(waiting).change).stepUpRequired)
        let guarded = waiting.replacingOccurrences(of: #""id":"change-1","#, with: #""id":"change-1","stepUpRequired":true,"#)
        XCTAssertTrue(try XCTUnwrap(decode(guarded).change).stepUpRequired)
        let unreadable = waiting.replacingOccurrences(of: #""id":"change-1","#, with: #""id":"change-1","stepUpRequired":"yes","#)
        XCTAssertFalse(try XCTUnwrap(decode(unreadable).change).stepUpRequired)
    }

    func testTheReadSaysThisAppConfirmsWithAPasskey() async throws {
        let http = SafariScriptedHTTP([(200, waiting)])
        _ = try await client(http).fetchInstructions(watchId: "w-invoice")
        XCTAssertEqual(http.requests.first?.value(forHTTPHeaderField: "X-Omnesis-App-Step-Up"), "1")
    }

    func testReadsTheCurrentAndTheProposedInstructions() throws {
        let state = try decode(waiting)
        XCTAssertEqual(
            state.current,
            PrivacyWatchInstructions(instructions: "Remind me two days before it is due.", prefer: .sameConversation)
        )
        XCTAssertEqual(state.change?.id, "change-1")
        XCTAssertEqual(state.change?.proposed, PrivacyWatchInstructions(instructions: "File it under Bills.", prefer: .freshRun))
        XCTAssertEqual(state.change?.requestedAt, watchInstructionsDate("2026-03-02T09:15:00Z"))
    }

    func testAChangeThatRemovesTheInstructionsAndAWatchWithoutAny() throws {
        let state = try decode(
            #"{"instructions":null,"prefer":null,"change":{"id":"c","instructions":"  ","prefer":null,"requestedAt":"x"}}"#
        )
        XCTAssertNil(state.current)
        XCTAssertEqual(state.change?.id, "c")
        XCTAssertNil(state.change?.proposed)
        XCTAssertNil(state.change?.requestedAt)
    }

    func testAChangeWithoutAnIdCannotBeDecidedAndReadsAsNone() throws {
        XCTAssertNil(try decode(#"{"instructions":"x","change":{"instructions":"y"}}"#).change)
        XCTAssertNil(try decode(#"{"instructions":"x","change":"garbage"}"#).change)
        XCTAssertNil(try decode(#"{"instructions":"x"}"#).change)
    }

    func testTheListingMarksAWaitingChangeAndToleratesOneItCannotRead() throws {
        struct Wrap: Decodable { let watches: [WatchRecord] }
        let json = #"""
        {"watches":[
          {"id":"w-1","name":"a","status":"active","firings":0,"note":null,"request":null,
           "instructionsChange":{"id":"change-1","requestedAt":"2026-03-02T09:15:00.000Z"}},
          {"id":"w-2","name":"b","status":"active","firings":0,"note":null,"request":null,"instructionsChange":7},
          {"id":"w-3","name":"c","status":"active","firings":0,"note":null,"request":null}
        ]}
        """#
        let watches = try JSONDecoder().decode(Wrap.self, from: Data(json.utf8)).watches
        XCTAssertEqual(watches.map(\.instructionsChange?.id), ["change-1", nil, nil])
    }

    func testPendingDecisionsReadAMissingCountAsZero() throws {
        let full = try JSONDecoder().decode(
            WatchPendingDecisions.self,
            from: Data(#"{"total":3,"newWatches":2,"instructionChanges":1,"watchIds":["a"]}"#.utf8)
        )
        XCTAssertEqual(full.instructionChanges, 1)
        let older = try JSONDecoder().decode(WatchPendingDecisions.self, from: Data(#"{"total":2}"#.utf8))
        XCTAssertEqual(older.instructionChanges, 0)
        XCTAssertEqual(older.watchIds, [])
    }

    // MARK: Deciding

    func testKeepingSendsTheChangeItNamesAndNeverAsksForAPasskey() async throws {
        let http = SafariScriptedHTTP([(200, settled)])
        let shown = Shown()
        let state = try await client(http).decideInstructions(
            watchId: "w-invoice",
            changeId: "change-1",
            decision: .keep
        ) { page, scheme in
            shown.record(page, scheme)
            return page
        }
        XCTAssertNil(state.change)
        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(request.url?.path, decidePath)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertNil(request.value(forHTTPHeaderField: "X-Omnesis-App-Step-Up"))
        let body = try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: String]
        XCTAssertEqual(body, ["changeId": "change-1", "decision": "keep"])
        XCTAssertTrue(shown.pages.isEmpty)
    }

    func testApprovingConfirmsThePasskeyAndSendsTheDecisionAgain() async throws {
        let detail = #"{"method":"POST","path":"\#(decidePath)","bodySha256":"\#(String(repeating: "0", count: 64))"}"#
        let http = SafariScriptedHTTP([
            (428, #"{"code":"STEP_UP_REQUIRED","error":"Confirm it's you","detail":\#(detail)}"#),
            (200, #"{"ceremony":"\#(ceremony)","page":"https://g-1.relay.example.test/portal/step-up#\#(ceremony)","expiresAt":1}"#),
            (200, #"{"stepUpId":"stepup_1","expiresAt":1}"#),
            (200, settled),
        ])
        let back = try XCTUnwrap(URL(string: "omnesis-step-up://done?ceremony=\(ceremony)"))
        let state = try await client(http).decideInstructions(
            watchId: "w-invoice",
            changeId: "change-1",
            decision: .approve
        ) { _, _ in back }
        XCTAssertNil(state.change)
        XCTAssertEqual(
            http.requests.map { $0.url?.path ?? "" },
            [decidePath, "/admin/step-up/page", "/admin/step-up/page/result", decidePath]
        )
        XCTAssertEqual(http.requests[0].value(forHTTPHeaderField: "X-Omnesis-App-Step-Up"), "1")
        XCTAssertEqual(http.requests[3].value(forHTTPHeaderField: "X-Omnesis-Step-Up"), "stepup_1")
    }

    func testAnApprovalTheGatewayTakesWithoutAPasskeyStillSaysThisAppConfirms() async throws {
        let http = SafariScriptedHTTP([(200, settled)])
        let shown = Shown()
        _ = try await client(http).decideInstructions(
            watchId: "w-invoice",
            changeId: "change-1",
            decision: .approve
        ) { page, scheme in
            shown.record(page, scheme)
            return page
        }
        XCTAssertEqual(http.requests.count, 1)
        XCTAssertEqual(http.requests.first?.value(forHTTPHeaderField: "X-Omnesis-App-Step-Up"), "1")
        XCTAssertTrue(shown.pages.isEmpty)
    }

    func testAGatewayThatDecidesOnlyInItsPortalSaysWhereToDecide() async throws {
        let http = SafariScriptedHTTP([(403, #"{"error":"portal session required"}"#)])
        do {
            _ = try await client(http).decideInstructions(
                watchId: "w-invoice",
                changeId: "change-1",
                decision: .keep
            ) { page, _ in page }
            XCTFail("expected the refusal")
        } catch {
            guard case GatewayClient.Error.forbidden = error else {
                return XCTFail("expected forbidden, got \(error)")
            }
        }
    }

    func testOnlyAPlainRefusalTurnsTheDecisionReadOnly() {
        XCTAssertTrue(watchInstructionsDecidedOnlyInPortal(GatewayClient.Error.forbidden))
        XCTAssertFalse(watchInstructionsDecidedOnlyInPortal(StepUpRefusal.forbidden(
            Data(#"{"code":"STEP_UP_UNAVAILABLE","error":"locked"}"#.utf8)
        )))
        XCTAssertFalse(watchInstructionsDecidedOnlyInPortal(GatewayClient.Error.notFound))
    }

    func testThePortalLinkOpensTheWatchAndCarriesNoCredential() throws {
        XCTAssertEqual(
            watchPortalURL(baseURL: baseURL, watchId: "w invoice/1")?.absoluteString,
            "https://gateway.example.test:17600/portal/watches/w%20invoice%2F1"
        )
        let withQuery = try XCTUnwrap(URL(string: "https://gateway.example.test:17600/?token=omn_secret"))
        XCTAssertEqual(
            watchPortalURL(baseURL: withQuery, watchId: "w-1")?.absoluteString,
            "https://gateway.example.test:17600/portal/watches/w-1"
        )
    }

    // MARK: Reconciling

    func testADecisionTheGatewayTookIsDecided() async throws {
        let settledState = try decode(settled)
        let (outcome, error) = try await decideWatchInstructionsAndReconcile(
            changeId: "change-1",
            decide: { settledState },
            reload: {
                XCTFail("no reload after success")
                return settledState
            }
        )
        XCTAssertEqual(outcome, .decided(settledState))
        XCTAssertNil(error)
    }

    func testAChangeThatNoLongerWaitsIsSupersededWithWhatWaitsNow() async throws {
        let newer = try decode(waiting.replacingOccurrences(of: "change-1", with: "change-2"))
        let (outcome, error) = try await decideWatchInstructionsAndReconcile(
            changeId: "change-1",
            decide: { throw GatewayClient.Error.notFound },
            reload: { newer }
        )
        XCTAssertEqual(outcome, .superseded(newer))
        XCTAssertNil(error)
    }

    func testALostResponseForAChangeNowGoneReadsAsDecided() async throws {
        let settledState = try decode(settled)
        let (outcome, error) = try await decideWatchInstructionsAndReconcile(
            changeId: "change-1",
            decide: { throw URLError(.networkConnectionLost) },
            reload: { settledState }
        )
        XCTAssertEqual(outcome, .decided(settledState))
        XCTAssertNil(error)
    }

    func testAFailureWithTheChangeStillWaitingKeepsTheError() async throws {
        let still = try decode(waiting)
        let (outcome, error) = try await decideWatchInstructionsAndReconcile(
            changeId: "change-1",
            decide: { throw GatewayClient.Error.serverError(status: 500, body: "boom") },
            reload: { still }
        )
        XCTAssertEqual(outcome, .failed(still))
        XCTAssertNotNil(error)
    }

    func testAFailureNothingCouldRereadKeepsTheError() async throws {
        let (outcome, error) = try await decideWatchInstructionsAndReconcile(
            changeId: "change-1",
            decide: { throw URLError(.notConnectedToInternet) },
            reload: { throw URLError(.notConnectedToInternet) }
        )
        XCTAssertEqual(outcome, .failed(nil))
        XCTAssertNotNil(error)
    }
}
