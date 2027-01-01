// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

extension DesktopAPI {
    /// The one place a request to the library is built: a path on the library's own origin, with the
    /// connection's token. Every request the app sends to its library starts here, so none can leave
    /// without its credentials or reach another host.
    func authorizedRequest(_ path: String, method: String = "GET", accept: String = "application/json") throws -> URLRequest {
        guard !path.hasPrefix("/"), !path.contains("://"),
              let url = URL(string: path, relativeTo: connection.url)?.absoluteURL,
              url.host == connection.url.host, url.port == connection.url.port, url.scheme == connection.url.scheme else {
            throw DesktopAPIError.message("Omnesis received an invalid request path.")
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(connection.token)", forHTTPHeaderField: "Authorization")
        request.setValue(accept, forHTTPHeaderField: "Accept")
        return request
    }

    /// Reads one file the library serves, such as an image under `portal/img/`, with credentials;
    /// empty when the library has no such file.
    func file(_ path: String) async throws -> Data {
        let (data, response) = try await transport.data(for: authorizedRequest(path, accept: "*/*"))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { return Data() }
        return data
    }
}

/// Sends requests to the library: reads on `reads`, whose connections stay open between requests,
/// and each change on a connection of its own.
///
/// The library closes a connection that has waited about five seconds unused. A request written to
/// one just as it closes fails before the library reads it. A change is never sent again after a
/// failure, because the library may have carried it out before its connection ended, so it never
/// goes on a kept connection: it gets a session of its own, with the same configuration and the same
/// answer to the library's certificate, and no connection to reuse.
struct DesktopLibrarySession: GatewayStreamingSessionProviding {
    /// The methods that only read, and may go on a kept connection.
    static let reading: Set<String> = ["GET", "HEAD"]

    let reads: URLSession

    var streamingSession: URLSession {
        reads
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        try await data(for: request, delegate: nil)
    }

    func data(for request: URLRequest, delegate: (any URLSessionTaskDelegate)?) async throws -> (Data, URLResponse) {
        guard !Self.reading.contains(request.httpMethod ?? "GET") else {
            return try await reads.data(for: request, delegate: delegate)
        }
        let change = URLSession(configuration: reads.configuration, delegate: reads.delegate, delegateQueue: nil)
        defer { change.finishTasksAndInvalidate() }
        return try await change.data(for: request, delegate: delegate)
    }
}
