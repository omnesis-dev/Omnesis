// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(macOS)
import Foundation
import Network
@testable import Omnesis
import XCTest

/// Hosted runners have stalled these tests for more than 80 s, so no wall-clock limit may decide a result: the proxy's
/// deadlines run on scripted clocks, sessions have no resource deadline, and waits are bounded by polls.
extension GatewayRoutingProxyTests {
    /// Catches only a hang.
    static let hangGuard: TimeInterval = 300

    /// A listening proxy whose deadlines move only when the test moves its clocks. It starts as the app's does, because
    /// a proxy that picks its own port gives its listener two seconds of wall-clock time to become ready.
    @nonobjc func listeningProxy(
        route: GatewayDirectRoute,
        limits: GatewayRoutingProxy.Limits = .production,
        relayEndpoint: NWEndpoint? = nil,
        transport: GatewayNetworkTransport = .live,
        clock: ScriptedGatewayClock = ScriptedGatewayClock(),
        listenerClock: ScriptedGatewayClock = ScriptedGatewayClock(),
        verifyTrust: GatewayDirectProbe.TrustVerifier? = nil
    ) async throws
        -> GatewayRoutingProxy {
        let proxy = try GatewayRoutingProxy(
            route: route,
            limits: limits,
            listenPort: GatewayLoopbackSocket.releaseEphemeralPort(),
            recoverInitialListener: true,
            relayEndpoint: relayEndpoint,
            transport: transport,
            clock: clock.clock,
            listenerClock: listenerClock.clock,
            verifyTrust: verifyTrust
        )
        await waitUntil { proxy.isListening }
        guard proxy.isListening else { throw GatewayRoutingError.listenerUnavailable }
        return proxy
    }

    /// Bounded by polls rather than elapsed time: a stalled process cannot spend the wait without looking. The caller
    /// asserts the condition. Hidden from Objective-C, whose async bridge cannot take a non-escaping closure.
    @nonobjc func waitUntil(_ condition: () -> Bool) async {
        for _ in 0 ..< 2000 {
            if condition() { return }
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
    }
}
#endif
