// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Request/response access to a gateway session whose route can repair itself.
///
/// A routed session reaches the gateway through a loopback endpoint in this process, and iOS can
/// close that endpoint's socket while the app is suspended. The first request after a background
/// wake (a HealthKit delivery, a background refresh, a notification) is then refused on the device
/// itself before any byte of it is sent. Such a refusal repairs the endpoint and sends the request
/// once more; any other failure, and a refusal on a session without a route, is returned as is.
public struct RouteHealingSession: Sendable {
    let session: URLSession

    public func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        try await Self.data(for: request, on: session)
    }

    static func data(for request: URLRequest, on session: URLSession) async throws -> (Data, URLResponse) {
        do {
            return try await session.data(for: request)
        } catch let error as URLError where error.code == .cannotConnectToHost {
            // A refused connection carried none of the request, so sending it again cannot repeat it.
            guard let routing = session.delegate as? any GatewaySocketRouting,
                  await routing.verifyRouting() else { throw error }
            return try await session.data(for: request)
        }
    }
}
