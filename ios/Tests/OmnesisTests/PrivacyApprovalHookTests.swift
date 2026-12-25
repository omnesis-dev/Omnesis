// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The approval hook: its requests, the credential shown once, and a gateway that has none.
final class PrivacyApprovalHookTests: PrivacyClientTestCase {
    private let key = "-----BEGIN PUBLIC KEY-----\\nexample\\n-----END PUBLIC KEY-----"
    private let confirm: GatewayStepUp.Confirm = { _, _ in throw GatewayStepUpError.cancelled }

    private func client(_ answers: [(Int, String)]) -> (PrivacyClient, MockSession) {
        let session = MockSession()
        var remaining = answers
        session.responder = { [weak self] request in
            let answer = remaining.count > 1 ? remaining.removeFirst() : remaining[0]
            return self!.response(request, status: answer.0, body: answer.1)
        }
        return (PrivacyClient(baseURL: baseURL, token: "omn_test", session: session), session)
    }

    private func on(token: String? = nil) -> String {
        let secret = token.map { #","bearerToken":"\#($0)""# } ?? ""
        return #"{"enabled":true,"url":"https://approvals.example.org/hook","publicKey":"\#(key)"\#(secret)}"#
    }

    private let off = #"{"enabled":false,"url":null,"publicKey":null}"#

    @MainActor
    func testTurningItOnShowsTheCredentialOnce() async throws {
        let (client, session) = client([(200, off), (200, on(token: "example-credential")), (200, on())])
        let model = ApprovalHookModel()
        await model.load(client)
        XCTAssertTrue(model.editing)
        model.url = " https://approvals.example.org/hook "
        model.publicKey = "-----BEGIN PUBLIC KEY-----"
        XCTAssertFalse(model.canSubmit, "the owner has not said the service is trusted")
        model.trusted = true
        XCTAssertTrue(model.canSubmit)

        await model.save(client, confirm: confirm)

        let sent = try JSONSerialization.jsonObject(with: XCTUnwrap(session.requests[1].httpBody)) as? NSDictionary
        XCTAssertEqual(session.requests[1].httpMethod, "PUT")
        XCTAssertEqual(sent, ["url": "https://approvals.example.org/hook", "publicKey": "-----BEGIN PUBLIC KEY-----"])
        XCTAssertEqual(model.credential, "example-credential")
        await model.load(client)
        XCTAssertEqual(model.credential, "example-credential", "a refresh keeps it until it is saved")
        model.forgetCredential()
        XCTAssertNil(model.credential)
        XCTAssertFalse(model.editing)
    }

    @MainActor
    func testChangingWhereDetailsGoTakesBackTheConsent() async {
        let (client, _) = client([(200, off)])
        let model = ApprovalHookModel()
        await model.load(client)
        model.url = "https://approvals.example.org/hook"
        model.authentication = .bearerOnly
        model.trusted = true
        XCTAssertTrue(model.canSubmit)
        model.url = "http://approvals.example.org/hook"
        XCTAssertFalse(model.trusted)
        model.trusted = true
        XCTAssertFalse(model.canSubmit, "only an HTTPS address is accepted")
    }

    @MainActor
    func testClosingThePasskeyPageChangesNothingAndIsNotAnError() async {
        let refusal = """
        {"error":"x","code":"STEP_UP_REQUIRED","detail":{"method":"POST","path":"/admin/privacy/approval-hook/rotate","bodySha256":"0"}}
        """
        let opened = #"{"ceremony":"c","page":"https://gateway.example.test/portal/step-up#c"}"#
        let (client, session) = client([(200, on()), (428, refusal), (200, opened)])
        let model = ApprovalHookModel()
        await model.load(client)
        await model.rotate(client, confirm: confirm)
        XCTAssertEqual(session.requests.map { $0.url?.path }, [
            "/admin/privacy/approval-hook", "/admin/privacy/approval-hook/rotate", "/admin/step-up/page",
        ])
        XCTAssertNil(model.notice)
        XCTAssertNil(model.credential)
        XCTAssertEqual(model.settings?.enabled, true)
    }

    @MainActor
    func testTurningItOffForgetsTheService() async {
        let (client, session) = client([(200, on()), (204, "")])
        let model = ApprovalHookModel()
        await model.load(client)
        await model.disable(client)
        XCTAssertEqual(session.requests[1].httpMethod, "DELETE")
        XCTAssertEqual(model.settings, .off)
        XCTAssertEqual(model.notice?.failed, false)
    }

    @MainActor
    func testAGatewayWithoutHooksSaysSo() async {
        let (client, _) = client([(404, "{}")])
        let model = ApprovalHookModel()
        await model.load(client)
        XCTAssertTrue(model.unsupported)
        XCTAssertNil(model.loadError)
    }
}
