// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The marks the gateway serves for model providers and agents. Each is
/// validated before it reaches a renderer: a path this app did not build is
/// refused, and so is an answer that is not the image type it asked for.
extension AdminClient {
    /// Fetch a validated SVG from the paired gateway cache.
    public func modelProviderLogo(providerId: String) async throws -> Data {
        guard providerId.range(of: "^[a-z0-9][a-z0-9-]*$", options: .regularExpression) != nil else {
            throw GatewayClient.Error.invalidURL
        }
        let (data, response) = try await dispatch(
            method: "GET",
            path: "/model-logos/\(percentEncode(providerId)).svg",
            body: nil
        )
        guard response.value(forHTTPHeaderField: "Content-Type")?.lowercased().hasPrefix("image/svg+xml") == true else {
            throw GatewayClient.Error.invalidResponse
        }
        return data
    }

    /// One of the agent logos the portal serves (`AgentBrandMark.portalImage`):
    /// an SVG or a PNG, refused when the gateway answers anything else.
    public func agentLogo(path: String) async throws -> Data {
        guard path.range(of: "^portal/img/agents/[a-z0-9-]+\\.(svg|png)$", options: .regularExpression) != nil else {
            throw GatewayClient.Error.invalidURL
        }
        let (data, response) = try await dispatch(method: "GET", path: "/\(path)", body: nil)
        let type = response.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
        guard type.hasPrefix("image/svg+xml") || type.hasPrefix("image/png") else {
            throw GatewayClient.Error.invalidResponse
        }
        return data
    }
}
