// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// In-place resync must freshly confirm support. A legacy wipe is a separate, explicit operation.
final class AdminClientResyncTests: XCTestCase {
    private final class MockSession: URLSessionLike, @unchecked Sendable {
        var requests: [URLRequest] = []
        var failingPathSuffix: String?
        var modes = #","resyncModes":["in-place","from-scratch"]"#
        var listedId = "gmail:maya.reeves@example.org"

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            requests.append(request)
            let failed = failingPathSuffix.map { request.url?.path.hasSuffix($0) == true } ?? false
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: failed ? 500 : 200,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            if request.url?.path == "/admin/sources" {
                let body = """
                {"items":[{"id":"\(listedId)","type":"gmail","accountId":"maya.reeves@example.org",
                "deviceId":"dev_1","config":{},"enabled":true,"createdAt":0,"updatedAt":0\(modes)}],
                "pageInfo":{"hasMore":false,"limit":1}}
                """
                return (Data(body.utf8), response)
            }
            return (Data(#"{"ok":true,"deleted":3}"#.utf8), response)
        }
    }

    private let sourceId = "gmail:maya.reeves@example.org"

    private func client(_ session: MockSession) -> AdminClient {
        AdminClient(baseURL: URL(string: "http://gateway.example.org:7600")!, token: "omn_example", session: session)
    }

    private func paths(_ session: MockSession) -> [String] {
        session.requests.map { $0.url?.path ?? "" }
    }

    func testOpenEditorCannotResyncAfterAGatewayLosesInPlaceSupport() async throws {
        for modes in ["", #","resyncModes":[]"#, #","resyncModes":["from-scratch"]"#] {
            let session = MockSession()
            let admin = client(session)
            let before = try await admin.listSources()
            XCTAssertTrue(before.first?.resyncModes?.contains("in-place") == true)
            session.modes = modes
            do {
                try await admin.resyncSource(sourceId: sourceId, mode: .inPlace)
                XCTFail("Never send an in-place request to a gateway that may delete the source data")
            } catch {
                XCTAssertEqual(error as? SourceResyncError, .notOffered)
            }
            XCTAssertEqual(session.requests.map(\.httpMethod), ["GET", "GET"])
        }
    }

    func testMissingSourceAndFailedRefreshSendNoResync() async {
        for missing in [true, false] {
            let session = MockSession()
            if missing { session.listedId = "other" } else { session.failingPathSuffix = "/admin/sources" }
            do {
                try await client(session).resyncSource(sourceId: sourceId, mode: .inPlace)
                XCTFail("Expected fresh confirmation of this source's modes")
            } catch {
                XCTAssertEqual(paths(session), ["/admin/sources"])
            }
        }
    }

    func testResyncSourcePostsTheModeToTheResyncRoute() async throws {
        for mode in SourceResyncMode.allCases {
            let session = MockSession()
            try await client(session).resyncSource(sourceId: sourceId, mode: mode)
            XCTAssertEqual(session.requests.count, mode == .inPlace ? 2 : 1)
            let request = try XCTUnwrap(session.requests.last)
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.path, "/admin/sources/\(sourceId)/resync")
            let body = try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: String]
            XCTAssertEqual(body, ["mode": mode.rawValue])
        }
    }

    func testInPlaceChecksThisSourceWithoutCachingBeforePosting() async throws {
        let session = MockSession()
        try await client(session).runResync([.resync(.inPlace)], sourceId: sourceId)
        XCTAssertEqual(paths(session), ["/admin/sources", "/admin/sources/\(sourceId)/resync"])
        let check = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(check.httpMethod, "GET")
        XCTAssertEqual(check.cachePolicy, .reloadIgnoringLocalAndRemoteCacheData)
        XCTAssertEqual(check.value(forHTTPHeaderField: "Cache-Control"), "no-cache, no-store")
    }

    func testStepsForAnOlderGatewayDeleteThenSync() async throws {
        let session = MockSession()
        try await client(session).runResync([.deleteAll, .sync], sourceId: sourceId)
        XCTAssertEqual(paths(session), ["/documents/delete-all/source/\(sourceId)", "/admin/sources/\(sourceId)/sync"])
    }

    func testAFailedDeleteSendsNoSync() async {
        let session = MockSession()
        session.failingPathSuffix = sourceId
        do {
            try await client(session).runResync([.deleteAll, .sync], sourceId: sourceId)
            XCTFail("a failed delete must stop the resync")
        } catch {
            XCTAssertEqual(paths(session), ["/documents/delete-all/source/\(sourceId)"])
        }
    }
}
