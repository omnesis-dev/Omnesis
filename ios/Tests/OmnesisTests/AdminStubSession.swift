// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis

/// A gateway that answers every request with the same status and body, and
/// keeps what it was asked.
final class AdminStubSession: URLSessionLike, @unchecked Sendable {
    static let base = URL(string: "https://gateway.example.org")!

    private(set) var requests: [URLRequest] = []
    private var status = 200
    private var body = "{}"

    func respond(status: Int = 200, _ body: String) {
        self.status = status
        self.body = body
    }

    /// The last request's body, decoded as JSON.
    var lastBody: Any? {
        requests.last?.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) }
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        requests.append(request)
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        return (Data(body.utf8), response)
    }
}
