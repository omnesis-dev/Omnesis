// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Which addresses an agent accepts by their certificate and by the network they answer on.
final class AgentConnectCertificateTests: XCTestCase {
    private typealias Resource = AccessOAuthAddresses.Resource

    private let own = "https://omnesis.example.com/mcp"
    private let relayAddress = "https://g-fictional.relay.example.test/mcp"
    private let tailscaleName = "https://gateway.tail-fictional.ts.net:7600/mcp"
    private let homeAddress = "https://192.0.2.20:7600/mcp"

    private func guide(
        _ resources: [Resource],
        certificate: String = "mkcert",
        thisComputer: AccessOAuthAddresses.ThisComputer? = nil,
        home: [Resource]? = nil,
        relay: AgentRelayAddress = .init()
    )
        -> AgentConnectGuide {
        .init(
            oauth: .init(
                resource: resources[0].resource,
                loopbackOnly: false,
                resources: resources,
                tlsFingerprintSha256: "AA:BB",
                certificate: .init(kind: certificate, trustFile: "/home/maya/rootCA.pem"),
                thisComputer: thisComputer,
                homeNetwork: home.map { .init(allowed: true, resources: $0) }
            ),
            relay: relay
        )
    }

    private func setup(
        _ id: String,
        _ guide: AgentConnectGuide,
        at location: AgentLocation,
        on resource: String? = nil
    ) throws
        -> AgentSetup {
        let address = try XCTUnwrap(
            resource.map { wanted in guide.addresses(at: location).first { $0.resource == wanted } }
                ?? guide.initialAddress(at: location)
        )
        return try XCTUnwrap(guide.setups(at: location, address: address).first { $0.id == id })
    }

    /// The gateway's own certificate, which no public authority issued.
    private func ownCertificate(_ resource: String, named: Bool? = nil, tailnet: Bool? = nil) -> Resource {
        .init(
            resource: resource,
            servedByGateway: true,
            direct: true,
            publiclyTrusted: false,
            namesAddress: named,
            pairsOnTailnetOnly: tailnet
        )
    }

    // MARK: Decoding

    func testAnOlderGatewayLeavesTheNewFactsOut() throws {
        let bare = #"{"resource":"https://a.example/mcp","resources":[{"resource":"https://a.example/mcp"}],"thisComputer":{"state":"off"}}"#
        let old = try JSONDecoder().decode(AccessOAuthAddresses.self, from: Data(bare.utf8))
        XCTAssertNil(old.resources?.first?.namesAddress)
        XCTAssertNil(old.resources?.first?.pairsOnTailnetOnly)
        XCTAssertNil(old.thisComputer?.namesAddress)
        XCTAssertEqual(old.authorized.map(AgentHarnessAddress.init).map(\.namesAddress), [true])

        let full = """
        {"resource":"https://a.example/mcp",
         "resources":[{"resource":"https://a.example/mcp","namesAddress":false,"pairsOnTailnetOnly":true}],
         "thisComputer":{"state":"off","gatewayUrl":"https://localhost:7600","namesAddress":false}}
        """
        let new = try JSONDecoder().decode(AccessOAuthAddresses.self, from: Data(full.utf8))
        XCTAssertEqual(new.resources?.first?.namesAddress, false)
        XCTAssertEqual(new.resources?.first?.pairsOnTailnetOnly, true)
        XCTAssertEqual(new.thisComputer?.namesAddress, false)
    }

    func testAnOlderGatewaysAddressesBlockNothingAndNeedNothing() throws {
        let reply = #"{"resource":"https://a.example/mcp","tlsFingerprintSha256":"AA:BB","#
            + #""resources":[{"resource":"https://a.example/mcp","servedByGateway":true,"direct":true}],"#
            + #""thisComputer":{"state":"off","gatewayUrl":"https://localhost:7600"}}"#
        let old = try AgentConnectGuide(oauth: JSONDecoder().decode(AccessOAuthAddresses.self, from: Data(reply.utf8)))
        for id in ["claude-code", "codex", "antigravity", "openclaw", "hermes"] {
            let away = try setup(id, old, at: .away)
            XCTAssertNil(away.block, id)
            XCTAssertNil(away.tailscale, id)
            XCTAssertFalse(away.commands.isEmpty, id)
        }
        XCTAssertNil(try setup("hermes", old, at: .machine).block)
        XCTAssertEqual(
            try setup("hermes", old, at: .away).commands.last?.value,
            "omnesis connect hermes --gateway-url https://a.example --trust-fingerprint sha256:AA:BB"
        )
    }

    // MARK: Trusted certificates

    func testAntigravityNeedsATrustedCertificateAndGetsNoTrustStep() throws {
        for kind in ["mkcert", "self-signed"] {
            let served = guide([ownCertificate(own)], certificate: kind, home: [ownCertificate(homeAddress)])
            let away = try setup("antigravity", served, at: .away)
            XCTAssertEqual(away.block, .certificate(selfSigned: kind == "self-signed"))
            XCTAssertNil(away.trust)
            XCTAssertTrue(away.commands.isEmpty)
            XCTAssertEqual(
                try setup("antigravity", served, at: .home).block,
                .homeCertificate(kind == "self-signed" ? .selfSigned : .unknownAuthority, machineIsPlain: false)
            )
        }
        XCTAssertNil(try setup("antigravity", guide([.init(resource: own, publiclyTrusted: true)]), at: .away).block)
        XCTAssertNil(try setup("antigravity", guide([.init(resource: own)]), at: .away).block)
    }

    func testTrustingACertificateHelpsOnlyWhereItNamesTheAddress() throws {
        for (id, variable) in [("claude-code", "NODE_EXTRA_CA_CERTS"), ("codex", "SSL_CERT_FILE")] {
            XCTAssertEqual(try setup(id, guide([ownCertificate(own)]), at: .away).trust?.variable, variable)
            XCTAssertEqual(try setup(id, guide([ownCertificate(own, named: true)]), at: .away).trust?.variable, variable)
            let unnamed = try setup(id, guide([ownCertificate(own, named: false)]), at: .away)
            XCTAssertNil(unnamed.trust)
            XCTAssertEqual(unnamed.block, .certificate(selfSigned: false))
        }
        let home = guide([.init(resource: own)], home: [ownCertificate(homeAddress, named: false)])
        let claude = try setup("claude-code", home, at: .home)
        XCTAssertEqual(claude.block, .homeCertificate(.unknownAuthority, machineIsPlain: false))
        XCTAssertEqual(claude.block?.text(name: "Claude Code").detail, """
        It accepts only a certificate that an authority it knows issued for the address it connects to, and this gateway \
        has none for its home addresses.
        """)
    }

    // MARK: Addresses the certificate does not name

    func testAnIntegrationIsBlockedWhereTheCertificateDoesNotNameTheAddress() throws {
        let unnamed = guide([ownCertificate("https://203.0.113.9:7600/mcp", named: false)])
        for id in ["openclaw", "hermes"] {
            let setup = try setup(id, unnamed, at: .away)
            XCTAssertEqual(setup.block, .unnamed(host: "203.0.113.9", remedy: .certificate))
            XCTAssertTrue(setup.commands.isEmpty)
        }
        let text = AgentBlock.unnamed(host: "203.0.113.9", remedy: .certificate).text(name: "Hermes")
        XCTAssertEqual(text, .init(
            title: "Hermes refuses to connect to this address.",
            detail: "The gateway's certificate doesn't name 203.0.113.9.",
            remedy: "Give the gateway a certificate that names this address.",
            fix: .connectivity
        ))
        XCTAssertEqual(
            AgentBlock.unnamed(host: "a.example", remedy: .elsewhere).text(name: "Hermes").remedy,
            "Choose Somewhere else to use an address the certificate names."
        )
        XCTAssertEqual(
            AgentBlock.unnamed(host: "a.example", remedy: .pickAnother).text(name: "Hermes").remedy,
            AgentConnectCopy.pickAnother
        )
    }

    func testAnotherAddressIsSuggestedOnlyWhereItsCertificateNamesIt() throws {
        let other = "https://192.0.2.21:7600/mcp"
        func remedy(_ resources: [Resource], home: [Resource], relay: AgentRelayAddress = .init()) throws -> UnnamedAddressRemedy? {
            let block = try setup("hermes", guide(resources, home: home, relay: relay), at: .home, on: homeAddress).block
            guard case .unnamed(_, let remedy) = block else { return nil }
            return remedy
        }
        let unnamed = ownCertificate(homeAddress, named: false)
        XCTAssertEqual(try remedy([.init(resource: own)], home: [unnamed, ownCertificate(other)]), .pickAnother)
        XCTAssertEqual(try remedy([.init(resource: own)], home: [unnamed, ownCertificate(other, named: false)]), .elsewhere)
        XCTAssertEqual(try remedy([ownCertificate(own, named: false)], home: [unnamed]), .certificate)
        // An Omnesis address that is down is no way out.
        let relay = [Resource(resource: relayAddress)]
        XCTAssertEqual(try remedy(relay, home: [unnamed], relay: .init(state: .disconnected, url: relayAddress)), .certificate)
        XCTAssertEqual(try remedy(relay, home: [unnamed], relay: .init(state: .ready, url: relayAddress)), .elsewhere)
    }

    func testAddressesTheCertificateDoesNotNameComeLast() throws {
        let proxy = Resource(resource: own, servedByGateway: false, direct: false)
        let mixed = guide([ownCertificate(tailscaleName, named: false), proxy])
        let address = try XCTUnwrap(mixed.initialAddress(at: .away))
        XCTAssertEqual(mixed.harnessAddresses(at: .away, address: address).map(\.gatewayUrl), ["https://omnesis.example.com"])
        XCTAssertNil(try setup("hermes", mixed, at: .away).block)

        // With none it names, they are all still listed, the gateway's own listener first.
        let none = guide([Resource(resource: own, namesAddress: false), ownCertificate(tailscaleName, named: false)])
        XCTAssertEqual(
            none.harnessAddresses(at: .away, address: address).map(\.gatewayUrl),
            ["https://gateway.tail-fictional.ts.net:7600", "https://omnesis.example.com"]
        )
    }

    func testAnAddressThatIsDownIsSaidBeforeItsCertificate() throws {
        let down = guide(
            [ownCertificate(relayAddress, named: false, tailnet: true)],
            relay: .init(state: .disconnected, url: relayAddress)
        )
        let hermes = try setup("hermes", down, at: .away)
        XCTAssertEqual(hermes.block, .relay(.disconnected, another: false))
        XCTAssertNil(hermes.tailscale)
    }

    // MARK: Tailscale

    private func onTailscale(_ host: String, _ resource: String? = nil, tailnet: Bool = true) -> Resource {
        .init(
            resource: resource ?? tailscaleName,
            servedByGateway: true,
            direct: true,
            publiclyTrusted: true,
            tailscaleHost: host,
            pairsOnTailnetOnly: tailnet
        )
    }

    func testAnAgentOnTheTailscaleNetworkIsToldToConnectIt() throws {
        let guide = guide([onTailscale("private")])
        XCTAssertEqual(try setup("codex", guide, at: .away).tailscale, """
        Connect Tailscale on the computer that runs Codex first: this address answers only on your Tailscale network.
        """)
        XCTAssertEqual(try setup("hermes", guide, at: .away).tailscale, """
        Connect Tailscale on the computer that runs Hermes first: this address pairs a machine only on your Tailscale network.
        """)
        XCTAssertNil(try setup("codex", guide, at: .away).block)
        // An agent that connects from its maker's servers cannot join it.
        let chatGPT = try setup("chatgpt", guide, at: .away)
        XCTAssertEqual(chatGPT.block, .tailnet(.off, another: false))
        XCTAssertNil(chatGPT.tailscale)
    }

    func testAPublishedTailscaleAddressStillPairsOnTheNetworkOnly() throws {
        let guide = guide([onTailscale("public")])
        XCTAssertNil(try setup("codex", guide, at: .away).tailscale)
        XCTAssertNotNil(try setup("hermes", guide, at: .away).tailscale)
        XCTAssertNil(try setup("hermes", self.guide([onTailscale("private", tailnet: false)]), at: .away).tailscale)
        XCTAssertNil(try setup("chatgpt", self.guide([onTailscale("public", "https://gateway.tail-fictional.ts.net/mcp")]), at: .away)
            .tailscale)
    }

    func testATailscaleAddressAmongSeveralIsAChoice() throws {
        let published = "https://gateway.tail-fictional.ts.net/mcp"
        let guide = guide([onTailscale("private"), onTailscale("public", published)])
        XCTAssertTrue(guide.awaySelectable)
        XCTAssertEqual(guide.addresses(at: .away).map(\.kind), [.tailnet(.off), .published])
        XCTAssertEqual(guide.initialAddress(at: .away)?.resource, published)
        // One port is already on the Internet, so a hosted agent picks it rather than publishing the other.
        let chatGPT = try setup("chatgpt", guide, at: .away, on: tailscaleName)
        XCTAssertEqual(chatGPT.block, .tailnet(.off, another: true))
        XCTAssertEqual(chatGPT.block?.text(name: "ChatGPT").remedy, AgentConnectCopy.pickAnother)
        XCTAssertNil(chatGPT.block?.text(name: "ChatGPT").fix)
        // Without a Tailscale address, the relay or the device there is one lead address.
        XCTAssertFalse(self.guide([.init(resource: own), .init(resource: homeAddress)]).awaySelectable)
        XCTAssertFalse(self.guide([onTailscale("private")]).awaySelectable)
    }

    // MARK: The gateway's own computer

    private func machine(_ resources: [Resource], state: String = "port-in-use", url: String, named: Bool? = nil) -> AgentConnectGuide {
        guide(resources, thisComputer: .init(state: state, port: 7601, gatewayUrl: url, namesAddress: named))
    }

    func testTheStandInForThisComputersAddressIsJudgedByWhatItPresents() throws {
        // A Tailscale name with a trusted certificate: no trust step, and this computer reaches it as it is.
        let listed = machine([onTailscale("private")], url: agentGatewayUrl(tailscaleName))
        let codex = try setup("codex", listed, at: .machine)
        XCTAssertNil(codex.block)
        XCTAssertNil(codex.trust)
        XCTAssertNil(codex.tailscale)
        XCTAssertNil(try setup("hermes", listed, at: .machine).tailscale)

        // Another address that needs the network says so, to an agent that pairs and to one that only connects.
        let ip = "https://100.64.0.7:7600"
        let needs = machine([.init(resource: "\(ip)/mcp", publiclyTrusted: true, pairsOnTailnetOnly: true)], url: ip)
        XCTAssertNotNil(try setup("codex", needs, at: .machine).tailscale)
        XCTAssertNotNil(try setup("hermes", needs, at: .machine).tailscale)
        let address = try XCTUnwrap(needs.initialAddress(at: .machine))
        XCTAssertEqual(needs.harnessAddresses(at: .machine, address: address).map(\.servedByGateway), [false])
    }

    func testALoopbackNameMissingFromTheCertificateBlocks() throws {
        let unnamed = machine([.init(resource: own)], url: "https://localhost:7600", named: false)
        XCTAssertEqual(try setup("openclaw", unnamed, at: .machine).block, .unnamed(host: "localhost", remedy: .elsewhere))
        XCTAssertEqual(try setup("claude-code", unnamed, at: .machine).block, .certificate(selfSigned: false))
        let named = machine([.init(resource: own)], url: "https://localhost:7600")
        XCTAssertNil(try setup("openclaw", named, at: .machine).block)
        XCTAssertNotNil(try setup("claude-code", named, at: .machine).trust)
    }

    /// The plain address needs neither a certificate nor Tailscale, whatever the machine pairs at.
    func testThePlainAddressNeedsNothing() throws {
        let ip = "https://100.64.0.7:7600"
        let plain = guide(
            [.init(resource: "\(ip)/mcp", publiclyTrusted: false, pairsOnTailnetOnly: true)],
            thisComputer: .init(state: "listening", resource: "http://localhost:7601/mcp", port: 7601, gatewayUrl: ip)
        )
        let antigravity = try setup("antigravity", plain, at: .machine)
        XCTAssertNil(antigravity.block)
        XCTAssertNil(antigravity.tailscale)
        XCTAssertNotNil(try setup("hermes", plain, at: .machine).tailscale)
    }

    func testAPortInUseMentionsACertificateStepOnlyWhereOneIsNeeded() {
        let loopback = machine([.init(resource: own)], url: "https://localhost:7600")
        XCTAssertEqual(loopback.machineProblem, .portInUse("7601", needsTrust: true))
        let trusted = machine([onTailscale("private")], url: agentGatewayUrl(tailscaleName))
        XCTAssertEqual(trusted.machineProblem, .portInUse("7601", needsTrust: false))
        let nowhere = guide([.init(resource: own)], thisComputer: .init(state: "port-in-use", port: 7601))
        XCTAssertEqual(nowhere.machineProblem, .portInUse("7601", needsTrust: false))

        let step = "Until then this address needs a certificate step that not every agent supports."
        XCTAssertTrue(AgentMachineProblem.portInUse("7601", needsTrust: true).message.hasSuffix("restart the gateway. " + step))
        XCTAssertTrue(AgentMachineProblem.portInUse("7601", needsTrust: false).message.hasSuffix("restart the gateway."))
    }

    /// At home the gateway's own computer is suggested only while its address there needs no certificate.
    func testAtHomeTheGatewaysComputerIsSuggestedOnlyWhereItNeedsNoCertificate() throws {
        func text(_ thisComputer: AccessOAuthAddresses.ThisComputer) throws -> AgentBlockText? {
            let home = guide([.init(resource: own)], thisComputer: thisComputer, home: [ownCertificate(homeAddress)])
            return try setup("codex", home, at: .home).block?.text(name: "Codex")
        }
        let plain = try text(.init(state: "listening", resource: "http://localhost:7601/mcp", port: 7601))
        XCTAssertEqual(
            plain?.remedy,
            "Run it on the gateway's computer instead, where it needs no certificate, or reach this gateway from away."
        )
        XCTAssertNil(plain?.fix)
        let away = try text(.init(state: "port-in-use", port: 7601, gatewayUrl: "https://localhost:7600"))
        XCTAssertEqual(away?.remedy, "Reach this gateway from away, through an address set up in Settings, Connectivity.")
        XCTAssertEqual(away?.fix, .connectivity)
    }
}
