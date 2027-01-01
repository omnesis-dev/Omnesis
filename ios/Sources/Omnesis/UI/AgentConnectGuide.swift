// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Which address an agent uses to reach this gateway, and whether it can: pure state behind the connect guide.
// UIKit-free so the `swift test` lane covers it. The portal's Connect an agent dialog and Android decide the same.

/// Where the agent runs, which decides the addresses it can use.
enum AgentLocation: String, CaseIterable, Identifiable {
    /// On the gateway's own computer, through a plain address that needs no certificate.
    case machine
    /// On another computer of the home network, once agents there may sign in.
    case home
    /// Anywhere else, including the agents that connect from their maker's servers.
    case away

    var id: String {
        rawValue
    }
}

/// The gateway's Omnesis address, reached through the relay. `none` when nothing is known about it.
struct AgentRelayAddress: Equatable {
    enum State: Equatable { case none, notConnected, ready, checking, off, disconnected, unreachable }

    var state = State.none
    var url: String?

    init(state: State = .none, url: String? = nil) {
        self.state = state
        self.url = url
    }

    /// An address the gateway does not list among those it authorizes is never offered: signing in there is refused.
    init(status: CloudRelayStatus?, oauth: AccessOAuthAddresses) {
        guard let status else { return }
        guard let url = agentHttpsAddress(status.publicMcp?.url) else {
            if status.serviceConfigured == true { state = .notConnected }
            return
        }
        guard oauth.authorized.contains(where: { agentSameAddress($0.resource, url) }) else { return }
        self.url = url
        if !status.enabled {
            state = .off
        } else if status.publicMcp?.ready == true {
            state = .ready
        } else if status.publicMcp?.lastError != nil {
            state = .unreachable
        } else {
            state = status.tunnel?.state == "online" ? .checking : .disconnected
        }
    }

    /// Whether the gateway has this address and it cannot be used right now.
    var isUnavailable: Bool {
        url != nil && state != .ready
    }
}

/// The address of the gateway's own Tailscale device. `on` when it also answers from the Internet.
struct AgentTailscaleDevice: Equatable {
    enum State: Equatable { case none, on, starting, refused, off }

    var state = State.none
    var url: String?

    init(state: State = .none, url: String? = nil) {
        self.state = state
        self.url = url
    }

    init(device: AgentTailscaleAddress?, oauth: AccessOAuthAddresses) {
        guard let device, device.connection == "connected", let origin = agentOrigin(device.url),
              let url = oauth.authorized.map(\.resource).first(where: { agentOrigin($0) == origin }) else { return }
        self.url = url
        state = switch device.publicAccess?.state {
        case "on": .on
        case "starting": .starting
        case "needs-enable", "unavailable": .refused
        default: .off
        }
    }
}

/// One address the guide offers, and who can reach it.
struct AgentAddress: Equatable, Identifiable {
    enum Kind: Equatable {
        case relay(AgentRelayAddress.State)
        /// The gateway's Tailscale device, answering from the Internet.
        case tailscale
        /// Reachable only on the owner's Tailscale network, with why.
        case tailnet(AgentTailscaleDevice.State)
        /// An address the gateway knows to be on the Internet.
        case published
        /// A public-looking address of the owner's own; the gateway cannot tell whether it answers.
        case own
        case network
        case machine
    }

    let resource: String
    let kind: Kind

    var id: String {
        resource
    }

    /// Whether an agent connecting over the Internet can use it now.
    func servesHosted(standardPortOnly: Bool) -> Bool {
        if standardPortOnly, agentCustomPort(resource) != nil { return false }
        return kind == .published || kind == .own || kind == .tailscale || kind == .relay(.ready)
    }
}

/// An address a managed integration's machine pairs against.
struct AgentHarnessAddress: Equatable, Identifiable {
    let gatewayUrl: String
    let servedByGateway: Bool
    let direct: Bool
    /// Whether the certificate there names the address. The machine refuses one that does not.
    var namesAddress = true
    /// Whether the machine has to be on the owner's Tailscale network to pair there.
    var pairsOnTailnetOnly = false

    var id: String {
        gatewayUrl
    }
}

extension AgentHarnessAddress {
    init(_ entry: AccessOAuthAddresses.Resource) {
        self.init(
            gatewayUrl: agentGatewayUrl(entry.resource),
            servedByGateway: entry.servedByGateway == true,
            direct: entry.direct == true,
            namesAddress: entry.namesAddress != false,
            pairsOnTailnetOnly: entry.pairsOnTailnetOnly == true
        )
    }
}

/// Where the plain address for agents on the gateway's computer stands, when it is not the one given.
enum AgentMachineProblem: Equatable {
    /// `needsTrust` when no public authority vouches for the address given instead.
    case portInUse(String, needsTrust: Bool)
    case failed(String)
    case container
    case starting
    case off
}

/// Every address of one gateway, as the guide offers them by location.
struct AgentConnectGuide: Equatable {
    let oauth: AccessOAuthAddresses
    let relay: AgentRelayAddress
    let tailscale: AgentTailscaleDevice

    init(oauth: AccessOAuthAddresses, relay: AgentRelayAddress = .init(), tailscale: AgentTailscaleDevice = .init()) {
        self.oauth = oauth
        self.relay = relay
        self.tailscale = tailscale
    }

    /// Away from home when the gateway has an address there, else its own computer.
    var initialLocation: AgentLocation {
        awayAddresses.isEmpty ? .machine : .away
    }

    /// A gateway older than v0.8 names no address by location, so an address missing here says nothing about it.
    var predatesLocations: Bool {
        oauth.thisComputer == nil
    }

    /// Whether other computers of the home network can reach the gateway at all.
    var homeOffered: Bool {
        oauth.homeNetwork != nil
    }

    var homeAllowed: Bool {
        oauth.homeNetwork?.allowed == true
    }

    /// Whether the owner picks between the addresses away from home: there is more than one, and the relay or a
    /// Tailscale address is among them.
    var awaySelectable: Bool {
        let managed = relay.state != .none || tailscale.state != .none
            || (oauth.resources ?? []).contains { $0.tailscaleHost != nil }
        return managed && awayAddresses.count > 1
    }

    /// Whether the machine address is the plain one, which presents no certificate.
    var machineIsPlain: Bool {
        oauth.thisComputer?.state == "listening" && oauth.thisComputer?.resource != nil
    }

    var machineProblem: AgentMachineProblem? {
        guard !machineIsPlain else { return nil }
        let port = oauth.thisComputer?.port.map(String.init) ?? ""
        return switch oauth.thisComputer?.state {
        case "port-in-use":
            .portInUse(port, needsTrust: machineResource.map { machineEntry($0).publiclyTrusted != true } ?? false)
        case "failed": .failed(port)
        case "container": .container
        case "starting": .starting
        default: .off
        }
    }

    func addresses(at location: AgentLocation) -> [AgentAddress] {
        switch location {
        case .machine: machineResource.map { [AgentAddress(resource: $0, kind: .machine)] } ?? []
        case .home: homeAllowed ? (oauth.homeNetwork?.resources ?? []).map { .init(resource: $0.resource, kind: .network) } : []
        case .away:
            if awaySelectable { awayAddresses } else { awayAddresses.first.map { [$0] } ?? [] }
        }
    }

    /// The address selected until the owner picks another: one they published themselves, then a ready Omnesis
    /// address, then the public address of the Tailscale device, then the one the gateway leads with.
    func initialAddress(at location: AgentLocation) -> AgentAddress? {
        let options = addresses(at: location)
        guard location == .away, awaySelectable else { return options.first }
        return options.first { $0.kind == .published || $0.kind == .own }
            ?? options.first { $0.kind == .relay(.ready) }
            ?? options.first { $0.kind == .tailscale }
            ?? options.first
    }

    /// The addresses a managed integration's machine can pair against. The gateway's own listener comes first, then
    /// any address presenting its certificate, because the machine can check that one. An address its certificate does
    /// not name comes last, and is left out of the choice while another would do.
    func harnessAddresses(at location: AgentLocation, address: AgentAddress) -> [AgentHarnessAddress] {
        switch location {
        case .machine:
            let url = oauth.thisComputer?.gatewayUrl ?? agentGatewayUrl(address.resource)
            guard url.hasPrefix("https:") else { return [] }
            let entry = machineEntry("\(url)/mcp")
            var harness = AgentHarnessAddress(entry)
            // This computer reaches its own Tailscale address whether or not another one could.
            if entry.tailscaleHost != nil { harness.pairsOnTailnetOnly = false }
            return [harness]
        case .home:
            return (oauth.homeNetwork?.resources ?? []).filter { $0.resource == address.resource }.map(AgentHarnessAddress.init)
        case .away:
            let offered = oauth.authorized.map(AgentHarnessAddress.init)
            // Best first, and in the gateway's order where two are as good.
            let order = offered.indices.sorted { left, right in
                let ranks = (rank(offered[left]), rank(offered[right]))
                return ranks.0 == ranks.1 ? left < right : ranks.0 > ranks.1
            }
            let ranked = order.map { offered[$0] }
            let picked = ranked.filter { $0.gatewayUrl == agentGatewayUrl(address.resource) }
            if awaySelectable, !picked.isEmpty { return picked }
            let named = ranked.filter(\.namesAddress)
            return named.isEmpty ? ranked : named
        }
    }

    /// What the chosen address presents to an agent that dials it.
    func presented(at location: AgentLocation, address: AgentAddress) -> AccessOAuthAddresses.Resource? {
        switch location {
        case .away: entry(address.resource)
        case .home: oauth.homeNetwork?.resources?.first { $0.resource == address.resource }
        case .machine:
            machineIsPlain ? nil : machineEntry(address.resource)
        }
    }

    /// Whether the address offers a managed integration a certificate that names it. An address the gateway says
    /// nothing about is taken to.
    func namesAddress(at location: AgentLocation, address: AgentAddress) -> Bool {
        presented(at: location, address: address)?.namesAddress != false
    }

    /// Whether some address away from home would do for a machine that pairs.
    var awayPairs: Bool {
        awayAddresses.contains { address in
            if case .relay(let state) = address.kind, state != .ready { return false }
            return namesAddress(at: .away, address: address)
        }
    }

    /// What an HTTPS address for agents on the gateway's computer presents: as the gateway lists it, else as its own
    /// listener serves a loopback name, which no public authority vouches for.
    private func machineEntry(_ resource: String) -> AccessOAuthAddresses.Resource {
        entry(resource) ?? .init(
            resource: resource,
            servedByGateway: true,
            direct: true,
            publiclyTrusted: false,
            namesAddress: oauth.thisComputer?.namesAddress
        )
    }

    private func rank(_ address: AgentHarnessAddress) -> Int {
        (address.namesAddress ? 4 : 0) + (address.direct ? 2 : 0) + (address.servedByGateway ? 1 : 0)
    }

    private func entry(_ resource: String) -> AccessOAuthAddresses.Resource? {
        oauth.resources?.first { agentSameAddress($0.resource, resource) || $0.resource == resource }
    }

    private var machineResource: String? {
        if machineIsPlain { return oauth.thisComputer?.resource }
        if let gateway = oauth.thisComputer?.gatewayUrl { return "\(gateway)/mcp" }
        return oauth.loopbackOnly == true && agentIsLoopback(oauth.resource) ? oauth.resource : nil
    }

    private var awayAddresses: [AgentAddress] {
        var seen = Set<String>()
        return ([oauth.resource] + (oauth.resources ?? []).map(\.resource))
            .filter { seen.insert($0).inserted }
            .map { AgentAddress(resource: $0, kind: kind(of: $0)) }
            .filter { $0.kind != .machine }
    }

    private func kind(of resource: String) -> AgentAddress.Kind {
        if let url = relay.url, agentSameAddress(resource, url) { return .relay(relay.state) }
        if let url = tailscale.url, agentSameAddress(resource, url) {
            return tailscale.state == .on ? .tailscale : .tailnet(tailscale.state)
        }
        if agentIsLoopback(resource) { return .machine }
        switch entry(resource)?.tailscaleHost {
        case "private": return .tailnet(.off)
        case "public": return .published
        default: return agentIsPrivateAddress(resource) ? .network : .own
        }
    }
}

extension AccessOAuthAddresses {
    /// Every address a sign-in is accepted at.
    var authorized: [Resource] {
        guard let resources, !resources.isEmpty else { return [Resource(resource: resource)] }
        return resources
    }
}

// MARK: - Addresses

/// The gateway's own origin behind an MCP address.
func agentGatewayUrl(_ resource: String) -> String {
    resource.hasSuffix("/mcp") ? String(resource.dropLast(4)) : resource
}

/// The port an address names when it is not the standard one.
func agentCustomPort(_ resource: String) -> Int? {
    guard let port = URLComponents(string: resource)?.port, port != 443 else { return nil }
    return port
}

/// The host an address names, without its port: a certificate names hosts only.
func agentHost(_ resource: String) -> String? {
    guard let host = URLComponents(string: resource)?.host?.lowercased() else { return nil }
    return host.hasPrefix("[") && host.hasSuffix("]") ? String(host.dropFirst().dropLast()) : host
}

func agentIsLoopback(_ resource: String) -> Bool {
    ["localhost", "127.0.0.1", "::1"].contains(agentHost(resource) ?? "")
}

/// Whether an address can only be reached from the gateway's own networks: loopback, link-local, the private and
/// carrier-grade ranges, IPv6 unique-local and the reserved private DNS suffixes.
func agentIsPrivateAddress(_ resource: String) -> Bool {
    guard let host = agentHost(resource) else { return false }
    if host == "localhost" || [".local", ".internal", ".lan", ".home.arpa", ".localhost"].contains(where: host.hasSuffix) {
        return true
    }
    if host.contains(":") {
        return host == "::1" || host.range(of: "^(f[cd]|fe[89ab])", options: .regularExpression) != nil
    }
    let parts = host.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
    guard parts.count == 4, let first = parts[0], let second = parts[1], parts[2] != nil, parts[3] != nil else { return false }
    return switch first {
    case 10, 127: true
    case 169: second == 254
    case 172: (16 ... 31).contains(second)
    case 192: second == 168
    case 100: (64 ... 127).contains(second)
    default: false
    }
}

private func agentOrigin(_ value: String?) -> String? {
    guard let value, let parts = URLComponents(string: value), let scheme = parts.scheme?.lowercased(),
          let host = parts.host?.lowercased(), !host.isEmpty else { return nil }
    let port = parts.port.flatMap { scheme == "https" && $0 == 443 ? nil : ":\($0)" } ?? ""
    return "\(scheme)://\(host)\(port)"
}

private func agentHttpsAddress(_ value: String?) -> String? {
    guard let value, let origin = agentOrigin(value), origin.hasPrefix("https:"),
          let parts = URLComponents(string: value), parts.user == nil, parts.password == nil else { return nil }
    return origin + (parts.path.isEmpty ? "/" : parts.path)
}

private func agentSameAddress(_ left: String, _ right: String) -> Bool {
    guard let address = agentHttpsAddress(left) else { return false }
    return address == agentHttpsAddress(right)
}
