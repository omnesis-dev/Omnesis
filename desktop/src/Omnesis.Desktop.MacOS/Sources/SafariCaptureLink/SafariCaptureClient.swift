// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One side of the capture channel that asks: the extension, the app or the background helper. Each
/// exchange opens an XPC connection that requires the other end to be signed as the capture service.
/// XPC checks that requirement on what the other end sends back, so the client first asks for an empty
/// `hello` and sends its request only once that reply has passed the check on the same connection.
/// Anything else, an unsigned process or another component, gets nothing and the exchange throws.
public struct SafariCaptureClient: Sendable {
    public typealias Connect = @Sendable () -> NSXPCConnection

    private let connect: Connect
    private let serviceRequirement: String

    /// `connect` makes a fresh, not yet resumed connection; `serviceRequirement` is the code
    /// requirement the other end must meet.
    public init(serviceRequirement: String, connect: @escaping Connect) {
        self.serviceRequirement = serviceRequirement
        self.connect = connect
    }

    /// This Mac's capture service, for a process signed by a team.
    public static func live(team: String? = SafariCaptureLink.signingTeam()) throws -> SafariCaptureClient {
        guard let team, SafariCaptureLink.isTeam(team) else { throw SafariCaptureLink.Failure.unavailable }
        let name = SafariCaptureLink.serviceName(team: team)
        return SafariCaptureClient(serviceRequirement: SafariCaptureTrust.requirement(.service, team: team)) {
            NSXPCConnection(machServiceName: name, options: [])
        }
    }

    /// Sends one request and waits for its reply. Blocking: call it off the main thread.
    public func exchange(_ request: Data, timeout: Duration = .seconds(25)) throws -> Data {
        guard request.count <= SafariCaptureLink.maxFrameBytes else { throw SafariCaptureLink.Failure.invalidFrame }
        let connection = connect()
        connection.setCodeSigningRequirement(serviceRequirement)
        connection.remoteObjectInterface = NSXPCInterface(with: SafariCaptureXPC.self)
        let deadline = ContinuousClock.now.advanced(by: timeout)
        let greeting = Outcome<Int>()
        let answer = Outcome<Data>()
        let closed: @Sendable () -> Void = {
            greeting.finish(.failure(SafariCaptureLink.Failure.closed))
            answer.finish(.failure(SafariCaptureLink.Failure.closed))
        }
        connection.invalidationHandler = closed
        connection.interruptionHandler = closed
        connection.resume()
        defer { connection.invalidate() }
        let proxy = connection.remoteObjectProxyWithErrorHandler { _ in closed() }
        guard let service = proxy as? SafariCaptureXPC else { throw SafariCaptureLink.Failure.closed }
        service.hello { version in greeting.finish(.success(version)) }
        guard try greeting.wait(until: deadline) == SafariCaptureLink.version else { throw SafariCaptureLink.Failure.closed }
        service.exchange(request) { reply in answer.finish(.success(reply)) }
        let reply = try answer.wait(until: deadline)
        guard reply.count <= SafariCaptureLink.maxFrameBytes else { throw SafariCaptureLink.Failure.invalidFrame }
        return reply
    }
}

/// The first of a reply, an error or the deadline.
private final class Outcome<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private let done = DispatchSemaphore(value: 0)
    private var result: Result<Value, Error>?

    func finish(_ value: Result<Value, Error>) {
        lock.lock()
        let first = result == nil
        if first { result = value }
        lock.unlock()
        if first { done.signal() }
    }

    func wait(until deadline: ContinuousClock.Instant) throws -> Value {
        let remaining = max(deadline - ContinuousClock.now, .zero)
        let seconds = Double(remaining.components.seconds) + Double(remaining.components.attoseconds) / 1e18
        guard done.wait(timeout: .now() + seconds) == .success else { throw SafariCaptureLink.Failure.timeout }
        lock.lock()
        defer { lock.unlock() }
        guard let result else { throw SafariCaptureLink.Failure.closed }
        return try result.get()
    }
}
