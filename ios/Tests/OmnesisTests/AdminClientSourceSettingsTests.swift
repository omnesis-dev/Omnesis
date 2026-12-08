// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The requests that read and change a source's settings.
final class AdminClientSourceSettingsTests: XCTestCase {
    private final class MockSession: URLSessionLike, @unchecked Sendable {
        var requests: [URLRequest] = []
        let body: Data

        init(body: Data) {
            self.body = body
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            requests.append(request)
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            return (body, response)
        }
    }

    private func client(_ session: MockSession) -> AdminClient {
        AdminClient(baseURL: URL(string: "http://gateway.example.org:7600")!, token: "omn_example", session: session)
    }

    func testReadsTheSettingsRoute() async throws {
        let session = MockSession(body: Data(SourceSettingsTests.viewJSON.utf8))
        let settings = try await client(session).sourceSettings(sourceId: "notes-synth:main")
        XCTAssertEqual(settings.revision, "r1")
        XCTAssertEqual(session.requests.first?.httpMethod, "GET")
        XCTAssertEqual(session.requests.first?.url?.path, "/admin/sources/notes-synth:main/settings")
    }

    func testPatchesOneScopesChange() async throws {
        let json = #"{"settings": \#(SourceSettingsTests.viewJSON), "resyncSuggested": [], "resyncStarted": true}"#
        let session = MockSession(body: Data(json.utf8))
        let change = SourceSettingsChange(
            revision: "r1",
            deviceId: "dev-a",
            set: ["cache": .string("~/c")],
            unset: ["other"],
            resync: true
        )
        let result = try await client(session).changeSourceSettings(sourceId: "notes-synth:main", change: change)
        XCTAssertTrue(result.resyncStarted)
        let request = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(request.httpMethod, "PATCH")
        XCTAssertEqual(request.url?.path, "/admin/sources/notes-synth:main/settings")
        let body = try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any]
        XCTAssertEqual(body?["revision"] as? String, "r1")
        XCTAssertEqual(body?["deviceId"] as? String, "dev-a")
        XCTAssertEqual(body?["set"] as? [String: String], ["cache": "~/c"])
        XCTAssertEqual(body?["unset"] as? [String], ["other"])
        XCTAssertEqual(body?["resync"] as? Bool, true)
    }
}
