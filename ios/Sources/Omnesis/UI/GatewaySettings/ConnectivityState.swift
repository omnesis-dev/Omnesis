// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Which of the gateway's addresses this phone is using, so a change that would cut it off says so
/// before it is made.
struct PhoneRoute: Equatable, Sendable {
    let host: String?

    init(_ address: URL?) {
        host = address?.host()?.lowercased()
    }

    /// Whether this phone reaches the gateway at `address`, a URL or a bare name.
    func uses(_ address: String?) -> Bool {
        guard let host, let address, !address.isEmpty else { return false }
        let other = (address.contains("://") ? URL(string: address)?.host() : address)?.lowercased() ?? ""
        return other.trimmingCharacters(in: CharacterSet(charactersIn: ".")) == host
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
    }
}

enum TailscaleDevicePhase: Equatable, Sendable {
    case off, starting, needsSignIn, needsApproval, connected, unavailable, restarting, stopped
}

extension TailscaleDevice {
    var phase: TailscaleDevicePhase {
        guard enabled else { return .off }
        if helper?.state == "unavailable" { return .unavailable }
        if helper?.state == "restarting" { return .restarting }
        switch connection {
        case "needs-sign-in": return .needsSignIn
        case "needs-approval": return .needsApproval
        case "connected": return .connected
        case "stopped": return .stopped
        default: return .starting
        }
    }

    /// Something is about to change by itself, or on a Tailscale page.
    var inTransition: Bool {
        switch phase {
        case .starting, .needsSignIn, .needsApproval, .restarting: true
        default: node?.naming == "pending" || certificate?.reason == "pending" || self.public?.state == "starting"
        }
    }

    /// A name Tailscale accepts for a device: letters, digits and hyphens, 63 at most.
    static func validName(_ name: String) -> Bool {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed.count <= 63
    }
}

/// The answer to "When a new device asks to join", over the two ways one can ask: signing in with
/// the Omnesis account, and the owner's Tailscale network.
struct NewDevicePolicy: Equatable, Sendable {
    enum Answer: String, Sendable {
        case ask, automatic, code
        /// The two ways are set differently.
        case split
    }

    /// Nil while no account is linked.
    let account: String?
    /// Nil while the gateway's own Tailscale device is off.
    let tailscale: String?

    /// Nil when a new device cannot ask at all, so a pairing code is the only way in.
    var answer: Answer? {
        let values = [account, tailscale == "off" ? "code" : tailscale].compactMap(\.self)
        guard let first = values.first else { return nil }
        return values.allSatisfy { $0 == first } ? Answer(rawValue: first) : .split
    }

    /// With an account linked a device can always ask by signing in.
    var choices: [Answer] {
        account == nil ? [.ask, .automatic, .code] : [.ask, .automatic]
    }
}

/// Everything the Connectivity screens show, read together.
struct Connectivity: Equatable, Sendable {
    var remote: RemoteAccess
    /// Nil when the gateway could not say.
    var relay: CloudRelayStatus?
    /// Nil where the gateway has no Tailscale device of its own to offer.
    var tailscale: TailscaleDevice?
    var host: HostTailscale?

    /// Reads the gateway's ways in. Looking at Tailscale on the gateway's computer runs a program
    /// there, so what is already known about it is kept unless a fresh look is asked for.
    static func read(_ admin: AdminClient, host known: HostTailscale? = nil) async throws -> Connectivity {
        async let relay = try? admin.cloudRelayStatus(signup: false)
        let remote = try await admin.remoteAccess()
        let tailscale = remote.features?.tailscaleEmbed == true ? try? await admin.tailscaleDevice() : nil
        let host: HostTailscale? = if let known { known } else { try? await admin.hostTailscale() }
        return await Connectivity(remote: remote, relay: relay, tailscale: tailscale, host: host)
    }

    var policy: NewDevicePolicy {
        NewDevicePolicy(
            account: relay?.account?.linked == true ? relay?.deviceEnrollment?.policy : nil,
            tailscale: tailscale?.enabled == true ? tailscale?.joinPolicy : nil
        )
    }

    var relayOn: Bool {
        relay?.enabled == true && relay?.phase.established == true
    }

    /// The owner's own domain, when the public address is not one of the other ways in.
    var ownAddress: String? {
        remote.publicBaseUrl?.way == nil ? remote.publicBaseUrl?.configured : nil
    }

    var homeMcp: RemoteAccess.McpAddress? {
        remote.mcpAddresses?.first { $0.id == "home" }
    }

    var awayMcp: [RemoteAccess.McpAddress] {
        (remote.mcpAddresses ?? []).filter { $0.available == true && $0.id != "home" }
    }

    /// Something changes by itself soon, so the screen looks again shortly.
    var inTransition: Bool {
        tailscale?.inTransition == true || (remote.mcpAddresses ?? []).contains { $0.opening == true }
    }

    /// Stops Tailscale on the gateway's computer serving the gateway. A public address that was that
    /// very address leads nowhere afterwards, so it goes too.
    static func stopHost(_ admin: AdminClient, known: Connectivity) async throws -> HostTailscaleResult {
        let result = try await admin.unpublishHostTailscale()
        if result.ok, let address = known.host?.url {
            let now = try await admin.remoteAccess().publicBaseUrl
            if now?.setByEnvironment != true, now?.configured == address { try await admin.setOwnAddress(nil) }
        }
        return result
    }
}

extension RemoteAccess.McpAddress {
    /// The MCP endpoint at each address it answers on.
    var endpoints: [String] {
        (urls ?? [url].compactMap(\.self)).map { address in
            var origin = address
            while origin.hasSuffix("/") {
                origin.removeLast()
            }
            return "\(origin)/mcp"
        }
    }

    /// Agents that connect only on port 443 cannot use an address that names another.
    var namesPort: Bool {
        url.flatMap { URL(string: $0)?.port } != nil
    }
}
