// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis

/// Answers a gateway's requests in order, or by route, and keeps what was asked.
final class GatewaySettingsSession: URLSessionLike, @unchecked Sendable {
    enum Reply {
        case json(String, status: Int = 200)
        case dropped
    }

    private(set) var requests: [URLRequest] = []
    /// By "METHOD /path". Several replies are given in turn; the last one stays.
    var replies: [String: [Reply]] = [:]

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        requests.append(request)
        let key = "\(request.httpMethod ?? "GET") \(request.url?.path() ?? "")"
        guard var queue = replies[key], let reply = queue.first, let url = request.url else {
            return try Self.response(#"{"error":"Not found"}"#, 404, request.url ?? URL(filePath: "/"))
        }
        if queue.count > 1 {
            queue.removeFirst()
            replies[key] = queue
        }
        switch reply {
        case .json(let body, let status): return try Self.response(body, status, url)
        case .dropped: throw URLError(.networkConnectionLost)
        }
    }

    private static func response(_ body: String, _ status: Int, _ url: URL) throws -> (Data, URLResponse) {
        guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil) else {
            throw URLError(.badServerResponse)
        }
        return (Data(body.utf8), response)
    }

    var client: AdminClient {
        get throws {
            guard let base = URL(string: "https://gateway.example.org") else { throw URLError(.badURL) }
            return AdminClient(baseURL: base, token: "omn_t", session: self)
        }
    }

    /// The last request as "METHOD /path {sorted body}".
    var last: String {
        guard let request = requests.last else { return "" }
        let route = "\(request.httpMethod ?? "") \(request.url?.path(percentEncoded: true) ?? "")"
        guard let body = request.httpBody, let value = try? JSONSerialization.jsonObject(with: body),
              let sorted = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
        else { return route }
        return "\(route) \(String(bytes: sorted, encoding: .utf8) ?? "")"
    }
}

/// Decodes what a gateway would send.
func gatewayValue<T: Decodable>(_ json: String, as _: T.Type = T.self) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}
