// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Reading the catalogue, a sign-in and its addresses off the wire.
final class AddSourceWireTests: XCTestCase {
    private final class MockSession: URLSessionLike, @unchecked Sendable {
        var requests: [URLRequest] = []
        var body: String

        init(_ body: String) {
            self.body = body
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            requests.append(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (Data(body.utf8), response)
        }

        func sent(_ index: Int = 0) -> [String: Any]? {
            requests[index].httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        }
    }

    private func client(_ session: MockSession, base: String = "https://gateway.example.org/") -> AdminClient {
        AdminClient(baseURL: URL(string: base)!, token: "omn_example", session: session)
    }

    private func fixture(_ name: String) throws -> Data {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("wire-fixtures/\(name).json")
        return try Data(contentsOf: url)
    }

    /// A gateway's record of a sign-in waiting on a fixture's challenge.
    private func record(waitingOn name: String, state: String = "awaiting") throws -> SignInRecord {
        var pending = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture(name)) as? [String: Any])
        pending = pending.filter { ["id", "challenge", "expectsAnswer"].contains($0.key) }
        let data = try JSONSerialization.data(withJSONObject: ["flowId": "f", "state": state, "pendingChallenge": pending])
        return try JSONDecoder().decode(SignInRecord.self, from: data)
    }

    private func record(_ json: String) throws -> SignInRecord {
        try JSONDecoder().decode(SignInRecord.self, from: Data(json.utf8))
    }

    func testReadsEveryKindOfStep() throws {
        XCTAssertEqual(
            try SignInStep(record(waitingOn: "auth-challenge-redirect"), acceptsAuthCode: true),
            .page(.init(
                url: "https://example.com/connect", title: "Connect account", acceptsPaste: false, finishesOnCollector: false
            ))
        )
        XCTAssertEqual(
            try SignInStep(record(waitingOn: "auth-challenge-qr"), acceptsAuthCode: false),
            .scan(.init(data: "fictional-pairing-payload", title: "Scan code"))
        )
        guard case .code(let code) = try SignInStep(record(waitingOn: "auth-challenge-code"), acceptsAuthCode: false) else {
            return XCTFail("expected a code")
        }
        XCTAssertEqual(code.id, "question-code")
        XCTAssertEqual(code.challenge.patternHint, "Six digits")
        guard case .fields(let form) = try SignInStep(record(waitingOn: "auth-challenge-fields"), acceptsAuthCode: false) else {
            return XCTFail("expected fields")
        }
        XCTAssertEqual(form.challenge.fields.map(\.name), ["token"])
        XCTAssertEqual(form.challenge.fields.first?.type, "secret")
        guard case .widget = try SignInStep(record(waitingOn: "auth-challenge-widget"), acceptsAuthCode: false) else {
            return XCTFail("expected a widget")
        }
        guard case .waiting(_?) = try SignInStep(record(waitingOn: "auth-challenge-wait"), acceptsAuthCode: false) else {
            return XCTFail("expected to wait")
        }
    }

    func testAnUnknownKindOfStepIsNamedRatherThanHidden() throws {
        let unknown = try record(#"""
        {"state":"awaiting","pendingChallenge":{"id":"q","challenge":{"kind":"hologram","title":"Look here","instructions":"Hold still"}}}
        """#)
        XCTAssertEqual(
            SignInStep(unknown, acceptsAuthCode: true),
            .unsupported(title: "Look here", instructions: "Hold still")
        )
    }

    func testALoopbackPageFinishesOnTheCollector() throws {
        let json = #"""
        {"state":"awaiting","pendingChallenge":{"id":"q","expectsAnswer":true,
         "challenge":{"kind":"redirect","title":"Sign in","url":"https://example.com/a","via":"loopback"}}}
        """#
        guard case .page(let page) = try SignInStep(record(json), acceptsAuthCode: false) else { return XCTFail("expected a page") }
        XCTAssertTrue(page.finishesOnCollector)
        XCTAssertTrue(page.acceptsPaste)
        for via in ["gateway", "elsewhere", "something-new"] {
            guard case .page(let page) = try SignInStep(
                record(json.replacingOccurrences(of: "loopback", with: via)), acceptsAuthCode: false
            ) else { return XCTFail("expected a page") }
            XCTAssertFalse(page.finishesOnCollector)
        }
    }

    func testAPageThatPassesTheSignInOnIsReadWithItsAddress() throws {
        guard case .page(let page) = try SignInStep(
            record(waitingOn: "auth-challenge-redirect-page"), acceptsAuthCode: false
        ) else { return XCTFail("expected a page") }
        XCTAssertFalse(page.finishesOnCollector)
        guard case .throughPage(let start, let state)? = page.route else { return XCTFail("expected the sign-in page") }
        XCTAssertEqual(start.host, "signin.example.com")
        XCTAssertEqual(state, "fixture-flow")
    }

    /// An older collector sends the address alone.
    func testAnOlderCollectorsAddressTellsWhereItEnds() throws {
        let old = try record(#"""
        {"state":"awaiting","authUrl":"https://accounts.example.com/o?redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fcb&x=1"}
        """#)
        guard case .page(let page) = SignInStep(old, acceptsAuthCode: true) else { return XCTFail("expected a page") }
        XCTAssertTrue(page.finishesOnCollector)
        XCTAssertTrue(page.acceptsPaste)
        XCTAssertNil(page.route)
        let elsewhere =
            try record(#"{"state":"awaiting","authUrl":"https://a.example.com/o?redirect_uri=https%3A%2F%2Fg.example.org%2Fcb"}"#)
        guard case .page(let page) = SignInStep(elsewhere, acceptsAuthCode: false) else { return XCTFail("expected a page") }
        XCTAssertFalse(page.finishesOnCollector)
        XCTAssertFalse(page.acceptsPaste)
        XCTAssertNil(page.route)
    }

    func testARecordKeepsItsStateThroughCompletion() throws {
        let sent = try record(#"{"state":"completing","authUrl":"https://example.com/a","message":"Reading your account"}"#)
        XCTAssertEqual(SignInStep(sent, acceptsAuthCode: true), .finishing("Reading your account"))
        let done = try record(#"""
        {"state":"completed","resolvedAccountId":"workspace:demo","resolvedAccountIds":["workspace:demo","workspace:two","workspace:demo"],
         "resolvedAccountStates":{"workspace:demo":{"status":"connected","expiresAt":"2030-01-01T00:00:00.000Z"}},
         "resolvedNotices":[{"title":"History is partial","detail":"Earlier history was not supplied."},7]}
        """#)
        XCTAssertEqual(done.accountIds, ["workspace:demo", "workspace:two"])
        XCTAssertEqual(done.accessEndsAt, "2030-01-01T00:00:00.000Z")
        XCTAssertEqual(done.notices.map(\.title), ["History is partial"])
        XCTAssertTrue(done.isOver)
        XCTAssertEqual(try record(#"{"state":"completed","resolvedAccountId":"one"}"#).accountIds, ["one"])
    }

    func testReadsCodesOutOfWhatIsPasted() throws {
        XCTAssertEqual(try SignInAddress.code(from: " https://x.example.com/cb?state=1&code=4%2Fab+c "), "4/ab c")
        XCTAssertEqual(try SignInAddress.code(from: "4/abc"), "4/abc")
        XCTAssertEqual(try SignInAddress.code(from: "4%2Fabc"), "4/abc")
        for (text, problem) in [
            ("  ", SignInAddress.PasteProblem.empty),
            ("https://x.example.com/cb?state=1", .noCodeInAddress),
            ("two words", .notACode),
            ("abc%zz", .undecodable),
        ] {
            XCTAssertThrowsError(try SignInAddress.code(from: text)) {
                XCTAssertEqual($0 as? SignInAddress.PasteProblem, problem)
            }
        }
    }

    /// A gateway that does not have sign-ins come back to this phone, or is older, says nothing about it.
    func testOnlyACatchablePageComesBackToThisPhone() throws {
        func page(_ more: String) throws -> SignInStep.Page? {
            let url = "https://accounts.example.com/o?state=s&redirect_uri=http%3A%2F%2Flocalhost%3A3103%2Fcb"
            let step = try SignInStep(record(#"""
            {"state":"awaiting","pendingChallenge":{"id":"q","expectsAnswer":true,
             "challenge":{"kind":"redirect","title":"Sign in","url":"\#(url)","via":"loopback"\#(more)}}}
            """#), acceptsAuthCode: true)
            guard case .page(let page) = step else { return nil }
            return page
        }
        XCTAssertNotNil(try page(#","catchable":true"#)?.route)
        for more in ["", #","catchable":false"#, #","catchable":null"#, #","catchable":"yes""#] {
            let page = try XCTUnwrap(page(more), more)
            XCTAssertNil(page.route, more)
            XCTAssertTrue(page.finishesOnCollector, more)
            XCTAssertTrue(page.acceptsPaste, more)
        }
    }

    func testOtherWaysAreReadTolerantly() throws {
        func otherWay(_ json: String) throws -> [String]? {
            let text = #"{"kind":"redirect","title":"Sign in","url":"https://accounts.example.com/o","via":"new","otherWay":\#(json)}"#
            return try JSONDecoder().decode(SignInChallenge.self, from: Data(text.utf8)).otherWay
        }
        XCTAssertEqual(try otherWay(#"["way-1"]"#), ["way-1"])
        for json in ["null", "[]", "[1]", #""way-1""#, "{}"] {
            XCTAssertNil(try otherWay(json), json)
        }
    }

    func testOffersAreReadTolerantly() async throws {
        let session = MockSession(#"""
        {"items":[
          {"id":"notes-synth","name":"Example Notes","description":"Notes","provider":{"id":"example","name":"Example"},
           "authType":"oauth","hasAuthFlow":true,"multiDeviceMode":"a-new-mode","experimental":true,
           "devices":[{"id":"dev-a","name":"Studio"}],
           "params":[{"name":"path","label":"Folder","type":"path","scope":"member","required":true},{"label":"no name"}],
           "settings":[{"name":"path","kind":"path","label":"Folder"},{"name":"limit","kind":"number","label":"Limit","hostCheck":true}],
           "frameworkSettings":[{"name":"syncInterval","kind":"number","label":"Every"}]},
          {"id":"old","name":"Old"},
          {"name":"nameless"}
        ]}
        """#)
        let offers = try await client(session).sourceOffers()
        XCTAssertEqual(offers.map(\.id), ["notes-synth", "old"])
        XCTAssertEqual(offers[0].memberNames, ["path"])
        XCTAssertEqual(offers[0].hostCheckedSettings, ["limit"])
        XCTAssertEqual(offers[0].params.count, 1)
        XCTAssertNil(offers[1].settings)
        XCTAssertEqual(offers[1].provider.name, "Old")
        XCTAssertEqual(session.requests.first?.url?.path, "/admin/source-descriptors")
    }

    func testRequestsCarryWhatTheGatewayReads() async throws {
        let session = MockSession(#"{"flowId":"f 1","sourceIds":["a:b"],"valid":false,"error":"No such folder"}"#)
        let client = client(session)
        let flow = try await client.startSignIn(SignInRequest(sourceType: "a", deviceId: "d", accountId: "me"))
        XCTAssertEqual(flow, "f 1")
        XCTAssertEqual(session.sent()?["accountId"] as? String, "me")
        XCTAssertNil(session.sent()?["params"])
        XCTAssertEqual(session.sent()?["renders"] as? [String], ["redirect", "code", "qr", "fields", "widget", "wait"])
        XCTAssertEqual(session.sent()?["returns"] as? NSDictionary, ["localhost": "caught", "page": true])
        try await client.answerSignIn(flowId: flow, challengeId: "q", answer: ["code": "1"])
        XCTAssertEqual(session.requests[1].url?.absoluteString, "https://gateway.example.org/admin/auth-flows/f%201/answer")
        let objection = try await client.objection(toParam: "path", value: "", offerId: "a", deviceId: "d")
        XCTAssertEqual(objection, "No such folder")
        try await client.joinSource(sourceId: "a:b", deviceId: "d", params: [:])
        XCTAssertNil(session.sent(3)?["memberConfig"])
        try await client.changeMemberParams(sourceId: "a:b", deviceId: "d", params: ["path": "~/x"])
        XCTAssertEqual(session.requests[4].httpMethod, "PATCH")
        let override = session.sent(4)?["configOverride"] as? [String: [String: String]]
        XCTAssertEqual(override, ["params": ["path": "~/x"]])
    }

    func testASignInCarriesWhatCameBackAndWhyItEnded() async throws {
        let session = MockSession(#"{"flowId":"f"}"#)
        let client = client(session)
        _ = try await client.startSignIn(SignInRequest(
            sourceType: "a", deviceId: "d", returns: .init(skip: ["way-1", "way-2"])
        ))
        XCTAssertEqual(
            session.sent()?["returns"] as? NSDictionary, ["localhost": "caught", "page": true, "skip": ["way-1", "way-2"]]
        )
        try await client.sendSignInCode(flowId: "f", code: "example-code", scope: "read write")
        try await client.sendSignInCode(flowId: "f", code: "example-code", scope: nil)
        try await client.cancelSignIn(flowId: "f", reason: .denied)
        try await client.cancelSignIn(flowId: "f", reason: .failed)
        try await client.cancelSignIn(flowId: "f", reason: nil)
        let sent = (1 ... 5).map { session.sent($0) as? [String: String] }
        XCTAssertEqual(sent, [
            ["code": "example-code", "scope": "read write"], ["code": "example-code"], ["reason": "denied"],
            ["reason": "failed"], [:],
        ])
    }

    func testTheGatewaysOwnAddressComesFromItsConfiguration() async {
        let configured = await client(MockSession(#"{"config":{"gateway":{"publicBaseUrl":"https://public.example.org/"}}}"#))
            .gatewayOrigin()
        XCTAssertEqual(configured, "https://public.example.org")
        let plain = await client(MockSession(#"{"config":{}}"#)).gatewayOrigin()
        XCTAssertEqual(plain, "https://gateway.example.org")
    }

    func testAGuideOfAnotherShapeIsNotShown() throws {
        let content: JSONValue = .object([
            "version": .int(1), "title": .string("Install it"), "paragraphs": .array([.string("Open the store.")]),
            "links": .array([.object(["label": .string("Store"), "url": .string("https://store.example.com/app")])]),
            "translations": .object(["fr": .object([
                "title": .string("Installez-la"), "paragraphs": .array([.string("Ouvrez la boutique.")]),
                "linkLabels": .array([.string("Boutique")]),
            ])]),
        ])
        let guide = try XCTUnwrap(SourceSetupGuide(marker: "store", content: content, languages: ["fr-FR"]))
        XCTAssertEqual(guide.title, "Installez-la")
        XCTAssertEqual(guide.links.first?.label, "Boutique")
        XCTAssertEqual(SourceSetupGuide(marker: "store", content: content, languages: ["de"])?.title, "Install it")
        guard case .object(var fields) = content else { return }
        fields["version"] = .int(2)
        XCTAssertNil(SourceSetupGuide(marker: "store", content: .object(fields), languages: ["en"]))
        XCTAssertNil(SourceSetupGuide.webAddress("http://store.example.com"))
        XCTAssertNil(SourceSetupGuide.webAddress("https://user@store.example.com"))
    }

    /// The gateway hears of it first when the sign-in ends there.
    func testASignInDeclinedAtTheGatewaySaysTheSameAsOneDeclinedHere() {
        var record = SignInRecord(state: "error")
        record.errorMessage = "Nothing was connected."
        record.errorDetail = .init(code: "denied")
        XCTAssertEqual(SourceSignIn.Problem(record), .declined)
        XCTAssertEqual(SourceSignIn.Problem.declined.message, "Sign-in cancelled")
        XCTAssertEqual(SourceSignIn.Problem.declined.remedy, "Nothing was connected.")
    }

    /// A platform that turns the account down is reported the same way as a person who declined.
    func testADeclinedSignInKeepsTheReasonTheSourceGave() {
        var record = SignInRecord(state: "error")
        record.errorMessage = "The token was not accepted."
        record.errorDetail = .init(code: "denied", remedy: "Create a new one.")
        let problem = SourceSignIn.Problem(record)
        XCTAssertTrue(problem.isDeclined)
        XCTAssertEqual(problem.message, "Nothing was connected.")
        XCTAssertEqual(problem.remedy, "The token was not accepted.\nCreate a new one.")
    }
}
