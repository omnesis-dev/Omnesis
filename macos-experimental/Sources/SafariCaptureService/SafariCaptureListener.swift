// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import SafariCaptureLink
import Security

/// Accepts connections on the capture service's Mach name and answers each request. A connection
/// is accepted only from a process signed as Omnesis's Safari extension, the Omnesis app or the
/// background helper; anything else is refused before it can send a request. Once the peer's kind is
/// known, the connection is bound to that kind's code requirement, which XPC checks against the
/// sender of every message, so a connection can never act as a component it was not accepted as.
public final class SafariCaptureListener: NSObject, NSXPCListenerDelegate, @unchecked Sendable {
    /// The kind of process on the other end, or nil to refuse the connection.
    public typealias Identify = @Sendable (NSXPCConnection) -> SafariCapturePeer?
    /// The requirement every later message on an accepted connection must meet, if any.
    public typealias Bind = @Sendable (SafariCapturePeer) -> String?
    public typealias Handle = @Sendable ([String: Any], SafariCapturePeer) async -> [String: Any]

    private let identify: Identify
    private let bind: Bind
    private let handle: Handle

    public init(identify: @escaping Identify, bind: @escaping Bind, handle: @escaping Handle) {
        self.identify = identify
        self.bind = bind
        self.handle = handle
    }

    /// The listener the capture agent runs, for this team's components.
    public static func live(team: String, service: SafariCaptureService) -> SafariCaptureListener {
        SafariCaptureListener(identify: { production(team: team, pid: $0.processIdentifier) }, bind: { requirement(for: $0, team: team) }) {
            await service.handle($0, from: $1)
        }
    }

    public static func requirement(for peer: SafariCapturePeer, team: String) -> String {
        switch peer {
        case .safariExtension: SafariCaptureTrust.requirement(.safariExtension, team: team)
        case .application: SafariCaptureTrust.requirement(.application, team: team)
        case .backgroundHelper: SafariCaptureTrust.requirement(.backgroundHelper, team: team)
        }
    }

    /// The kind of Omnesis component running as `pid`, from its code signature.
    static func production(team: String, pid: pid_t) -> SafariCapturePeer? {
        var guest: SecCode?
        let attributes = [kSecGuestAttributePid: NSNumber(value: pid)] as CFDictionary
        guard pid > 0, SecCodeCopyGuestWithAttributes(nil, attributes, [], &guest) == errSecSuccess, let guest else { return nil }
        for peer in [SafariCapturePeer.safariExtension, .application, .backgroundHelper] {
            var requirement: SecRequirement?
            guard SecRequirementCreateWithString(Self.requirement(for: peer, team: team) as CFString, [], &requirement) == errSecSuccess,
                  let requirement else { continue }
            if SecCodeCheckValidity(guest, [], requirement) == errSecSuccess { return peer }
        }
        return nil
    }

    public func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
        guard let peer = identify(connection) else { return false }
        if let requirement = bind(peer) { connection.setCodeSigningRequirement(requirement) }
        connection.exportedInterface = NSXPCInterface(with: SafariCaptureXPC.self)
        connection.exportedObject = Endpoint(peer: peer, handle: handle)
        connection.resume()
        return true
    }
}

private final class Endpoint: NSObject, SafariCaptureXPC, @unchecked Sendable {
    private let peer: SafariCapturePeer
    private let handle: SafariCaptureListener.Handle

    init(peer: SafariCapturePeer, handle: @escaping SafariCaptureListener.Handle) {
        self.peer = peer
        self.handle = handle
    }

    func hello(reply: @escaping (Int) -> Void) {
        reply(SafariCaptureLink.version)
    }

    func exchange(_ request: Data, reply: @escaping (Data) -> Void) {
        let peer = peer
        let handle = handle
        let answer = UncheckedReply(reply)
        Task.detached(priority: .utility) {
            let object: [String: Any] = if let decoded = try? SafariCaptureLink.decode(request) {
                await handle(decoded, peer)
            } else {
                SafariCaptureService.refused
            }
            // A library answer too large to pass on is the same, to the extension, as no answer.
            let unanswered: [String: Any] = ["ok": false, "reason": "network"]
            let data = (try? SafariCaptureLink.encode(object)) ?? (try? SafariCaptureLink.encode(unanswered)) ?? Data()
            answer.send(data)
        }
    }
}

private struct UncheckedReply: @unchecked Sendable {
    let send: (Data) -> Void
    init(_ send: @escaping (Data) -> Void) {
        self.send = send
    }
}
