// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

public enum DesktopAccountIntent: String, CaseIterable, Codable, Sendable {
    case existing, create

    public func needsInvitation(policy: String?) -> Bool {
        self == .create && policy == "invite"
    }

    /// Recheck the current policy at submission, even if the person chose Create before it changed.
    public func parameters(invite: String, termsAccepted: Bool, policy: String? = nil) -> [String: BridgeValue] {
        let intent: Self = policy == "closed" ? .existing : self
        var result: [String: BridgeValue] = ["intent": .string(intent.rawValue), "termsAccepted": .bool(termsAccepted)]
        if intent.needsInvitation(policy: policy) {
            let code = invite.trimmingCharacters(in: .whitespacesAndNewlines)
            if !code.isEmpty { result["invite"] = .string(code) }
        }
        return result
    }
}

public enum DesktopRelayAddress {
    /// Only the gateway's ready, authorized relay resource is useful to a new
    /// phone or a cloud assistant. A local listener is never its substitute.
    public static func mcp(
        enabled: Bool,
        ready: Bool,
        advertised: String?,
        authorizedResources: [String]
    ) throws
        -> URL {
        guard enabled, ready else { throw Failure.reconnecting }
        guard let advertised, let url = cleanHTTPS(advertised), url.path == "/mcp",
              authorizedResources.contains(where: { cleanHTTPS($0)?.absoluteString == url.absoluteString }) else {
            throw Failure.notAvailable
        }
        return url
    }

    public static func gatewayOrigin(mcp: URL) throws -> URL {
        guard var parts = URLComponents(url: mcp, resolvingAgainstBaseURL: false),
              cleanHTTPS(mcp.absoluteString) != nil, parts.path == "/mcp" else { throw Failure.notAvailable }
        parts.path = ""
        guard let origin = parts.url else { throw Failure.notAvailable }
        return origin
    }

    public static func matchesPhoneAddress(_ candidate: String, gatewayOrigin: URL) -> Bool {
        guard let url = cleanHTTPS(candidate), url.path.isEmpty || url.path == "/",
              let origin = cleanHTTPS(gatewayOrigin.absoluteString) else { return false }
        return url.scheme == origin.scheme && url.host?.lowercased() == origin.host?.lowercased()
            && (url.port ?? 443) == (origin.port ?? 443)
    }

    private static func cleanHTTPS(_ text: String) -> URL? {
        guard let url = URL(string: text), url.scheme == "https", url.host != nil,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else { return nil }
        return url
    }

    public enum Failure: LocalizedError {
        case reconnecting, notAvailable
        public var errorDescription: String? {
            switch self {
            case .reconnecting: DesktopRelayReadiness.reconnecting.message
            case .notAvailable: "Your secure Omnesis address isn’t available right now. Try again in a moment."
            }
        }
    }
}

/// Whether this Mac's secure Omnesis address can be handed to a new device yet, read from the
/// library's account connection. Keep checking during setup, but surface confirmed failures.
public enum DesktopRelayReadiness: Equatable, Sendable {
    case ready
    /// No Omnesis account is connected, or remote access is off: the person has to connect it.
    case notConnected
    /// Registered, but the address's certificate is not issued yet.
    case settingUp
    /// The connection to the Omnesis connection service is down for now.
    case reconnecting

    case certificateFailed
    case unreachable

    /// A state the library does not report (an older library) is not held against the address.
    public init(
        enabled: Bool, linked: Bool?, certificateState: String?, tunnelState: String?, addressReady: Bool,
        certificateError: String? = nil, addressError: String? = nil
    ) {
        // A failed issuance can leave the bootstrap certificate in place. A renewal warning
        // alone does not invalidate a still-usable certificate and working public address.
        let secured = ["valid", "expiring"].contains(certificateState ?? "")
        if !enabled || linked == false { self = .notConnected }
        else if certificateState == "failed" || certificateState == "expired" ||
            (certificateError?.isEmpty == false && (!secured || !addressReady)) { self = .certificateFailed }
        else if !addressReady, addressError?.isEmpty == false { self = .unreachable }
        else if certificateState != nil, !secured { self = .settingUp }
        else if let tunnelState, tunnelState != "online" { self = .reconnecting }
        else if !addressReady { self = .reconnecting }
        else { self = .ready }
    }

    public var needsRepair: Bool {
        self == .certificateFailed || self == .unreachable || self == .notConnected
    }

    /// Whether the page should keep checking by itself.
    public var resolvesByItself: Bool {
        self == .settingUp || self == .reconnecting
    }

    public var message: String {
        switch self {
        case .ready: "Your secure Omnesis address is ready."
        case .certificateFailed: "Omnesis couldn’t secure this Mac’s address. Open Setup and review remote access on the Mac that keeps your library."
        case .unreachable: "The secure address isn’t responding. Open Setup and review remote access on the Mac that keeps your library."
        case .notConnected: "Connect your Omnesis account first, so your devices can reach this Mac at home and away."
        case .settingUp: "Omnesis is still setting up this Mac’s secure address. The code appears here as soon as it’s ready."
        case .reconnecting: "This Mac is reconnecting to Omnesis. The code appears here as soon as it’s back."
        }
    }
}

/// Why every new device waits for the owner's approval, from the gateway's incident hold.
public enum DesktopSecurityHold: Equatable, Sendable {
    /// A certificate for this Mac's address was issued with a key this Mac doesn't hold.
    case foreignCertificate
    /// The DNS record naming who may issue certificates for the address no longer names this Mac.
    case changedIssuerRecord

    /// `evidence` is the hold's list; `certificateIncidents` the fingerprints the monitor reported.
    public init?(evidence: [String], certificateIncidents: [String]) {
        guard !evidence.isEmpty else { return nil }
        let incidents = Set(certificateIncidents.map { $0.lowercased() })
        self = evidence.contains { incidents.contains($0.lowercased()) } ? .foreignCertificate : .changedIssuerRecord
    }

    public var title: String {
        "New devices wait for your approval"
    }

    public var summary: String {
        switch self {
        case .foreignCertificate:
            "Omnesis found a security certificate for this Mac’s address that this Mac didn’t create, so it asks you before any new device joins."
        case .changedIssuerRecord:
            "The record that says who may create security certificates for this Mac’s address changed, so Omnesis asks you before any new device joins."
        }
    }

    /// What the person can do about it, in plain steps.
    public var steps: [String] {
        switch self {
        case .foreignCertificate:
            [
                "Devices you already use keep working. A new device joins once you approve it on this Mac.",
                "Don’t approve a device or sign in from a link you didn’t expect.",
                "If you didn’t move Omnesis to another computer or reinstall it elsewhere, copy the details and ask for help before going back to automatic approval.",
            ]
        case .changedIssuerRecord:
            [
                "Devices you already use keep working. A new device joins once you approve it on this Mac.",
                "This can happen when the Omnesis connection service is reconfigured. If you’re unsure, copy the details and ask for help.",
                "When you’re satisfied nothing is wrong, go back to automatic approval.",
            ]
        }
    }
}
