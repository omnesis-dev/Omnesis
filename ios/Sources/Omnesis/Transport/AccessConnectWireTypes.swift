// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The `oauth` block of `GET /admin/access`: every address an agent can sign in at, and what each presents.
/// Unknown states and kinds stay plain strings, so a newer gateway's values never fail the read.
public struct AccessOAuthAddresses: Codable, Equatable, Sendable {
    /// One address, always ending in `/mcp`.
    public struct Resource: Codable, Equatable, Sendable {
        public let resource: String
        /// Whether this address presents the gateway's own certificate.
        public let servedByGateway: Bool?
        /// Whether it reaches the gateway's own listener with no proxy in front.
        public let direct: Bool?
        public let publiclyTrusted: Bool?
        public let certificatePending: Bool?
        /// `private` or `public` for the Tailscale address of the gateway's computer.
        public let tailscaleHost: String?
        /// Whether the certificate at this address names it. An agent refuses an address its certificate does not name.
        public let namesAddress: Bool?
        /// Whether another machine pairs here only from the owner's Tailscale network.
        public let pairsOnTailnetOnly: Bool?

        public init(
            resource: String,
            servedByGateway: Bool? = nil,
            direct: Bool? = nil,
            publiclyTrusted: Bool? = nil,
            certificatePending: Bool? = nil,
            tailscaleHost: String? = nil,
            namesAddress: Bool? = nil,
            pairsOnTailnetOnly: Bool? = nil
        ) {
            self.resource = resource
            self.servedByGateway = servedByGateway
            self.direct = direct
            self.publiclyTrusted = publiclyTrusted
            self.certificatePending = certificatePending
            self.tailscaleHost = tailscaleHost
            self.namesAddress = namesAddress
            self.pairsOnTailnetOnly = pairsOnTailnetOnly
        }
    }

    /// The gateway's own certificate: `mkcert`, `self-signed` or another kind, and the file that vouches for it.
    public struct Certificate: Codable, Equatable, Sendable {
        public let kind: String
        public let trustFile: String?

        public init(kind: String, trustFile: String?) {
            self.kind = kind
            self.trustFile = trustFile
        }
    }

    /// The plain address for agents on the gateway's own computer.
    public struct ThisComputer: Codable, Equatable, Sendable {
        public let state: String
        public let resource: String?
        public let port: Int?
        public let gatewayUrl: String?
        /// Whether the gateway's certificate names the host of `gatewayUrl`.
        public let namesAddress: Bool?

        public init(
            state: String,
            resource: String? = nil,
            port: Int? = nil,
            gatewayUrl: String? = nil,
            namesAddress: Bool? = nil
        ) {
            self.state = state
            self.resource = resource
            self.port = port
            self.gatewayUrl = gatewayUrl
            self.namesAddress = namesAddress
        }
    }

    /// The home network. Absent while the gateway listens on its own computer only.
    public struct HomeNetwork: Codable, Equatable, Sendable {
        public let allowed: Bool?
        public let resources: [Resource]?

        public init(allowed: Bool?, resources: [Resource]?) {
            self.allowed = allowed
            self.resources = resources
        }
    }

    public let resource: String
    public let loopbackOnly: Bool?
    public let resources: [Resource]?
    public let tlsFingerprintSha256: String?
    public let certificate: Certificate?
    public let thisComputer: ThisComputer?
    public let homeNetwork: HomeNetwork?

    public init(
        resource: String,
        loopbackOnly: Bool? = nil,
        resources: [Resource]? = nil,
        tlsFingerprintSha256: String? = nil,
        certificate: Certificate? = nil,
        thisComputer: ThisComputer? = nil,
        homeNetwork: HomeNetwork? = nil
    ) {
        self.resource = resource
        self.loopbackOnly = loopbackOnly
        self.resources = resources
        self.tlsFingerprintSha256 = tlsFingerprintSha256
        self.certificate = certificate
        self.thisComputer = thisComputer
        self.homeNetwork = homeNetwork
    }
}

/// What the connect guide reads of the gateway's own Tailscale device: `GET /admin/tailscale`.
public struct AgentTailscaleAddress: Decodable, Equatable, Sendable {
    public struct Public: Decodable, Equatable, Sendable {
        public let state: String?
    }

    public let connection: String?
    public let url: String?
    /// Whether the device's address also answers from the Internet.
    public let publicAccess: Public?

    enum CodingKeys: String, CodingKey {
        case connection, url
        case publicAccess = "public"
    }

    public init(connection: String?, url: String?, publicState: String?) {
        self.connection = connection
        self.url = url
        publicAccess = Public(state: publicState)
    }
}
