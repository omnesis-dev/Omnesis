// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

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
        let (data, response) = try await session.data(for: authorizedRequest(path, accept: "*/*"))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { return Data() }
        return data
    }
}
