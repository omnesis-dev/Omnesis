// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The switch that lets AI services outside the library's computer receive information.
final class OutsideAIServicesTests: XCTestCase {
    private final class MockSession: URLSessionLike, @unchecked Sendable {
        var requests: [URLRequest] = []

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            requests.append(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
            return (Data(#"{"ok":true}"#.utf8), response)
        }
    }

    private func overview(
        _ assignment: ResolvedAssignment, url: String = "https://api.example.com/v1", configured: Bool = true
    )
        -> ModelsOverview {
        ModelsOverview(
            assignmentDisplays: ["agent": ModelDisplay(
                providerId: "example", providerLabel: "Example Provider", modelName: "m", available: true, configured: configured
            )],
            capabilities: [],
            inference: InferenceOverview(
                backends: ["studio": BackendStatus(
                    type: "http", status: "ok", url: url, models: [], modelRoles: [:], hasApiKey: false
                )],
                assignments: ["agent": assignment]
            ),
            catalog: [],
            installed: []
        )
    }

    func testOnlyWorkGivenToAnotherComputerCounts() {
        func backend(onHost: Bool? = nil, available: Bool = true) -> ResolvedAssignment {
            ResolvedAssignment(kind: "http", available: available, backendKey: "studio", onHost: onHost)
        }
        XCTAssertTrue(overview(backend()).usesOutsideServices)
        XCTAssertTrue(overview(ResolvedAssignment(kind: "codex")).usesOutsideServices)
        XCTAssertTrue(overview(backend(available: false)).usesOutsideServices, "an unavailable service is still chosen")
        XCTAssertFalse(overview(backend(), url: "http://127.0.0.1:9000/v1").usesOutsideServices)
        XCTAssertFalse(overview(backend(onHost: true)).usesOutsideServices)
        XCTAssertTrue(overview(backend(onHost: false), url: "http://127.0.0.1:9000").usesOutsideServices, "what the gateway says wins")
        XCTAssertFalse(overview(ResolvedAssignment(kind: "local")).usesOutsideServices)
        XCTAssertFalse(overview(backend(), configured: false).usesOutsideServices)
    }

    func testAChangeIsOneSettingAndNothingElse() async throws {
        let session = MockSession()
        let client = try AdminClient(baseURL: XCTUnwrap(URL(string: "http://gateway.example.com:7600")), token: "omn_t", session: session)
        try await client.setOutsideAIServices(allowed: true)
        try await client.setOutsideAIServices(allowed: false)
        XCTAssertEqual(session.requests.map(\.httpMethod), ["PATCH", "PATCH"])
        XCTAssertEqual(session.requests.compactMap(\.url?.path), ["/admin/config", "/admin/config"])
        XCTAssertEqual(session.requests.compactMap { $0.httpBody.flatMap { String(bytes: $0, encoding: .utf8) } }, [
            #"{"inference":{"allowRemoteInference":true}}"#,
            #"{"inference":{"allowRemoteInference":false}}"#,
        ])
    }

    func testAGatewayThatDoesNotReportTheSettingSaysNothing() throws {
        let decode = { try JSONDecoder().decode(InferenceOverview.self, from: Data(($0 as String).utf8)).allowRemoteInference }
        XCTAssertNil(try decode(#"{"backends":{},"assignments":{}}"#))
        XCTAssertEqual(try decode(#"{"backends":{},"assignments":{},"allowRemoteInference":false}"#), false)
    }
}
