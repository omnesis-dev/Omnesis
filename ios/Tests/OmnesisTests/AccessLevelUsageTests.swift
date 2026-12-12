// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Who an access level reaches, and deleting one: the overview's integrations
/// on the wire, the impact a review names, and how a refused deletion reads.
final class AccessLevelUsageTests: XCTestCase {
    private final class MockSession: URLSessionLike, @unchecked Sendable {
        var requests: [URLRequest] = []
        var responseBody = "{}"
        var status = 200

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            requests.append(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
            return (Data(responseBody.utf8), response)
        }
    }

    private let overviewJSON = """
    {"principals":[
    {"id":"principal-desk","name":"Northstar desk","kind":"interactive","revokedAt":null,
    "grants":[{"id":"grant-desk","name":"Northstar desk access","revision":1,"rules":[],"credentials":[],
    "expiresAt":null,"revokedAt":null,"levelId":"level-research"}]},
    {"id":"principal-atlas","name":"Atlas notebook","kind":"interactive","revokedAt":null,
    "grants":[{"id":"grant-atlas","name":"Atlas notebook access","revision":1,"rules":[],"credentials":[],
    "expiresAt":null,"revokedAt":null,"levelId":"level-research"},
    {"id":"grant-atlas-old","name":"Atlas notebook access","revision":1,"rules":[],"credentials":[],
    "expiresAt":null,"revokedAt":1800000000000,"levelId":"level-research"}]},
    {"id":"principal-gone","name":"Retired helper","kind":"interactive","revokedAt":1800000000000,
    "grants":[{"id":"grant-gone","name":"Retired helper access","revision":1,"rules":[],"credentials":[],
    "expiresAt":null,"revokedAt":null,"levelId":"level-research"}]},
    {"id":"principal-other","name":"Studio reader","kind":"interactive","revokedAt":null,
    "grants":[{"id":"grant-other","name":"Studio reader access","revision":1,"rules":[],"credentials":[],
    "expiresAt":null,"revokedAt":null,"levelId":"level-notes"}]}],
    "sources":[],"policyFamilies":[],
    "levels":[
    {"id":"level-research","name":"Research assistants","revision":2,"connectionCount":2,
    "devices":[{"id":"device-harness","name":"Riverside harness","kind":"agent"}],
    "createdAt":1800000000000,"updatedAt":1800000600000,"rules":[]},
    {"id":"level-notes","name":"Notes only","revision":1,"connectionCount":1,
    "createdAt":1800000000000,"updatedAt":1800000600000,"rules":[]},
    {"id":"level-harness","name":"Harness only","revision":1,"connectionCount":0,
    "devices":[{"id":"device-second","name":"Stellar harness","kind":"agent"}],
    "createdAt":1800000000000,"updatedAt":1800000600000,"rules":[]},
    {"id":"level-unused","name":"Unused","revision":1,"connectionCount":0,"devices":[],
    "createdAt":1800000000000,"updatedAt":1800000600000,"rules":[]}]}
    """

    private func usage(_ levelId: String) throws -> AccessLevelUsage {
        let overview = try JSONDecoder().decode(AccessOverview.self, from: Data(overviewJSON.utf8))
        return try AccessLevelUsage(level: XCTUnwrap(overview.levels.first { $0.id == levelId }), overview: overview)
    }

    func testLevelDecodesItsIntegrationsAndReadsTheirAbsenceAsUnreported() throws {
        let overview = try JSONDecoder().decode(AccessOverview.self, from: Data(overviewJSON.utf8))
        XCTAssertEqual(overview.levels[0].devices, [.init(id: "device-harness", name: "Riverside harness", kind: "agent")])
        XCTAssertNil(overview.levels[1].devices)
        XCTAssertEqual(overview.levels[3].devices, [])
    }

    func testImpactNamesLiveConnectionsOnTheLevelAndItsIntegrations() throws {
        let research = try usage("level-research")
        XCTAssertEqual(research.connections, ["Atlas notebook", "Northstar desk"])
        XCTAssertEqual(research.integrations, ["Riverside harness"])
        XCTAssertTrue(research.inUse)
        XCTAssertEqual(try usage("level-notes").connections, ["Studio reader"])
        XCTAssertEqual(try usage("level-harness").integrations, ["Stellar harness"])
        XCTAssertTrue(try usage("level-harness").inUse)
        XCTAssertFalse(try usage("level-unused").inUse)
    }

    func testConnectionRowsNameTheirAppLastUseAndWhetherTheyAreLive() throws {
        let json = """
        {"principals":[
        {"id":"p-desk","name":"Northstar desk","kind":"interactive","revokedAt":null,
        "grants":[{"id":"g-desk","name":"a","revision":1,"rules":[],"expiresAt":null,"revokedAt":null,"levelId":"level-a",
        "credentials":[{"id":"c-old","label":"old","status":"active","revokedAt":null,"lastUsedAt":1000,"clientName":"Claude"},
        {"id":"c-new","label":"new","status":"active","revokedAt":null,"lastUsedAt":5000,"clientName":"  ChatGPT  "},
        {"id":"c-gone","label":"gone","status":"active","revokedAt":4000,"lastUsedAt":9000,"clientName":"Codex"}]}]},
        {"id":"p-atlas","name":"atlas notebook","kind":"interactive","revokedAt":null,
        "grants":[{"id":"g-atlas","name":"b","revision":1,"rules":[],"expiresAt":null,"revokedAt":null,"levelId":"level-a",
        "credentials":[]}]},
        {"id":"p-old","name":"Expired helper","kind":"interactive","revokedAt":null,
        "grants":[{"id":"g-old","name":"c","revision":1,"rules":[],"expiresAt":2000,"revokedAt":null,"levelId":"level-a",
        "credentials":[{"id":"c-x","label":"x","status":"active","revokedAt":null,"lastUsedAt":1500,"clientName":"Muse"}]}]},
        {"id":"p-out","name":"Signed out","kind":"interactive","revokedAt":null,
        "grants":[{"id":"g-out","name":"d","revision":1,"rules":[],"expiresAt":null,"revokedAt":null,"levelId":"level-a",
        "credentials":[{"id":"c-y","label":"y","status":"active","revokedAt":1500,"lastUsedAt":1400,"clientName":"Muse"}]}]},
        {"id":"p-wait","name":"Waiting","kind":"interactive","revokedAt":null,
        "grants":[{"id":"g-wait","name":"e","revision":1,"rules":[],"expiresAt":null,"revokedAt":null,"levelId":"level-a",
        "credentials":[{"id":"c-z","label":"z","status":"pending","revokedAt":null}]}]},
        {"id":"p-elsewhere","name":"Elsewhere","kind":"interactive","revokedAt":null,
        "grants":[{"id":"g-elsewhere","name":"f","revision":1,"rules":[],"credentials":[],"expiresAt":null,"revokedAt":null,
        "levelId":"level-b"}]}],
        "sources":[],"policyFamilies":[],
        "levels":[{"id":"level-a","name":"A","revision":1,"connectionCount":4,"createdAt":1,"updatedAt":1,"rules":[]}]}
        """
        let overview = try JSONDecoder().decode(AccessOverview.self, from: Data(json.utf8))
        let rows = accessLevelConnections(level: overview.levels[0], overview: overview, nowMillis: 3000)
        XCTAssertEqual(rows.map(\.name), ["atlas notebook", "Expired helper", "Northstar desk", "Signed out", "Waiting"])
        XCTAssertEqual(rows.map(\.isActive), [true, false, true, false, false])
        XCTAssertEqual(rows.map(\.clientName), [nil, "Muse", "ChatGPT", nil, nil])
        XCTAssertEqual(rows.map(\.lastUsedAt), [nil, 1500, 5000, nil, nil])
        XCTAssertEqual(rows[0].detail, "Never used")
        XCTAssertTrue(rows[2].detail.hasPrefix("Signed in from ChatGPT · Last used "))
    }

    func testDeletionIsHeldBackWithWhatToMoveWhileTheLevelIsInUse() throws {
        XCTAssertEqual(try usage("level-research").deletionBlock, "Move its connections and integrations off it first.")
        XCTAssertEqual(try usage("level-notes").deletionBlock, "Move or remove its connections first.")
        XCTAssertEqual(try usage("level-harness").deletionBlock, "Move its integrations to another access level first.")
        XCTAssertNil(try usage("level-unused").deletionBlock)
    }

    func testRefusedDeletionReadsAsWhatToDoAndAMissingLevelNeedsNoMessage() {
        let inUse = GatewayClient.Error.serverError(status: 409, body: #"{"error":"level-in-use"}"#)
        XCTAssertEqual(accessLevelDeletionFailureMessage(inUse), "Move its connections and integrations off it first.")
        XCTAssertNil(accessLevelDeletionFailureMessage(GatewayClient.Error.notFound))
        let guidance = "This gateway does not allow this phone to change access levels. Open Settings → Access in the Omnesis portal."
        XCTAssertEqual(accessLevelDeletionFailureMessage(GatewayClient.Error.forbidden), guidance)
        XCTAssertEqual(accessLevelSaveFailure(GatewayClient.Error.forbidden, isEditing: false), .refused(guidance))
        XCTAssertEqual(accessLevelSaveFailure(GatewayClient.Error.forbidden, isEditing: true), .refused(guidance))
        XCTAssertEqual(
            accessLevelDeletionFailureMessage(GatewayClient.Error.serverError(status: 500, body: #"{"error":"level-in-use"}"#)),
            "The access level could not be deleted."
        )
    }

    func testDeleteLevelSendsDeleteToTheEncodedLevelAndSurfacesTheRefusal() async throws {
        let session = MockSession()
        session.responseBody = #"{"removed":true}"#
        let client = try AccessClient(
            baseURL: XCTUnwrap(URL(string: "https://gateway.example")),
            token: "omn_device_example",
            session: session
        )
        try await client.deleteLevel(id: "level research")
        let sent = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(sent.httpMethod, "DELETE")
        XCTAssertEqual(sent.url?.absoluteString, "https://gateway.example/admin/access/levels/level%20research")
        XCTAssertEqual(sent.value(forHTTPHeaderField: "Authorization"), "Bearer omn_device_example")
        XCTAssertNil(sent.httpBody)

        session.status = 409
        session.responseBody = #"{"error":"level-in-use"}"#
        do {
            try await client.deleteLevel(id: "level-research")
            XCTFail("A level in use must not read as deleted")
        } catch {
            XCTAssertEqual(accessLevelMutationCode(error), "level-in-use")
        }
    }
}
