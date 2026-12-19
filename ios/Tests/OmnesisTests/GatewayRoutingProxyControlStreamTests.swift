// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(macOS)
import Darwin
import Foundation
import Network
@testable import Omnesis
import XCTest

extension GatewayRoutingProxyTests {
    /// The proxy's deadlines run on a scripted clock, so a stalled runner can neither cancel the sockets while they
    /// open nor retire them as idle. The relay pass expires each attempt on the unreachable candidate itself.
    func testClosingOneControlStreamKeepsTheOtherSelectedPathAlive() async throws {
        let peer = try CloudPairingSOCKSPeer()
        defer { peer.stop() }
        let unavailable = try reserveUnavailablePort()
        defer { Darwin.close(unavailable.fd) }
        for relay in [false, true] {
            let route = try XCTUnwrap(try GatewayDirectRoute(
                origin: XCTUnwrap(URL(string: "https://gateway.example.test")),
                candidates: [
                    GatewayDirectCandidate(address: "127.0.0.1", port: relay ? Int(unavailable.port) : peer.info.targetPort),
                ],
                allowLoopbackForTesting: true
            ))
            let clock = ScriptedGatewayClock()
            let network = HeldReadinessNetwork(clock: clock, unreachable: Int(unavailable.port))
            let proxy = try GatewayRoutingProxy(
                route: route,
                limits: .production,
                listenPort: 0,
                relayEndpoint: .hostPort(
                    host: "127.0.0.1",
                    port: XCTUnwrap(NWEndpoint.Port(rawValue: UInt16(peer.info.targetPort)))
                ),
                transport: network.transport,
                clock: clock.clock
            )
            defer { proxy.close() }
            let configuration = URLSessionConfiguration.ephemeral
            // No resource deadline: URLSession's runs on the wall clock from the moment a task resumes, and a WebSocket
            // whose budget runs out before its upgrade fails as "cancelled". The request timeout only catches a hang:
            // its default of 60 s is shorter than the stalls hosted runners have shown here.
            configuration.timeoutIntervalForRequest = 300
            proxy.configure(configuration)
            let pin = PinnedSession(
                fingerprintHex: peer.info.fingerprint,
                host: route.host,
                systemTrust: { _, _ in false },
                requireCertificateValidity: true
            )
            let session = URLSession(configuration: configuration, delegate: pin, delegateQueue: nil)
            defer { session.invalidateAndCancel() }
            var upgrade = try URLRequest(url: XCTUnwrap(URL(string: "wss://gateway.example.test/events")))
            upgrade.setValue("Bearer device-test-token", forHTTPHeaderField: "Authorization")
            let first = session.webSocketTask(with: upgrade)
            let second = session.webSocketTask(with: upgrade)
            first.resume()
            second.resume()
            defer { first.cancel(with: .normalClosure, reason: nil)
                second.cancel(with: .normalClosure, reason: nil)
            }
            if relay {
                // URLSession may open the second connection only once the first is through the proxy.
                for dials in 1 ... 2 {
                    await waitUntil { network.dialledPorts.filter { $0 == Int(unavailable.port) }.count >= dials }
                    // Reading the proxy's state waits for its queue, so the deadline made after the dial exists.
                    XCTAssertGreaterThanOrEqual(proxy.activeStreamCount, dials)
                    clock.advance(GatewayRoutingProxy.Limits.production.attempt)
                    clock.expireDue()
                }
            }
            _ = try await first.receive()
            _ = try await second.receive()
            XCTAssertEqual(proxy.activeStreamCount, 2)
            XCTAssertEqual(proxy.connectionPath, relay ? .relay : .local)
            first.cancel(with: .normalClosure, reason: nil)
            await waitUntil { proxy.activeStreamCount == 1 }
            XCTAssertEqual(proxy.activeStreamCount, 1)
            XCTAssertEqual(proxy.connectionPath, relay ? .relay : .local)
            second.cancel(with: .normalClosure, reason: nil)
            await waitForClosedStreams(proxy)
            XCTAssertEqual(proxy.activeStreamCount, 0)
            XCTAssertEqual(proxy.connectionPath, .reconnecting)
        }
    }

    /// Bounded by turns rather than elapsed time: a stalled runner cannot spend the wait without polling. The caller
    /// asserts the condition. Hidden from Objective-C, whose async bridge cannot take a non-escaping closure.
    @nonobjc func waitUntil(_ condition: () -> Bool) async {
        for _ in 0 ..< 2000 {
            if condition() { return }
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
    }
}
#endif
