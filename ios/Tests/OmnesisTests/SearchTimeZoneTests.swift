// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class SearchTimeZoneTests: XCTestCase {
    private final class Session: URLSessionLike, @unchecked Sendable {
        private let lock = NSLock()
        private var sent: URLRequest?
        var request: URLRequest? {
            lock.withLock { sent }
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            lock.withLock { sent = request }
            let url = try XCTUnwrap(request.url)
            let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (Data(#"{"results":[]}"#.utf8), response)
        }
    }

    func testASearchSendsTheDevicesTimeZone() async throws {
        let session = Session()
        let base = try XCTUnwrap(URL(string: "http://gateway.example.com:7600"))
        _ = try await SearchClient(baseURL: base, token: "t", session: session).search(text: "last week")
        let sent = try XCTUnwrap(session.request?.httpBody)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: sent) as? [String: Any])
        XCTAssertEqual(body["timeZone"] as? String, SearchClient.searchTimeZone(.current))
    }

    func testOnlyAZoneTheGatewayCanNameIsSent() throws {
        let tokyo = try XCTUnwrap(TimeZone(identifier: "Asia/Tokyo"))
        let greenwich = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        let offset = try XCTUnwrap(TimeZone(secondsFromGMT: 7200))
        XCTAssertEqual(SearchClient.searchTimeZone(tokyo), "Asia/Tokyo")
        XCTAssertEqual(SearchClient.searchTimeZone(greenwich), "GMT")
        XCTAssertNil(SearchClient.searchTimeZone(offset))
    }
}
