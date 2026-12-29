// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Network

/// A TCP forwarder in front of a live gateway, so a test can take the gateway
/// off the network and bring it back while the real TLS and WebSocket stack
/// runs: stopping it refuses connections and severs the open ones, muting
/// leaves connections open with nothing behind them, like a dead route, and
/// holding delays the gateway's replies, like a slow network or a busy gateway.
///
/// The forwarder connects to the gateway by address, never by name. The test
/// gateways listen on IPv4 loopback only, so a connection to `localhost` has to
/// resolve the name, try `::1`, be refused, and then reach `127.0.0.1` in a
/// second step; when that second step does not happen, the connection waits
/// for a network change that never comes. And when the gateway cannot be
/// reached, the client's connection is closed at once, the way a refused
/// connection looks, instead of being left open with nothing behind it.
final class LoopbackForwarder: @unchecked Sendable {
    private final class Link: @unchecked Sendable {
        let inbound: NWConnection
        let outbound: NWConnection
        private let lock = NSLock()
        private var muted = false
        /// The gateway's bytes waiting to be released, in order; nil while they pass.
        private var heldReplies: [Data]?

        init(inbound: NWConnection, outbound: NWConnection) {
            self.inbound = inbound
            self.outbound = outbound
        }

        var isMuted: Bool {
            lock.withLock { muted }
        }

        func mute() {
            lock.withLock { muted = true }
        }

        func holdReplies() {
            lock.withLock { heldReplies = heldReplies ?? [] }
        }

        /// Keeps `data` back if replies are held, and says whether it did.
        func hold(_ data: Data) -> Bool {
            lock.withLock {
                guard heldReplies != nil else { return false }
                heldReplies?.append(data)
                return true
            }
        }

        var heldReplyBytes: Int {
            lock.withLock { heldReplies?.reduce(0) { $0 + $1.count } ?? 0 }
        }

        /// Stops holding and returns what was held, oldest first.
        func releaseReplies() -> [Data] {
            lock.withLock {
                defer { heldReplies = nil }
                return heldReplies ?? []
            }
        }

        func close() {
            inbound.cancel()
            outbound.cancel()
        }
    }

    /// Where every upstream connection goes: an address, so no connection
    /// depends on name resolution.
    let target: NWEndpoint
    private let queue = DispatchQueue(label: "dev.omnesis.tests.forwarder")
    private let lock = NSLock()
    private var listener: NWListener?
    private var links: [Link] = []
    private var accepted = 0

    /// `targetHost` is an IP address or `localhost`, which stands for IPv4
    /// loopback: the address the test gateways listen on.
    init(targetHost: String, targetPort: UInt16) {
        target = .hostPort(host: Self.address(of: targetHost), port: NWEndpoint.Port(rawValue: targetPort)!)
    }

    private static func address(of host: String) -> NWEndpoint.Host {
        if let ipv4 = IPv4Address(host) {
            return .ipv4(ipv4)
        }
        if let ipv6 = IPv6Address(host) {
            return .ipv6(ipv6)
        }
        precondition(host == "localhost", "LoopbackForwarder forwards to a loopback address, not to \(host)")
        return .ipv4(.loopback)
    }

    var acceptedConnections: Int {
        lock.withLock { accepted }
    }

    /// Listens on `port`, or on any free port when nil, and returns the port.
    /// Rebinding a port just released can take a moment, so it retries briefly.
    func start(port: UInt16? = nil) async throws -> UInt16 {
        var lastError: Error = POSIXError(.EADDRINUSE)
        for _ in 0 ..< 30 {
            do {
                return try await bind(port: port)
            } catch {
                lastError = error
                try await Task.sleep(for: .milliseconds(200))
            }
        }
        throw lastError
    }

    func stop() {
        let (listener, links) = lock.withLock {
            let current = (self.listener, self.links)
            self.listener = nil
            self.links = []
            return current
        }
        listener?.cancel()
        for link in links {
            link.close()
        }
    }

    func muteExistingConnections() {
        for link in lock.withLock({ links }) {
            link.mute()
        }
    }

    /// Delays everything the gateway sends on the open connections until
    /// `releaseReplies()`. Connections accepted later are not held.
    func holdRepliesOnExistingConnections() {
        queue.sync {
            for link in lock.withLock({ links }) {
                link.holdReplies()
            }
        }
    }

    /// How many of the gateway's bytes are being held.
    var heldReplyBytes: Int {
        lock.withLock { links }.reduce(0) { $0 + $1.heldReplyBytes }
    }

    /// Delivers the held bytes in order, then lets replies pass again. It runs on
    /// the forwarding queue, so nothing the gateway sends later overtakes them.
    func releaseReplies() {
        queue.sync {
            for link in lock.withLock({ links }) {
                for data in link.releaseReplies() {
                    link.inbound.send(content: data, completion: .contentProcessed { _ in })
                }
            }
        }
    }

    private func bind(port: UInt16?) async throws -> UInt16 {
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        let endpointPort = port.flatMap(NWEndpoint.Port.init(rawValue:)) ?? .any
        let listener = try NWListener(using: parameters, on: endpointPort)
        listener.newConnectionHandler = { [weak self] connection in
            self?.accept(connection)
        }
        lock.withLock { self.listener = listener }
        return try await withCheckedThrowingContinuation { continuation in
            let once = ResumeOnce(continuation)
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    once.resume(.success(listener.port?.rawValue ?? 0))
                case .failed(let error):
                    listener.cancel()
                    once.resume(.failure(error))
                default:
                    break
                }
            }
            listener.start(queue: queue)
        }
    }

    private func accept(_ inbound: NWConnection) {
        let outbound = NWConnection(to: target, using: .tcp)
        let link = Link(inbound: inbound, outbound: outbound)
        lock.withLock {
            accepted += 1
            links.append(link)
        }
        let target = target
        outbound.stateUpdateHandler = { state in
            switch state {
            case .waiting(let error), .failed(let error):
                NSLog("[forwarder] upstream %@ unavailable (%@); closing the client's connection", "\(target)", "\(error)")
                link.close()
            default:
                break
            }
        }
        inbound.start(queue: queue)
        outbound.start(queue: queue)
        pump(from: inbound, to: outbound, link: link, carriesReplies: false)
        pump(from: outbound, to: inbound, link: link, carriesReplies: true)
    }

    private func pump(from source: NWConnection, to destination: NWConnection, link: Link, carriesReplies: Bool) {
        source.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            if let data, !data.isEmpty, !link.isMuted, !(carriesReplies && link.hold(data)) {
                destination.send(content: data, completion: .contentProcessed { _ in })
            }
            if isComplete || error != nil {
                link.close()
            } else {
                self?.pump(from: source, to: destination, link: link, carriesReplies: carriesReplies)
            }
        }
    }
}

private final class ResumeOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<UInt16, Error>?

    init(_ continuation: CheckedContinuation<UInt16, Error>) {
        self.continuation = continuation
    }

    func resume(_ result: Result<UInt16, Error>) {
        let pending = lock.withLock { () -> CheckedContinuation<UInt16, Error>? in
            defer { continuation = nil }
            return continuation
        }
        pending?.resume(with: result)
    }
}
