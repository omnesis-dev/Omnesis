// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The app's passkey step-up: a refused request is confirmed on the gateway's page and sent
/// again, once, with the id the app collected with its own credential.
final class GatewayStepUpTests: XCTestCase {
    private let ceremony = String(repeating: "c", count: 43)
    private let bodyHash = String(repeating: "0", count: 64)
    private var refused: String {
        let detail = #"{"method":"POST","path":"/admin/tokens","bodySha256":"\#(bodyHash)","options":"/admin/step-up/options"}"#
        return #"{"code":"STEP_UP_REQUIRED","error":"x","detail":\#(detail)}"#
    }

    private var opened: String {
        #"{"ceremony":"\#(ceremony)","page":"https://g-1.relay.example.test/portal/step-up#\#(ceremony)","expiresAt":1}"#
    }

    private func collected(_ id: String) -> String {
        #"{"stepUpId":"\#(id)","expiresAt":1}"#
    }

    private var returned: URL {
        URL(string: "omnesis-step-up://done?ceremony=\(ceremony)")!
    }

    private var original: URLRequest {
        var request = URLRequest(url: URL(string: "https://gateway.example.test:17600/admin/tokens")!)
        request.httpMethod = "POST"
        request.setValue("Bearer omn_phone", forHTTPHeaderField: "Authorization")
        request.httpBody = Data(#"{"name":"safari"}"#.utf8)
        return request
    }

    private func stepUp(_ http: SafariScriptedHTTP, shown: Shown = Shown(), returning: URL? = nil) -> GatewayStepUp {
        let back = returning ?? returned
        return GatewayStepUp(request: http.perform) { page, scheme in
            shown.record(page, scheme)
            return back
        }
    }

    private func status(_ answer: (Data, URLResponse)) -> Int? {
        (answer.1 as? HTTPURLResponse)?.statusCode
    }

    func testAnAnswerThatAsksForNothingIsReturnedAsItIs() async throws {
        for (code, body) in [(200, "{}"), (403, #"{"code":"FORBIDDEN"}"#), (428, #"{"code":"OTHER"}"#)] {
            let http = SafariScriptedHTTP([(code, body)])
            let shown = Shown()
            let answer = try await stepUp(http, shown: shown).send(original)
            XCTAssertEqual(status(answer), code)
            XCTAssertEqual(http.requests.count, 1)
            XCTAssertTrue(shown.pages.isEmpty)
        }
    }

    func testARefusedRequestIsConfirmedOnTheGatewaysPageAndSentAgainWithTheId() async throws {
        let http = SafariScriptedHTTP([(428, refused), (200, opened), (200, collected("stepup_1")), (200, "{}")])
        let shown = Shown()
        let answer = try await stepUp(http, shown: shown).send(original)
        XCTAssertEqual(status(answer), 200)
        XCTAssertEqual(
            http.requests.map { $0.url?.absoluteString ?? "" },
            [
                "https://gateway.example.test:17600/admin/tokens",
                "https://gateway.example.test:17600/admin/step-up/page",
                "https://gateway.example.test:17600/admin/step-up/page/result",
                "https://gateway.example.test:17600/admin/tokens",
            ]
        )
        // Every call speaks with the original request's own credential.
        for request in http.requests {
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer omn_phone")
        }
        // The ceremony names exactly the refused request, as the gateway named it.
        let target = try JSONDecoder().decode(GatewayStepUp.Target.self, from: XCTUnwrap(http.requests[1].httpBody))
        XCTAssertEqual(target, GatewayStepUp.Target(method: "POST", path: "/admin/tokens", bodySha256: bodyHash))
        let result = try JSONSerialization.jsonObject(with: XCTUnwrap(http.requests[2].httpBody)) as? [String: String]
        XCTAssertEqual(result, ["ceremony": ceremony])
        XCTAssertEqual(shown.pages, ["https://g-1.relay.example.test/portal/step-up#\(ceremony)"])
        XCTAssertEqual(shown.schemes, ["omnesis-step-up"])
        // The retried request is the original one, with the id in its header only.
        let retried = http.requests[3]
        XCTAssertEqual(retried.value(forHTTPHeaderField: "X-Omnesis-Step-Up"), "stepup_1")
        XCTAssertEqual(retried.httpBody, original.httpBody)
        XCTAssertEqual(retried.httpMethod, "POST")
        XCTAssertFalse(shown.pages.joined().contains("stepup_1"))
    }

    func testAnIdThatExpiredMeanwhileStartsOverOnceAndThenGivesUp() async throws {
        let http = SafariScriptedHTTP([
            (428, refused), (200, opened), (200, collected("stepup_1")),
            (428, refused), (200, opened), (200, collected("stepup_2")),
            (428, refused),
        ])
        let shown = Shown()
        let answer = try await stepUp(http, shown: shown).send(original)
        XCTAssertEqual(status(answer), 428, "a third confirmation is never asked for")
        XCTAssertEqual(shown.pages.count, 2)
        XCTAssertEqual(http.requests.count, 7)
        XCTAssertEqual(http.requests[6].value(forHTTPHeaderField: "X-Omnesis-Step-Up"), "stepup_2")
    }

    func testClosingThePageStopsThereWithNothingCollected() async {
        let http = SafariScriptedHTTP([(428, refused), (200, opened)])
        let stepUp = GatewayStepUp(request: http.perform) { _, _ in throw GatewayStepUpError.cancelled }
        await assertStepUpError(.cancelled) { try await stepUp.send(original) }
        XCTAssertEqual(http.requests.count, 2)
    }

    func testAPageThatReturnedForAnotherCeremonyIsNotTrusted() async throws {
        let other = try XCTUnwrap(URL(string: "omnesis-step-up://done?ceremony=\(String(repeating: "d", count: 43))"))
        let http = SafariScriptedHTTP([(428, refused), (200, opened)])
        await assertStepUpError(.unexpectedResponse) { try await stepUp(http, returning: other).send(original) }
        XCTAssertEqual(http.requests.count, 2, "nothing is collected for it")
    }

    func testAPageNotServedOverHttpsIsNeverShown() async {
        let insecure = #"{"ceremony":"\#(ceremony)","page":"http://g-1.relay.example.test/portal/step-up","expiresAt":1}"#
        let http = SafariScriptedHTTP([(428, refused), (200, insecure)])
        let shown = Shown()
        await assertStepUpError(.unexpectedResponse) { try await stepUp(http, shown: shown).send(original) }
        XCTAssertTrue(shown.pages.isEmpty)
    }

    func testAConfirmationTheGatewayDoesNotHoldIsReportedAsNotConfirmed() async {
        for (code, body) in [(409, #"{"code":"STEP_UP_PENDING"}"#), (404, #"{"code":"STEP_UP_EXPIRED"}"#)] {
            let http = SafariScriptedHTTP([(428, refused), (200, opened), (code, body)])
            await assertStepUpError(.notConfirmed) { try await stepUp(http).send(original) }
        }
    }

    func testASecurityLockStopsTheStepUpBeforeAnyPage() async {
        let lock = #"{"code":"STEP_UP_UNAVAILABLE","error":"x","detail":{"reason":"security-lock"}}"#
        let http = SafariScriptedHTTP([(428, refused), (403, lock)])
        let shown = Shown()
        await assertStepUpError(.unavailable) { try await stepUp(http, shown: shown).send(original) }
        XCTAssertTrue(shown.pages.isEmpty)
    }

    func testOnlyThePagesOwnReturnAddressNamesACeremony() throws {
        XCTAssertEqual(GatewayStepUp.ceremony(returnedTo: returned), ceremony)
        for address in [
            "omnesis://done?ceremony=\(ceremony)",
            "omnesis-step-up://elsewhere?ceremony=\(ceremony)",
            "https://done?ceremony=\(ceremony)",
            "omnesis-step-up://done",
        ] {
            XCTAssertNil(try GatewayStepUp.ceremony(returnedTo: XCTUnwrap(URL(string: address))), address)
        }
    }
}

private func assertStepUpError(
    _ expected: GatewayStepUpError,
    file: StaticString = #filePath,
    line: UInt = #line,
    _ body: () async throws -> (Data, URLResponse)
) async {
    do {
        _ = try await body()
        XCTFail("expected \(expected)", file: file, line: line)
    } catch {
        XCTAssertEqual(error as? GatewayStepUpError, expected, file: file, line: line)
    }
}
