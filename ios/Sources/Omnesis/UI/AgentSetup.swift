// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// How each common agent adds this gateway, with the gateway's own values filled in. An agent that runs on a computer
// gets commands to copy there; one set up in an app or on a website gets a note about the address. Signing in is
// always the agent's own, so nothing here carries a credential but the one-time pairing code of an integration.

/// Text to copy to where the agent runs.
struct AgentCommand: Equatable, Identifiable {
    let title: String
    let value: String

    var id: String {
        value
    }
}

/// Why an agent cannot use the chosen address.
enum AgentBlock: Equatable {
    /// The Omnesis address cannot be used right now, by any agent.
    case relay(AgentRelayAddress.State, another: Bool)
    case tailnet(AgentTailscaleDevice.State, another: Bool)
    case privateAddress(another: Bool)
    case port(Int, another: Bool)
    case certificatePending
    /// The address presents a certificate the agent will not accept.
    case certificate(selfSigned: Bool)
    /// `machineIsPlain` when the gateway's own computer has an address that needs no certificate.
    case homeCertificate(HomeCertificateReason, machineIsPlain: Bool)
    /// The gateway's certificate does not name the address a managed integration would pair at.
    case unnamed(host: String, remedy: UnnamedAddressRemedy)
}

/// What to do about an address the certificate does not name.
enum UnnamedAddressRemedy: Equatable {
    case pickAnother
    /// An address away from home would do.
    case elsewhere
    case certificate
}

enum HomeCertificateReason: Equatable { case replacesAuthorities, selfSigned, unknownAuthority }

/// The setting that makes an agent accept the gateway's certificate, applied before its own commands.
struct AgentTrustStep: Equatable {
    let command: String
    let variable: String
    /// The name the certificate is saved under in the home folder of the agent's computer; nil when the file is
    /// already on the gateway's computer, where the agent runs.
    let savedAs: String?
    /// Whether the file is mkcert's authority, which vouches for more than this gateway.
    let isAuthority: Bool
}

struct AgentSetup: Equatable, Identifiable {
    struct Headless: Equatable {
        let note: String
        let command: String?
    }

    let id: String
    /// The product's own name, which is also the name its logo is found by.
    let name: String
    var commands: [AgentCommand] = []
    /// Whether the commands are ways to do the same thing, rather than steps.
    var alternatives = false
    var note: String?
    var headless: Headless?
    /// Whether its machine is paired as a device before it signs in.
    var pairs = false
    /// What an address that works means for an agent that connects over the Internet.
    var reach: String?
    /// What its computer needs before it reaches an address on the owner's Tailscale network.
    var tailscale: String?
    var trust: AgentTrustStep?
    var block: AgentBlock?
    let docs: URL
}

/// What decides whether an agent can use an address.
private struct AgentNeeds {
    var hosted = false
    var standardPortOnly = false
    /// Nil for an agent that asks before accepting a certificate it does not know.
    var trust: Trust?

    struct Trust {
        /// The setting that names a certificate file to trust; nil for an agent that has none.
        var variable: String?
        /// The certificate kinds its setting works for.
        var kinds: [String] = []
        /// Whether the setting may replace the authorities the agent already trusts, so that it is only offered on
        /// the gateway's own computer.
        var replacesAuthorities = false
    }
}

extension AgentConnectGuide {
    /// The agents the guide lists for one location, in the portal's order. Those connecting over the Internet are
    /// left out at home and on the gateway's computer, which they could never reach.
    func setups(
        at location: AgentLocation,
        address: AgentAddress,
        harness: AgentHarnessAddress? = nil,
        pairingCode: String? = nil
    )
        -> [AgentSetup] {
        let harness = harness ?? harnessAddresses(at: location, address: address).first
        return drafts(resource: address.resource, harness: harness, pairingCode: pairingCode)
            .filter { location == .away || !$0.needs.hosted }
            .filter { !$0.setup.pairs || harness != nil }
            .map { finished($0.setup, needs: $0.needs, location: location, address: address, harness: harness) }
    }

    private func finished(
        _ draft: AgentSetup,
        needs: AgentNeeds,
        location: AgentLocation,
        address: AgentAddress,
        harness: AgentHarnessAddress?
    )
        -> AgentSetup {
        var setup = draft
        setup.block = addressBlock(needs: needs, location: location, address: address)
        if setup.block == nil, setup.pairs, let harness, !harness.namesAddress {
            setup.block = .unnamed(
                host: agentHost(harness.gatewayUrl) ?? harness.gatewayUrl,
                remedy: unnamedRemedy(at: location, address: address)
            )
        }
        if setup.block == nil, let trust = needs.trust {
            switch certificate(trust, location: location, address: address) {
            case .accepted: break
            case .step(let step): setup.trust = step
            case .blocked(let block): setup.block = block
            }
        }
        if setup.block != nil {
            setup.commands = []
            setup.note = nil
            setup.headless = nil
        } else if needs.hosted {
            setup.reach = reach(setup.name, needs: needs, address: address)
        } else {
            setup.tailscale = tailscaleNeeded(setup, location: location, address: address, harness: harness)
        }
        return setup
    }

    private func unnamedRemedy(at location: AgentLocation, address: AgentAddress) -> UnnamedAddressRemedy {
        let others = addresses(at: location).filter { $0 != address }
        if others.contains(where: { namesAddress(at: location, address: $0) }) { return .pickAnother }
        return location != .away && awayPairs ? .elsewhere : .certificate
    }

    /// At an address only the owner's Tailscale network reaches, the agent's computer has to be on it. An agent that
    /// pairs its machine needs that wherever pairing does, even where MCP itself is public.
    private func tailscaleNeeded(
        _ setup: AgentSetup,
        location: AgentLocation,
        address: AgentAddress,
        harness: AgentHarnessAddress?
    )
        -> String? {
        let pairing = harness?.pairsOnTailnetOnly == true
        if setup.pairs { return pairing ? AgentConnectCopy.tailscaleToPair(setup.name) : nil }
        let needed = if location == .away {
            if case .tailnet = address.kind { true } else { false }
        } else {
            pairing && address.resource.hasPrefix("https:")
        }
        return needed ? AgentConnectCopy.tailscaleToConnect(setup.name) : nil
    }

    private func addressBlock(needs: AgentNeeds, location: AgentLocation, address: AgentAddress) -> AgentBlock? {
        guard location == .away else { return nil }
        let others = awaySelectable ? addresses(at: .away).filter { $0 != address } : []
        let another = needs.hosted
            ? others.contains { $0.servesHosted(standardPortOnly: needs.standardPortOnly) }
            : !others.isEmpty
        if case .relay(let state) = address.kind, state != .ready { return .relay(state, another: another) }
        guard needs.hosted else { return nil }
        if case .tailnet(let state) = address.kind { return .tailnet(state, another: another) }
        if address.kind == .network { return .privateAddress(another: another) }
        if needs.standardPortOnly, let port = agentCustomPort(address.resource) { return .port(port, another: another) }
        return nil
    }

    private func reach(_ name: String, needs: AgentNeeds, address: AgentAddress) -> String {
        guard address.kind == .own else { return AgentConnectCopy.reachable(name) }
        return needs.standardPortOnly ? AgentConnectCopy.mustBeReachableOn443(name) : AgentConnectCopy.mustBeReachable(name)
    }

    private enum CertificateAnswer {
        case accepted
        case step(AgentTrustStep)
        case blocked(AgentBlock)
    }

    private func certificate(_ trust: AgentNeeds.Trust, location: AgentLocation, address: AgentAddress) -> CertificateAnswer {
        // Only an explicit answer counts: a gateway that does not say leaves the agent's setup in place.
        guard let entry = presented(at: location, address: address), entry.publiclyTrusted == false else { return .accepted }
        let certificate = entry.servedByGateway == true ? oauth.certificate : nil
        // Trusting a certificate does not make it name the address, so no setting helps where it does not.
        let settable = entry.namesAddress != false
            && certificate.map { $0.trustFile != nil && trust.kinds.contains($0.kind) } ?? false
        if location == .home {
            if trust.replacesAuthorities { return .blocked(.homeCertificate(.replacesAuthorities, machineIsPlain: machineIsPlain)) }
            guard settable, let certificate, let variable = trust.variable else {
                return .blocked(.homeCertificate(
                    certificate?.kind == "self-signed" ? .selfSigned : .unknownAuthority,
                    machineIsPlain: machineIsPlain
                ))
            }
            let saved = agentCertificateFileName(certificate)
            return .step(.init(
                command: "export \(variable)=\"$HOME/\(saved)\"",
                variable: variable,
                savedAs: saved,
                isAuthority: certificate.kind == "mkcert"
            ))
        }
        if settable, let file = certificate?.trustFile, let variable = trust.variable {
            return .step(.init(
                command: "export \(variable)=\(agentShellQuoted(file))",
                variable: variable,
                savedAs: nil,
                isAuthority: false
            ))
        }
        return .blocked(entry.certificatePending == true
            ? .certificatePending
            : .certificate(selfSigned: certificate?.kind == "self-signed"))
    }

    private func drafts(resource: String, harness: AgentHarnessAddress?, pairingCode: String?) -> [(setup: AgentSetup, needs: AgentNeeds)] {
        let url = agentShellQuoted(resource)
        let copy = AgentConnectCopy.self
        return [
            (.init(
                id: "claude-code",
                name: "Claude Code",
                commands: [
                    .init(
                        title: copy.installPlugin,
                        value: "claude plugin marketplace add omnesis-dev/Omnesis --sparse .claude-plugin plugins/omnesis-claude"
                            + " && claude plugin install omnesis@omnesis --config omnesis_mcp_url=\(url)"
                    ),
                    .init(title: copy.onlyAddServer, value: "claude mcp add --transport http --scope user omnesis \(url)"),
                ],
                alternatives: true,
                note: copy.claudeCodeNote,
                headless: .init(note: copy.claudeCodeHeadless, command: nil),
                docs: agentDocs("claude-code")
            ), .init(trust: .init(variable: "NODE_EXTRA_CA_CERTS", kinds: ["mkcert"]))),
            (.init(
                id: "codex",
                name: "Codex",
                commands: [
                    .init(title: copy.addServer, value: "codex mcp add omnesis --url \(url) --oauth-resource \(url)"),
                    .init(
                        title: copy.addSkills,
                        value: "codex plugin marketplace add omnesis-dev/Omnesis --sparse .agents/plugins --sparse plugins/omnesis"
                            + " && codex plugin add omnesis@omnesis"
                    ),
                ],
                note: copy.codexNote,
                headless: .init(note: copy.codexHeadless, command: "codex mcp login omnesis --no-browser"),
                docs: agentDocs("codex")
            ), .init(trust: .init(variable: "SSL_CERT_FILE", kinds: ["mkcert", "self-signed"], replacesAuthorities: true))),
            (
                .init(id: "chatgpt", name: "ChatGPT", note: copy.chatGPTNote, docs: agentDocs("chatgpt")),
                .init(hosted: true, standardPortOnly: true)
            ),
            (.init(id: "claude-apps", name: "Claude apps", note: copy.claudeNote, docs: agentDocs("claude-desktop")), .init(hosted: true)),
            (.init(
                id: "grok-bot",
                name: "Grok bot",
                commands: [.init(
                    title: copy.pasteInto("Grok bot"),
                    value: "Please connect to Omnesis using my MCP server at \(resource) and authenticate with OAuth."
                )],
                docs: agentDocs("grok-bot")
            ), .init(hosted: true)),
            (.init(
                id: "muse",
                name: "Muse",
                commands: [.init(
                    title: copy.pasteInto("Muse"),
                    value: "Please install this MCP server in Muse: \(resource) (Omnesis). Authenticate with OAuth."
                )],
                docs: agentDocs("muse")
            ), .init(hosted: true)),
            (.init(
                id: "antigravity",
                name: "Antigravity",
                commands: [.init(title: copy.addServer, value: "agy mcp add omnesis \(url)")],
                note: copy.antigravityNote,
                docs: agentDocs("antigravity")
            ), .init(trust: .init())), // It takes authorities from the system's store alone.
            (harnessSetup(id: "openclaw", name: "OpenClaw", harness: harness, pairingCode: pairingCode), .init()),
            (harnessSetup(id: "hermes", name: "Hermes", harness: harness, pairingCode: pairingCode), .init()),
        ]
    }

    private func harnessSetup(id: String, name: String, harness: AgentHarnessAddress?, pairingCode: String?) -> AgentSetup {
        var flags = "--gateway-url \(agentShellQuoted(harness?.gatewayUrl ?? ""))"
        if let pairingCode { flags += " --code \(agentShellQuoted(pairingCode))" }
        if harness?.servedByGateway == true, let fingerprint = oauth.tlsFingerprintSha256 {
            flags += " --trust-fingerprint sha256:\(fingerprint)"
        }
        return .init(
            id: id,
            name: name,
            commands: [
                .init(
                    title: AgentConnectCopy.omnesisMissing,
                    value: "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --\(id) \(flags)"
                ),
                .init(title: AgentConnectCopy.omnesisInstalled, value: "omnesis connect \(id) \(flags)"),
            ],
            alternatives: true,
            note: AgentConnectCopy.harnessNote(name),
            pairs: true,
            docs: agentDocs("harness-install")
        )
    }
}

/// The agent devices a new pairing code could reconnect: the paired devices of that integration, most recently
/// active first.
func agentReconnectableDevices(_ devices: [DeviceRecord], harness: String) -> [DeviceRecord] {
    devices
        .filter { $0.kind == "agent" && $0.capabilities?.agentIntegration?.harness == harness }
        .sorted { ($0.lastSeenAt ?? $0.pairedAt) > ($1.lastSeenAt ?? $1.pairedAt) }
}

/// The name the gateway's certificate is saved under on another computer, which the trust step expects.
func agentCertificateFileName(_ certificate: AccessOAuthAddresses.Certificate?) -> String {
    certificate?.kind == "mkcert" ? "omnesis-gateway-ca.pem" : "omnesis-gateway.pem"
}

func agentDocs(_ anchor: String) -> URL {
    URL(string: "https://omnesis.dev/docs/connect#\(anchor)")!
}

/// POSIX single quoting, so a value can never split a pasted command.
func agentShellQuoted(_ value: String) -> String {
    value.range(of: "^[A-Za-z0-9_./:@%+=,-]+$", options: .regularExpression) != nil
        ? value
        : "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

/// What changed on the overview since the guide opened: a sign-in waiting for the owner, or the newest agent they let in.
struct AgentArrival: Equatable {
    var request: AccessPendingRequest?
    /// An agent that may connect, but has not finished signing in.
    var allowed: String?
    /// An agent that signed in.
    var connection: String?

    static func since(_ baseline: AccessOverview, now current: AccessOverview) -> AgentArrival {
        let waited = Set((baseline.pendingRequests ?? []).map(\.id))
        let known = Set(signIns(baseline).map(\.state))
        // One that had its permission before and signs in now has arrived too; one still waiting has not changed.
        let newest = signIns(current).filter { !known.contains($0.state) }.max { $0.createdAt < $1.createdAt }
        return AgentArrival(
            request: (current.pendingRequests ?? []).first { !waited.contains($0.id) },
            allowed: newest?.isPending == true ? newest?.name : nil,
            connection: newest?.isPending == false ? newest?.name : nil
        )
    }

    private struct SignIn {
        let id: String
        let name: String
        let isPending: Bool
        let createdAt: Int64

        /// Different once it is no longer pending.
        var state: String {
            "\(id) \(isPending)"
        }
    }

    /// The gateway lists a sign-in from the moment the owner allows it, pending until the agent finishes.
    private static func signIns(_ overview: AccessOverview) -> [SignIn] {
        overview.principals.filter { $0.revokedAt == nil && $0.kind == "interactive" }.flatMap { principal in
            let listed = principal.grants.filter { $0.revokedAt == nil }.flatMap(\.credentials)
            if listed.isEmpty { return [SignIn(id: principal.id, name: principal.name, isPending: true, createdAt: 0)] }
            return listed.filter { $0.revokedAt == nil }.map {
                SignIn(id: $0.id, name: principal.name, isPending: $0.status == "pending", createdAt: $0.createdAt ?? 0)
            }
        }
    }
}
