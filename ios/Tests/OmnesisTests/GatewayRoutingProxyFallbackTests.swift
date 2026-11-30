// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(macOS)
import Darwin
import Foundation
import Network
@testable import Omnesis
import XCTest

extension GatewayRoutingProxyTests {
    /// The proxy moves past a candidate that cannot be reached only when that candidate's attempt deadline
    /// expires, and then selects the next candidate however long it takes to connect. Every deadline runs on a
    /// scripted clock: on the wall clock a runner too slow to connect the reachable candidate within its attempt
    /// budget sends the request to the relay, which resolves nowhere here.
    func testProductionProxyFallsBackOnlyWhileSelectingTCPBeforeAnyTLSBytes() async throws {
        let peer = try CloudPairingSOCKSPeer()
        defer { peer.stop() }
        let unavailable = try reserveUnavailablePort()
        defer { Darwin.close(unavailable.fd) }
        let route = try XCTUnwrap(try GatewayDirectRoute(
            origin: XCTUnwrap(URL(string: "https://gateway.example.test")),
            candidates: [
                GatewayDirectCandidate(address: "127.0.0.1", port: Int(unavailable.port)),
                GatewayDirectCandidate(address: "127.0.0.1", port: peer.info.targetPort),
            ],
            allowLoopbackForTesting: true
        ))
        let clock = ScriptedGatewayClock()
        let network = HeldReadinessNetwork(clock: clock, unreachable: Int(unavailable.port), held: peer.info.targetPort)
        let proxy = try GatewayRoutingProxy(
            route: route,
            limits: .production,
            listenPort: 0,
            transport: network.transport,
            clock: clock.clock
        )
        defer { proxy.close() }
        let configuration = URLSessionConfiguration.ephemeral
        // No resource deadline: URLSession's starts with the task and runs on the wall clock, so a stalled runner
        // can spend it before the proxy has even accepted the connection. The default request timeout still fails
        // a connection that stops making progress.
        proxy.configure(configuration)
        let pin = PinnedSession(
            fingerprintHex: peer.info.fingerprint,
            host: route.host,
            systemTrust: { _, _ in false },
            requireCertificateValidity: true
        )
        let session = URLSession(configuration: configuration, delegate: pin, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var probe = URLRequest(url: route.origin.appendingPathComponent("probe"))
        probe.setValue("Bearer device-test-token", forHTTPHeaderField: "Authorization")
        let request = probe
        let response = Task { try await session.data(for: request).0 }
        defer { response.cancel() }
        await fulfillment(of: [network.unreachableDialled], timeout: 30)
        // Reading the proxy's state waits for its queue, so the attempt deadline made after the dial exists.
        _ = proxy.activeStreamCount
        let attempt = try XCTUnwrap(network.unreachableAttempt)
        clock.advance(GatewayRoutingProxy.Limits.production.attempt)
        // A refused dial may already have moved on, cancelling this deadline; expiring it is then a no-op.
        attempt.expireIfDue(at: clock.now)
        await fulfillment(of: [network.heldReady], timeout: 30)
        // The reachable candidate's readiness is held past any wall-clock attempt budget.
        XCTAssertEqual(network.dialledPorts, [Int(unavailable.port), peer.info.targetPort])
        network.releaseReady()
        let body = try await response.value
        try assertCanonicalIdentity(body)
        XCTAssertEqual(network.dialledPorts, [Int(unavailable.port), peer.info.targetPort], "The relay was dialled")
    }
}

/// Live connections, except that the `.ready` of the connection to `held` waits for the test, as on a runner
/// slower than any attempt budget. Records each dialled port and the attempt deadline of the unreachable dial.
private final class HeldReadinessNetwork: @unchecked Sendable {
    let unreachableDialled = XCTestExpectation(description: "The unreachable candidate is dialled")
    let heldReady = XCTestExpectation(description: "The reachable candidate is ready")
    private let lock = NSLock()
    private let clock: ScriptedGatewayClock
    private let unreachable: Int
    private let held: Int
    private var ports: [Int] = []
    private var attemptIndex: Int?
    private var pendingReady: (() -> Void)?

    init(clock: ScriptedGatewayClock, unreachable: Int, held: Int) {
        self.clock = clock
        self.unreachable = unreachable
        self.held = held
    }

    var dialledPorts: [Int] {
        lock.withLock { ports }
    }

    /// The deadline the proxy schedules right after dialling the unreachable candidate.
    var unreachableAttempt: ScriptedGatewayDeadline? {
        let index = lock.withLock { attemptIndex }
        let deadlines = clock.deadlines
        guard let index, index < deadlines.count else { return nil }
        return deadlines[index]
    }

    func releaseReady() {
        let deliver = lock.withLock {
            defer { pendingReady = nil }
            return pendingReady
        }
        deliver?()
    }

    var transport: GatewayNetworkTransport {
        GatewayNetworkTransport(makeConnection: { endpoint, parameters in
            var port = -1
            if case .hostPort(_, let endpointPort) = endpoint { port = Int(endpointPort.rawValue) }
            let live = GatewayNetworkTransport.live.makeConnection(endpoint, parameters)
            let dialIndex = self.clock.deadlines.count
            let first = self.lock.withLock {
                self.ports.append(port)
                guard port == self.unreachable, self.attemptIndex == nil else { return false }
                self.attemptIndex = dialIndex
                return true
            }
            if first { self.unreachableDialled.fulfill() }
            guard port == self.held else { return live }
            return HeldReadinessConnection(live) { deliver in
                self.lock.withLock { self.pendingReady = deliver }
                self.heldReady.fulfill()
            }
        }, makeListener: GatewayNetworkTransport.live.makeListener)
    }
}

private final class HeldReadinessConnection: GatewayByteConnection {
    private let wrapped: any GatewayByteConnection
    private let hold: (@escaping () -> Void) -> Void
    private var queue: DispatchQueue?
    private var holding = true

    init(_ wrapped: any GatewayByteConnection, hold: @escaping (@escaping () -> Void) -> Void) {
        self.wrapped = wrapped
        self.hold = hold
    }

    func onState(_ handler: @escaping (NWConnection.State) -> Void) {
        wrapped.onState { [weak self] state in
            guard let self, holding, case .ready = state, let queue else { return handler(state) }
            holding = false
            hold { queue.async { handler(state) } }
        }
    }

    func start(queue: DispatchQueue) {
        self.queue = queue
        wrapped.start(queue: queue)
    }

    func cancel() {
        wrapped.cancel()
    }

    func receive(minimum: Int, maximum: Int, completion: @escaping (Data?, Bool, NWError?) -> Void) {
        wrapped.receive(minimum: minimum, maximum: maximum, completion: completion)
    }

    func send(content: Data?, final: Bool, completion: @escaping (NWError?) -> Void) {
        wrapped.send(content: content, final: final, completion: completion)
    }
}
#endif
