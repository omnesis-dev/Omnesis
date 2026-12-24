// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The owner's decisions about connections, integrations and agent hosts, as they go on the wire.
final class AccessManagementClientTests: XCTestCase {
    private final class Gateway: URLSessionLike, @unchecked Sendable {
        var requests: [URLRequest] = []
        var answers: [(status: Int, body: String)] = []

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            requests.append(request)
            let answer = answers.isEmpty ? (200, "{}") : answers.removeFirst()
            let response = HTTPURLResponse(url: request.url!, statusCode: answer.0, httpVersion: "HTTP/1.1", headerFields: [:])!
            return (Data(answer.1.utf8), response)
        }
    }

    private let gateway = Gateway()

    private var client: AccessClient {
        AccessClient(baseURL: URL(string: "https://gateway.example")!, token: "example", session: gateway)
    }

    private func sent(_ index: Int = 0) throws -> (line: String, body: NSDictionary?) {
        let request = gateway.requests[index]
        let url = try XCTUnwrap(request.url)
        let query = url.query(percentEncoded: true).map { "?\($0)" } ?? ""
        let body = try request.httpBody.map { try XCTUnwrap(JSONSerialization.jsonObject(with: $0) as? NSDictionary) }
        return ("\(request.httpMethod ?? "") \(url.path(percentEncoded: true))\(query)", body)
    }

    func testRemovingAConnectionReportsWhetherItWasThere() async throws {
        gateway.answers = [(200, #"{"revoked":true}"#)]
        let removed = try await client.removeConnection(id: "principal-1")
        XCTAssertTrue(removed)
        XCTAssertEqual(try sent().line, "POST /portal/api/access/revoke")
        XCTAssertEqual(try sent().body, ["kind": "principal", "id": "principal-1"])
    }

    func testMovingAConnectionNamesOneLevelAndTheAccessItRead() async throws {
        try await client.moveConnection(id: "p/1", to: .existing(id: "level-1", revision: 4), expectedGrantRevision: 7)
        try await client.moveConnection(id: "p/1", to: .new(name: "Desk"), expectedGrantRevision: 7)
        XCTAssertEqual(try sent().line, "PUT /admin/access/connections/p%2F1/level")
        XCTAssertEqual(try sent().body, ["levelId": "level-1", "expectedLevelRevision": 4, "expectedGrantRevision": 7])
        XCTAssertEqual(try sent(1).body, ["newLevel": ["name": "Desk"], "expectedGrantRevision": 7])
    }

    func testTakingAnIntegrationOffItsLevelWritesNull() async throws {
        try await client.setIntegrationLevel(deviceId: "device-1", level: nil, stepUp: nil)
        XCTAssertEqual(try sent().line, "PUT /admin/access/devices/device-1/level")
        XCTAssertEqual(try sent().body, ["levelId": NSNull()])
    }

    func testDenyingAHostAgentWritesNull() async throws {
        try await client.setHostAgent(
            connectionId: "p1", person: "maya@example.com", agent: "instance:planner", levelId: nil, stepUp: nil
        )
        XCTAssertEqual(try sent().line, "PUT /admin/access/connections/p1/host-agents")
        XCTAssertEqual(try sent().body, ["person": "maya@example.com", "agent": "instance:planner", "levelId": NSNull()])
    }

    func testHostRoutesEncodeTheirQueries() async throws {
        try await client.clearHostDefault(connectionId: "p1", person: "maya+work@example.com")
        try await client.removeHostAgent(id: "a1", acceptingDefault: false, stepUp: nil)
        try await client.removeHostAgent(id: "a1", acceptingDefault: true, stepUp: nil)
        XCTAssertEqual(
            try sent().line, "DELETE /admin/access/connections/p1/host-agent-default?person=maya%2Bwork%40example.com"
        )
        XCTAssertEqual(try sent(1).line, "DELETE /admin/access/host-agents/a1")
        XCTAssertEqual(try sent(2).line, "DELETE /admin/access/host-agents/a1?fallback=default")
    }

    func testAHookAnswersItsSecretOnceAndMayBeAbsent() async throws {
        gateway.answers = [
            (200, #"{"hook":null}"#),
            (
                200,
                #"{"hook":{"url":"https://agents.example.com/hook","host":"agents.example.com","state":"new"},"secret":"whsec_example"}"#
            ),
            (200, #"{"result":{"delivered":false,"host":"agents.example.com","status":503}}"#),
        ]
        let none = try await client.connectionHook(connectionId: "p1")
        XCTAssertNil(none)
        let saved = try await client.setConnectionHook(connectionId: "p1", url: "https://agents.example.com/hook", stepUp: nil)
        XCTAssertEqual(saved.secret, "whsec_example")
        let test = try await client.testConnectionHook(connectionId: "p1")
        XCTAssertEqual(test.status, 503)
        XCTAssertEqual(try sent(2).line, "POST /admin/access/connections/p1/hook/test")
    }

    /// The change goes out again with the confirmation the passkey page returned.
    func testAChangeThatNeedsThePasskeyIsConfirmedThenSentAgain() async throws {
        gateway.answers = [
            (428, """
            {"error":"confirm","code":"STEP_UP_REQUIRED",
            "detail":{"method":"DELETE","path":"/portal/api/access/connections/p1/host-binding","bodySha256":"example"}}
            """),
            (200, #"{"ceremony":"one","page":"https://gateway.example/step-up?id=1"}"#),
        ]
        do {
            try await client.unbindHost(connectionId: "p1", stepUp: { _, _ in throw GatewayStepUpError.cancelled })
            XCTFail("A confirmation the owner closed changes nothing")
        } catch let error as GatewayStepUpError {
            XCTAssertNil(accessActionFailure(error, fallback: "failed"))
        }
    }

    /// A gateway from before agent hosts, and one with neither addresses nor sign-in dates, still read.
    func testAnOlderGatewayIsReadWithoutTheNewFields() async throws {
        gateway.answers = [(404, #"{"error":"not found"}"#), (200, """
        {"principals":[{"id":"p1","name":"Desk","kind":"interactive","revokedAt":null,"grants":[{"id":"g1","name":"Desk","revision":1,
        "rules":[{"capability":"notes","sources":{"mode":"all","sourceIds":[]}}],"expiresAt":null,"revokedAt":null,
        "credentials":[{"id":"c1","label":"Desk","status":"active","revokedAt":null,"lastUsedAt":null}]}]}],
        "sources":[],"policyFamilies":[],"oauth":{"unexpected":1}}
        """)]
        do {
            _ = try await client.hostIdentity()
            XCTFail("There are no agent hosts here")
        } catch { XCTAssertEqual(error as? GatewayClient.Error, .notFound) }
        let overview = try await client.overview()
        XCTAssertNil(overview.oauth)
        XCTAssertNil(overview.principals.first?.grants.first?.credentials.first?.createdAt)
    }

    func testAnOverviewCarriesItsAddresses() async throws {
        gateway.answers = [(200, """
        {"principals":[],"sources":[],"policyFamilies":[],"oauth":{"resource":"https://omnesis.example.com/mcp","loopbackOnly":false,
        "resources":[{"resource":"https://omnesis.example.com/mcp","tailscaleHost":"later-kind"}],
        "thisComputer":{"state":"a-later-state"},"homeNetwork":{"allowed":false,"resources":[]}}}
        """)]
        let oauth = try await client.overview().oauth
        XCTAssertEqual(oauth?.resource, "https://omnesis.example.com/mcp")
        XCTAssertEqual(oauth?.homeNetwork?.allowed, false)
        XCTAssertEqual(try AgentConnectGuide(oauth: XCTUnwrap(oauth)).machineProblem, .off)
    }

    func testAnIntegrationsCodeCarriesItsNameAndLevel() async throws {
        gateway.answers = [(200, #"{"pairingCode":"FICTION-2486","expiresAt":1}"#), (200, #"{"pairingCode":"FICTION-2486","expiresAt":1}"#)]
        let admin = try AdminClient(baseURL: XCTUnwrap(URL(string: "https://gateway.example")), token: "example", session: gateway)
        _ = try await admin.createPairing(kind: "integration", name: "Kitchen speaker", accessLevelId: "level-1")
        _ = try await admin.createPairing(kind: "ios")
        XCTAssertEqual(try sent().body, ["kind": "integration", "name": "Kitchen speaker", "accessLevelId": "level-1"])
        XCTAssertEqual(try sent(1).body, ["kind": "ios"])
    }
}
