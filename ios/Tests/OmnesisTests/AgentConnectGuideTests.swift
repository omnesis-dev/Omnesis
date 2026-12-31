// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Which address each agent is given, and what stands in the way of using it.
final class AgentConnectGuideTests: XCTestCase {
    private let own = "https://omnesis.example.com/mcp"
    private let relayAddress = "https://g-fictional.relay.example.test/mcp"

    private func oauth(
        _ resources: [AccessOAuthAddresses.Resource],
        certificate: AccessOAuthAddresses.Certificate? = nil,
        thisComputer: AccessOAuthAddresses.ThisComputer? = nil,
        home: AccessOAuthAddresses.HomeNetwork? = nil
    )
        -> AccessOAuthAddresses {
        .init(
            resource: resources[0].resource,
            loopbackOnly: false,
            resources: resources,
            tlsFingerprintSha256: "AA:BB",
            certificate: certificate,
            thisComputer: thisComputer,
            homeNetwork: home
        )
    }

    private func setup(
        _ id: String,
        _ guide: AgentConnectGuide,
        at location: AgentLocation,
        pairingCode: String? = nil
    ) throws
        -> AgentSetup {
        let address = try XCTUnwrap(guide.initialAddress(at: location))
        return try XCTUnwrap(guide.setups(at: location, address: address, pairingCode: pairingCode).first { $0.id == id })
    }

    func testTheOwnersPublishedAddressIsPickedBeforeTheOmnesisOne() {
        let guide = AgentConnectGuide(
            oauth: oauth([.init(resource: relayAddress), .init(resource: own)]),
            relay: .init(state: .ready, url: relayAddress)
        )
        XCTAssertEqual(guide.initialLocation, .away)
        XCTAssertEqual(guide.addresses(at: .away).map(\.kind), [.relay(.ready), .own])
        XCTAssertEqual(guide.initialAddress(at: .away)?.resource, own)
    }

    func testAnOmnesisAddressThatIsDownBlocksEveryAgentOnIt() throws {
        let guide = AgentConnectGuide(oauth: oauth([.init(resource: relayAddress)]), relay: .init(state: .disconnected, url: relayAddress))
        let codex = try setup("codex", guide, at: .away)
        XCTAssertEqual(codex.block, .relay(.disconnected, another: false))
        XCTAssertTrue(codex.commands.isEmpty)
    }

    func testChatGPTNeedsTheStandardPort() throws {
        let guide = AgentConnectGuide(oauth: oauth([.init(resource: "https://omnesis.example.com:8443/mcp")]))
        XCTAssertEqual(try setup("chatgpt", guide, at: .away).block, .port(8443, another: false))
        XCTAssertNil(try setup("claude-apps", guide, at: .away).block)
    }

    func testHostedAgentsCannotUseAPrivateAddress() throws {
        let guide = AgentConnectGuide(oauth: oauth([.init(resource: "https://169.254.10.20:7600/mcp")]))
        XCTAssertEqual(try setup("chatgpt", guide, at: .away).block, .privateAddress(another: false))
        XCTAssertNil(try setup("codex", guide, at: .away).block)
    }

    func testAtHomeTheCertificateIsCarriedOver() throws {
        let home = AccessOAuthAddresses.Resource(
            resource: "https://192.0.2.20:7600/mcp", servedByGateway: true, direct: true, publiclyTrusted: false
        )
        func guide(_ kind: String) -> AgentConnectGuide {
            .init(oauth: oauth(
                [.init(resource: own)],
                certificate: .init(kind: kind, trustFile: "/home/maya/rootCA.pem"),
                home: .init(allowed: true, resources: [home])
            ))
        }
        let claude = try setup("claude-code", guide("mkcert"), at: .home)
        XCTAssertEqual(claude.trust?.command, "export NODE_EXTRA_CA_CERTS=\"$HOME/omnesis-gateway-ca.pem\"")
        XCTAssertEqual(claude.trust?.isAuthority, true)
        XCTAssertEqual(
            try setup("claude-code", guide("self-signed"), at: .home).block,
            .homeCertificate(.selfSigned, machineIsPlain: false)
        )
        XCTAssertEqual(try setup("codex", guide("mkcert"), at: .home).block, .homeCertificate(.replacesAuthorities, machineIsPlain: false))
        let listed = guide("mkcert").setups(at: .home, address: .init(resource: home.resource, kind: .network)).map(\.id)
        XCTAssertFalse(listed.contains("chatgpt"))
    }

    func testThisComputerUsesItsPlainAddress() throws {
        let guide = AgentConnectGuide(oauth: oauth(
            [.init(resource: own)],
            thisComputer: .init(state: "listening", resource: "http://localhost:7601/mcp", gatewayUrl: "https://localhost:7600")
        ))
        let codex = try setup("codex", guide, at: .machine)
        XCTAssertNil(codex.trust)
        XCTAssertEqual(
            codex.commands.first?.value,
            "codex mcp add omnesis --url http://localhost:7601/mcp --oauth-resource http://localhost:7601/mcp"
        )
    }

    func testAGatewayThatNamesNoLocationIsToldFromOneThatListensOnItsOwnComputer() {
        XCTAssertTrue(AgentConnectGuide(oauth: oauth([.init(resource: own)])).predatesLocations)
        let current = oauth([.init(resource: own)], thisComputer: .init(state: "off"))
        XCTAssertFalse(AgentConnectGuide(oauth: current).predatesLocations)
    }

    func testAnIntegrationsCommandCarriesTheCodeAndTheFingerprint() throws {
        let guide = AgentConnectGuide(oauth: oauth([.init(resource: own, servedByGateway: true, direct: true)]))
        let hermes = try setup("hermes", guide, at: .away, pairingCode: "FICTION-2486")
        XCTAssertTrue(hermes.pairs)
        XCTAssertEqual(
            hermes.commands.last?.value,
            "omnesis connect hermes --gateway-url https://omnesis.example.com --code FICTION-2486 --trust-fingerprint sha256:AA:BB"
        )
    }

    func testAnAddressIsQuotedBeforeItReachesAShell() {
        XCTAssertEqual(agentShellQuoted("https://omnesis.example.com/mcp"), "https://omnesis.example.com/mcp")
        XCTAssertEqual(agentShellQuoted("a'; rm b"), #"'a'\''; rm b'"#)
    }

    func testARequestOrAConnectionThatIsNewIsAnArrival() {
        func overview(_ principals: [String], requests: [String] = []) -> AccessOverview {
            .init(
                principals: principals.map { .init(id: $0, name: $0.capitalized, kind: "interactive", grants: [], revokedAt: nil) },
                sources: [],
                policyFamilies: [],
                pendingRequests: requests.map { .init(id: $0, clientName: "Codex", createdAt: 1, expiresAt: 2) }
            )
        }
        let opened = overview(["desk"], requests: ["old"])
        XCTAssertEqual(AgentArrival.since(opened, now: opened), .init())
        XCTAssertEqual(AgentArrival.since(opened, now: overview(["desk"], requests: ["new", "old"])).request?.id, "new")
        XCTAssertEqual(AgentArrival.since(opened, now: overview(["desk", "aurora"])).connection, "Aurora")
    }

    @available(iOS 17.0, macOS 14.0, *)
    @MainActor
    func testAGatewayWithoutAddressesStillTakesACode() {
        let model = AgentConnectModel(service: nil)
        model.apply(.init(principals: [], sources: [], policyFamilies: []))
        XCTAssertNotNil(model.overview)
        XCTAssertNil(model.guide)
        XCTAssertTrue(model.addresses.isEmpty)
    }
}
