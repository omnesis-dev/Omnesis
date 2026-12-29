// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Network
import XCTest

/// The forwarder the live-gateway suites put between the app and the gateway.
/// A connection it accepts must either reach the gateway or end at once:
/// one left open with nothing behind it costs a client its whole request
/// timeout, and a socket that then backs off can miss the test's deadline.
final class LoopbackForwarderTests: XCTestCase {
    func testATargetNamedLocalhostIsReachedByItsIPv4Address() {
        let forwarder = LoopbackForwarder(targetHost: "localhost", targetPort: 17601)
        XCTAssertEqual(forwarder.target, .hostPort(host: .ipv4(.loopback), port: 17601))
    }

    func testAnAddressTargetIsKept() {
        XCTAssertEqual(
            LoopbackForwarder(targetHost: "127.0.0.1", targetPort: 80).target,
            .hostPort(host: .ipv4(.loopback), port: 80)
        )
        XCTAssertEqual(
            LoopbackForwarder(targetHost: "::1", targetPort: 80).target,
            .hostPort(host: .ipv6(.loopback), port: 80)
        )
    }

    func testBytesPassBothWaysToAGatewayListeningOnlyOnIPv4() async throws {
        let echo = try await EchoServer.start()
        defer { echo.stop() }
        let forwarder = LoopbackForwarder(targetHost: "localhost", targetPort: echo.port)
        defer { forwarder.stop() }
        let port = try await forwarder.start()

        let client = TestClient(port: port)
        defer { client.cancel() }
        client.send(Data("hello".utf8))
        let reply = try await client.receive(within: .seconds(10))
        XCTAssertEqual(reply, .data(Data("hello".utf8)))
    }

    func testAClientIsClosedAtOnceWhenTheGatewayCannotBeReached() async throws {
        let closedPort = try await EchoServer.unusedPort()
        let forwarder = LoopbackForwarder(targetHost: "localhost", targetPort: closedPort)
        defer { forwarder.stop() }
        let port = try await forwarder.start()

        let client = TestClient(port: port)
        defer { client.cancel() }
        client.send(Data("hello".utf8))
        let outcome = try await client.receive(within: .seconds(10))
        XCTAssertEqual(outcome, .closed)
        XCTAssertEqual(forwarder.acceptedConnections, 1)
    }
}

/// What a client saw first on its connection.
private enum ClientOutcome: Equatable {
    case data(Data)
    case closed
}

private struct TimedOut: Error {}

private final class TestClient: @unchecked Sendable {
    private let connection: NWConnection
    private let queue = DispatchQueue(label: "dev.omnesis.tests.forwarder-client")

    init(port: UInt16) {
        connection = NWConnection(
            to: .hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: port)!),
            using: .tcp
        )
        connection.start(queue: queue)
    }

    func send(_ data: Data) {
        connection.send(content: data, completion: .contentProcessed { _ in })
    }

    /// The first bytes back, or `.closed` if the connection ended first.
    func receive(within timeout: Duration) async throws -> ClientOutcome {
        let connection = connection
        let result: Result<ClientOutcome, Error> = await withCheckedContinuation { continuation in
            let once = Once(continuation)
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, _, _ in
                once.resume(.success(data.map { $0.isEmpty ? .closed : .data($0) } ?? .closed))
            }
            queue.asyncAfter(deadline: .now() + Double(timeout.components.seconds)) {
                once.resume(.failure(TimedOut()))
            }
        }
        return try result.get()
    }

    func cancel() {
        connection.cancel()
    }
}

/// A TCP echo server listening on IPv4 loopback only, as the test gateways do.
private final class EchoServer: @unchecked Sendable {
    private let listener: NWListener
    let port: UInt16

    private init(listener: NWListener, port: UInt16) {
        self.listener = listener
        self.port = port
    }

    static func start() async throws -> EchoServer {
        let (listener, port) = try await listen { connection in
            echo(on: connection)
        }
        return EchoServer(listener: listener, port: port)
    }

    /// A port nothing listens on: bound once on IPv4 loopback, then released.
    static func unusedPort() async throws -> UInt16 {
        let (listener, port) = try await listen { $0.cancel() }
        listener.cancel()
        return port
    }

    func stop() {
        listener.cancel()
    }

    private static func listen(
        accepting accept: @escaping @Sendable (NWConnection) -> Void
    ) async throws
        -> (NWListener, UInt16) {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: parameters)
        let queue = DispatchQueue(label: "dev.omnesis.tests.echo")
        listener.newConnectionHandler = { connection in
            connection.start(queue: queue)
            accept(connection)
        }
        let result: Result<UInt16, Error> = await withCheckedContinuation { continuation in
            let once = Once(continuation)
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready: once.resume(.success(listener.port?.rawValue ?? 0))
                case .failed(let error): once.resume(.failure(error))
                default: break
                }
            }
            listener.start(queue: queue)
        }
        return try (listener, result.get())
    }

    private static func echo(on connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, error in
            if let data, !data.isEmpty {
                connection.send(content: data, completion: .contentProcessed { _ in })
            }
            if isComplete || error != nil {
                connection.cancel()
            } else {
                echo(on: connection)
            }
        }
    }
}

/// Resumes a continuation with the first result offered and ignores the rest.
private final class Once<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Value, Never>?

    init(_ continuation: CheckedContinuation<Value, Never>) {
        self.continuation = continuation
    }

    func resume(_ value: Value) {
        let pending = lock.withLock { () -> CheckedContinuation<Value, Never>? in
            defer { continuation = nil }
            return continuation
        }
        pending?.resume(returning: value)
    }
}
