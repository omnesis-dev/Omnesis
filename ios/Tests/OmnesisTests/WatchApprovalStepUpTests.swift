// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Approving a watch request on a gateway that asks for the owner's passkey:
/// the app confirms on the gateway's page and sends the decision again;
/// declining never asks; and an app without the ceremony shows the refusal.
final class WatchApprovalStepUpTests: XCTestCase {
    private let baseURL = URL(string: "https://gateway.example.test:17600")!
    private let ceremony = String(repeating: "c", count: 43)
    private let resolvePath = "/admin/privacy/subscription-approvals/approval-1/resolve"

    private var refused: String {
        let detail = #"{"method":"POST","path":"\#(resolvePath)","bodySha256":"\#(String(repeating: "0", count: 64))"}"#
        return #"{"code":"STEP_UP_REQUIRED","error":"Confirm it's you","detail":\#(detail)}"#
    }

    private var opened: String {
        #"{"ceremony":"\#(ceremony)","page":"https://g-1.relay.example.test/portal/step-up#\#(ceremony)","expiresAt":1}"#
    }

    private struct Session: URLSessionLike {
        let http: SafariScriptedHTTP

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            try await http.perform(request)
        }
    }

    private func client(_ http: SafariScriptedHTTP) -> PrivacyClient {
        PrivacyClient(baseURL: baseURL, token: "omn_phone", session: Session(http: http))
    }

    func testApprovalConfirmsThePasskeyAndSendsTheDecisionAgain() async throws {
        let http = SafariScriptedHTTP([
            (428, refused),
            (200, opened),
            (200, #"{"stepUpId":"stepup_1","expiresAt":1}"#),
            (200, #"{"ok":true}"#),
        ])
        let shown = Shown()
        let back = try XCTUnwrap(URL(string: "omnesis-step-up://done?ceremony=\(ceremony)"))
        try await client(http).approveSubscription(id: "approval-1") { page, scheme in
            shown.record(page, scheme)
            return back
        }
        XCTAssertEqual(
            http.requests.map { $0.url?.path ?? "" },
            [resolvePath, "/admin/step-up/page", "/admin/step-up/page/result", resolvePath]
        )
        XCTAssertEqual(shown.pages.count, 1)
        XCTAssertNil(http.requests[0].value(forHTTPHeaderField: "X-Omnesis-Step-Up"))
        XCTAssertEqual(http.requests[3].value(forHTTPHeaderField: "X-Omnesis-Step-Up"), "stepup_1")
        XCTAssertEqual(http.requests[3].httpBody, http.requests[0].httpBody)
    }

    func testAnApprovalNobodyAsksAboutIsSentOnce() async throws {
        let http = SafariScriptedHTTP([(200, #"{"ok":true}"#)])
        let shown = Shown()
        try await client(http).approveSubscription(id: "approval-1") { page, scheme in
            shown.record(page, scheme)
            return page
        }
        XCTAssertEqual(http.requests.count, 1)
        XCTAssertTrue(shown.pages.isEmpty)
    }

    func testWithoutTheCeremonyTheRefusalIsThrownAndSaysWhatToDo() async throws {
        let http = SafariScriptedHTTP([(428, refused)])
        do {
            try await client(http).approveSubscription(id: "approval-1")
            XCTFail("expected the refusal")
        } catch {
            XCTAssertEqual(StepUpRefusal(error), .required)
            XCTAssertEqual(
                subscriptionStepUpGuidance(error),
                "Confirm it's you. This change needs Face ID on your gateway's page."
            )
        }
        XCTAssertEqual(http.requests.count, 1)
    }

    func testALockedGatewaysRefusalKeepsItsReason() async throws {
        let http = SafariScriptedHTTP([(403, #"{"code":"STEP_UP_UNAVAILABLE","error":"locked"}"#)])
        do {
            try await client(http).approveSubscription(id: "approval-1")
            XCTFail("expected the refusal")
        } catch {
            XCTAssertEqual(StepUpRefusal(error), .unavailable)
        }
    }

    func testClosingThePasskeyPageChangesNothing() async throws {
        let http = SafariScriptedHTTP([(428, refused), (200, opened)])
        do {
            try await client(http).approveSubscription(id: "approval-1") { _, _ in
                throw GatewayStepUpError.cancelled
            }
            XCTFail("expected the cancellation")
        } catch {
            XCTAssertEqual(error as? GatewayStepUpError, .cancelled)
        }
        XCTAssertEqual(http.requests.map { $0.url?.path ?? "" }, [resolvePath, "/admin/step-up/page"])
    }

    // MARK: Saying the app can confirm

    func testTheHeaderGoesOnlyWithApproveAndTheCeremony() async throws {
        let http = SafariScriptedHTTP([(200, "{}"), (200, "{}"), (200, "{}")])
        let client = client(http)
        try await client.approveSubscription(id: "approval-1") { page, _ in page }
        try await client.approveSubscription(id: "approval-1")
        try await client.denySubscription(id: "approval-1")
        XCTAssertEqual(
            http.requests.map { $0.value(forHTTPHeaderField: "X-Omnesis-App-Step-Up") },
            ["1", nil, nil]
        )
    }

    func testTheListSaysWhetherApprovingAsksOnlyWhenAsked() async throws {
        let body = #"{"approvals":[],"totalCount":0,"stepUpRequired":true}"#
        let http = SafariScriptedHTTP([(200, body), (200, body)])
        let client = client(http)
        let asked = try await client.listSubscriptionApprovals(appStepUp: true)
        _ = try await client.listSubscriptionApprovals()
        XCTAssertTrue(asked.stepUpRequired)
        XCTAssertEqual(http.requests[0].value(forHTTPHeaderField: "X-Omnesis-App-Step-Up"), "1")
        XCTAssertNil(http.requests[1].value(forHTTPHeaderField: "X-Omnesis-App-Step-Up"))
    }

    func testAnOlderGatewayIsNeverAskedAndReadsAsNoPasskey() async throws {
        let http = SafariScriptedHTTP([(200, #"{"approvals":[],"totalCount":0}"#)])
        let unsupported = await watchApprovalStepUpRequired(client(http), supported: false)
        XCTAssertFalse(unsupported)
        XCTAssertTrue(http.requests.isEmpty)
        let page = try JSONDecoder().decode(
            PrivacySubscriptionApprovalsEnvelope.self,
            from: Data(#"{"approvals":[],"totalCount":0}"#.utf8)
        )
        XCTAssertFalse(page.stepUpRequired)
    }

    func testASupportingGatewaysAnswerLabelsTheButton() async {
        let http = SafariScriptedHTTP([(200, #"{"approvals":[],"totalCount":0,"stepUpRequired":true}"#)])
        let required = await watchApprovalStepUpRequired(client(http), supported: true)
        XCTAssertTrue(required)
        XCTAssertEqual(watchApprovalButtonLabel(confirmsTask: false, stepUpRequired: true), "Approve with passkey")
        XCTAssertEqual(watchApprovalButtonLabel(confirmsTask: true, stepUpRequired: true), "Approve with passkey")
        XCTAssertEqual(watchApprovalButtonLabel(confirmsTask: true, stepUpRequired: false), "Approve watch and task")
        XCTAssertEqual(watchApprovalButtonLabel(confirmsTask: false, stepUpRequired: false), "Approve watch")
    }

    func testTheCapabilityNeedsBothTheGuardAndTheCeremony() throws {
        func capabilities(_ json: String) throws -> GatewayCapabilities {
            try JSONDecoder().decode(GatewayCapabilities.self, from: Data(json.utf8))
        }
        let both = try capabilities(#"{"appStepUp":{"min":1,"max":1},"watchApprovalStepUp":{"min":1,"max":1}}"#)
        let ceremonyOnly = try capabilities(#"{"appStepUp":{"min":1,"max":1}}"#)
        let guardOnly = try capabilities(#"{"watchApprovalStepUp":{"min":1,"max":1}}"#)
        XCTAssertTrue(both.supportsWatchApprovalStepUp)
        XCTAssertFalse(ceremonyOnly.supportsWatchApprovalStepUp)
        XCTAssertFalse(guardOnly.supportsWatchApprovalStepUp)
        XCTAssertFalse(try capabilities("{}").supportsWatchApprovalStepUp)
    }
}
