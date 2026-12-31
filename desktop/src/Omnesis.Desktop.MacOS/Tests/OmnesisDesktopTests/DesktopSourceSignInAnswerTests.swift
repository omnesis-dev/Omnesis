// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// What the person answers during a sign-in, and the account they sign in to, against a scripted library.
@MainActor
final class DesktopSourceSignInAnswerTests: XCTestCase {
    private static let other = "You signed in to a different account. Sign in to the one this source collects."

    // MARK: Answers

    func testAMistypedCodeKeepsItsQuestionOpen() async throws {
        let (flow, library) = try signIn(asked(["kind": "code", "title": "Enter the code", "pattern": #"^\d{6}$"#]))
        defer { library.cleanup() }
        await flow.begin()
        try await wait("the question", flow) { flow.auth?.pendingChallenge != nil }
        await flow.submitAnswer()
        XCTAssertEqual(flow.fieldProblems, ["code": "Enter the confirmation code."])
        flow.answer["code"] = "12"
        XCTAssertTrue(flow.fieldProblems.isEmpty)
        await flow.submitAnswer()
        XCTAssertEqual(flow.fieldProblems, ["code": "Check the code."])
        XCTAssertNil(flow.error, "Nothing ended the sign-in")
        XCTAssertFalse(paths(library).contains("/admin/auth-flows/f1/answer"))
        flow.answer["code"] = " 123456 "
        await flow.submitAnswer()
        XCTAssertEqual(try sent(library, "/admin/auth-flows/f1/answer")["answer"] as? [String: String], ["code": "123456"])
        XCTAssertTrue(flow.answer.isEmpty)
        await flow.cancel()
    }

    func testAnAnswerThatDoesNotGetThroughCanBeSentAgain() async throws {
        let refusals: [(status: Int, says: String?)] = [(500, "Omnesis couldn’t send that. Try again."), (409, nil)]
        for refusal in refusals {
            let (flow, library) = try signIn(asked(["kind": "code", "title": "Enter the code"]), [
                "POST /admin/auth-flows/f1/answer": .status(refusal.status, #"{"error":"unavailable"}"#),
            ])
            defer { library.cleanup() }
            await flow.begin()
            try await wait("the question", flow) { flow.auth?.pendingChallenge != nil }
            flow.answer["code"] = "123456"
            await flow.submitAnswer()
            XCTAssertEqual(flow.answerFailure, refusal.says)
            XCTAssertNil(flow.error)
            XCTAssertEqual(flow.answer["code"], "123456")
            XCTAssertFalse(flow.busy)
            flow.answer["code"] = "654321"
            XCTAssertNil(flow.answerFailure)
            await flow.cancel()
        }
    }

    func testStartingOverKeepsWhatWasTypedAndForgetsSecrets() async throws {
        let stopped = Gallery.reply(["state": "error", "errorMessage": "It ended.", "errorDetail": ["code": "expired"]])
        let (flow, library) = try signIn(stopped, kind: ["params": [
            ["name": "server", "label": "Server", "type": "string"], ["name": "password", "label": "Password", "type": "secret"],
        ]])
        defer { library.cleanup() }
        flow.params = ["server": "mail.example.com", "password": "invented"]
        await flow.begin()
        try await wait("the end", flow) { flow.error != nil }
        XCTAssertTrue(flow.signInEnded)
        XCTAssertTrue(flow.asksForDetails)
        await flow.startOver()
        XCTAssertNil(flow.auth)
        XCTAssertNil(flow.error)
        XCTAssertEqual(flow.params, ["server": "mail.example.com"])
        XCTAssertFalse(paths(library).contains("/admin/sources/add"))
    }

    // MARK: Accounts

    func testSigningInToAnotherAccountAddsNothingAndCanBeTriedAgain() async throws {
        let (flow, library) = try signIn(completed("team@example.org"), account: "maya@example.com")
        defer { library.cleanup() }
        await flow.begin()
        try await wait("the end", flow) { flow.error != nil }
        XCTAssertEqual(flow.error, Self.other)
        XCTAssertTrue(flow.signedInElsewhere)
        XCTAssertFalse(flow.offersRegistrationRetry, "Finishing again would only find the same account")
        XCTAssertFalse(flow.complete)
        XCTAssertFalse(paths(library).contains("/admin/sources/add"))
        XCTAssertFalse(paths(library).contains("/admin/sources/reauth-finalize"))
        await flow.cancel()
        XCTAssertFalse(flow.signedInElsewhere)
    }

    func testSigningInAgainRenewsOnlyTheAccountBeingRenewed() async throws {
        let (flow, library) = try signIn(completed("maya@example.com", "team@example.org"), account: "maya@example.com")
        defer { library.cleanup() }
        await flow.begin()
        try await wait("the end", flow) { flow.complete || flow.error != nil }
        XCTAssertNil(flow.error)
        XCTAssertEqual(flow.renewedAccounts, ["maya@example.com"])
        XCTAssertFalse(paths(library).contains("/admin/sources/add"))
    }

    func testTheProvidersWordOnAnotherAccountCanBeTriedAgainUnlessAKeyDecidesTheAccount() async throws {
        let mismatch = Gallery.reply(["state": "error", "errorMessage": "Another account.", "errorDetail": [
            "code": "identity-mismatch", "remedy": "Sign in to the account being renewed.",
        ]])
        for perAccount in [false, true] {
            let key: Gallery.Object = [
                "fileKey": "example", "required": true, "perAccount": perAccount, "fields": [["name": "token", "label": "Access key"]],
            ]
            let (flow, library) = try signIn(mismatch, account: "maya@example.com", kind: ["credentials": key])
            defer { library.cleanup() }
            await flow.begin()
            if flow.needsCredentials {
                flow.credentials["token"] = "invented"
                await flow.continueCredentials()
            }
            try await wait("the end", flow) { flow.error != nil }
            XCTAssertEqual(flow.error, "Sign in to the account being renewed.")
            XCTAssertEqual(flow.canRetryAuthentication, !perAccount)
            await flow.cancel()
        }
    }

    // MARK: The library

    private func asked(_ challenge: Gallery.Object) -> PortalFixture.Reply {
        Gallery.reply([
            "state": "awaiting-user", "pendingChallenge": ["id": "c1", "expectsAnswer": true, "challenge": challenge] as Gallery.Object,
        ])
    }

    private func completed(_ accounts: String...) -> PortalFixture.Reply {
        Gallery.reply(["state": "completed", "resolvedAccountIds": accounts])
    }

    /// A sign-in to Mail whose library answers `auth`, again for `account` when Mail already collects it.
    private func signIn(
        _ auth: PortalFixture.Reply, _ extra: Gallery.Answers = [:], account: String? = nil, kind: Gallery.Object = [:]
    ) throws
        -> (DesktopSourceFlow, PortalFixture) {
        let mail = Gallery.mail(kind)
        let source = Gallery.source("mail:maya", account: "maya@example.com")
        let answers: Gallery.Answers = [
            "GET /admin/devices": Gallery.reply(["items": [Gallery.device("local")]]),
            "GET /admin/sources/descriptors": Gallery.reply(["deviceId": "local", "items": [mail]]),
            "GET /admin/sources": Gallery.listed(account == nil ? [] : [source]),
            "GET /admin/credentials": .json(#"{"items":[{"fileKey":"example","configured":true}]}"#),
            "POST /admin/auth-flows": .json(#"{"flowId":"f1"}"#),
            "GET /admin/auth-flows/f1": auth,
        ].merging(extra) { $1 }
        let library = try PortalFixture(collectorDeviceId: "local") { request in
            answers["\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"] ?? .json("{}")
        }
        let descriptor = try JSONDecoder().decode(DesktopDescriptor.self, from: JSONSerialization.data(withJSONObject: mail))
        return (DesktopSourceFlow(descriptor: descriptor, api: library.api, accountId: account), library)
    }

    private func paths(_ library: PortalFixture) -> [String] {
        library.requests.compactMap { $0.url?.path }
    }

    private func sent(_ library: PortalFixture, _ path: String) throws -> [String: Any] {
        let request = try XCTUnwrap(library.requests.last { $0.url?.path == path })
        return try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(PortalFixture.body(request))) as? [String: Any])
    }

    private func wait(_ what: String, _ flow: DesktopSourceFlow, _ ready: () -> Bool) async throws {
        for _ in 0 ..< 250 {
            if ready() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("\(what) did not come: \(flow.error ?? "no error")")
    }
}
