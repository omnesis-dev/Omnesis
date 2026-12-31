// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// The connect guide, one connection's page and its agent host, as invented gateways would answer about them.
@available(iOS 17.0, *)
extension PreviewMocks {
    static let ownerActionsSnapshot = StatusSnapshot(
        documents: statusSnapshot.documents,
        dbSizeBytes: statusSnapshot.dbSizeBytes,
        latestActivityBySource: statusSnapshot.latestActivityBySource,
        lab: .init(watches: true),
        capabilities: .init(accessLevelEditing: .init(min: 1, max: 1), ownerActions: .init(min: 1, max: 1))
    )

    @MainActor static func agentConnectModel(
        at location: AgentLocation,
        homeAllowed: Bool = true,
        arrival: Bool = false,
        allowed: Bool = false,
        oauth: Bool = true,
        addresses: AccessOAuthAddresses? = nil
    )
        -> AgentConnectModel {
        var overview = accessConnectedAgentsOverview
        // Before any of these agents had signed in.
        var before = accessCanonicalOverview
        if oauth {
            overview.oauth = addresses ?? agentAddresses(homeAllowed: homeAllowed)
            before.oauth = overview.oauth
        }
        let model = AgentConnectModel(service: nil)
        if arrival { model.apply(before, relay: cloudRelayConnected) }
        model.apply(overview, relay: cloudRelayConnected)
        if allowed { model.apply(allowing("Codex", in: overview), relay: cloudRelayConnected) }
        model.location = location
        return model
    }

    /// The overview once the owner allowed an agent that has not signed in yet.
    private static func allowing(_ name: String, in overview: AccessOverview) -> AccessOverview {
        var after = AccessOverview(
            principals: overview.principals + [
                .init(id: "principal-allowed", name: name, kind: "interactive", grants: [], revokedAt: nil),
            ],
            sources: overview.sources,
            policyFamilies: overview.policyFamilies,
            levels: overview.levels
        )
        after.oauth = overview.oauth
        return after
    }

    static func agentAddresses(homeAllowed: Bool = true) -> AccessOAuthAddresses {
        let relay = "https://g-fictional.relay.example.test/mcp"
        return AccessOAuthAddresses(
            resource: "https://omnesis.example.com/mcp",
            loopbackOnly: false,
            resources: [
                .init(resource: "https://omnesis.example.com/mcp", servedByGateway: false, direct: false, publiclyTrusted: true),
                .init(resource: relay, servedByGateway: true, direct: false, publiclyTrusted: true),
            ],
            tlsFingerprintSha256: "4F:1A:2B:3C",
            certificate: .init(kind: "mkcert", trustFile: "/home/maya/omnesis/rootCA.pem"),
            thisComputer: .init(
                state: "listening",
                resource: "http://localhost:7601/mcp",
                port: 7601,
                gatewayUrl: "https://localhost:7600"
            ),
            homeNetwork: .init(allowed: homeAllowed, resources: [
                .init(resource: "https://192.0.2.20:7600/mcp", servedByGateway: true, direct: true, publiclyTrusted: false),
            ])
        )
    }

    /// Only addresses of the gateway's computer: its Tailscale name, kept to that network, and an IP address there that
    /// the certificate does not name. The plain address for its own computer could not start.
    static let agentAddressesOnTailscale = AccessOAuthAddresses(
        resource: "https://gateway.tail-fictional.ts.net:7600/mcp",
        loopbackOnly: false,
        resources: [
            .init(
                resource: "https://gateway.tail-fictional.ts.net:7600/mcp",
                servedByGateway: true,
                direct: true,
                publiclyTrusted: true,
                tailscaleHost: "private",
                pairsOnTailnetOnly: true
            ),
            .init(
                resource: "https://100.64.0.7:7600/mcp",
                servedByGateway: true,
                direct: true,
                publiclyTrusted: false,
                namesAddress: false,
                pairsOnTailnetOnly: true
            ),
        ],
        tlsFingerprintSha256: "4F:1A:2B:3C",
        certificate: .init(kind: "tailscale", trustFile: nil),
        thisComputer: .init(state: "port-in-use", port: 7601, gatewayUrl: "https://localhost:7600", namesAddress: false),
        homeNetwork: .init(allowed: true, resources: [
            .init(resource: "https://192.0.2.20:7600/mcp", servedByGateway: true, direct: true, publiclyTrusted: false),
        ])
    )

    static var agentPairing: AgentPairingState {
        var state = AgentPairingState()
        state.loaded = true
        state.pending = PendingPairing(pairingCode: "FICTION-2486", expiresAt: Int64(Date().timeIntervalSince1970 * 1000) + 540_000)
        return state
    }

    /// Aurora Planner bound to a host: two people, one agent refused, one level beyond the connection's own.
    static func accessHosts(expired: Bool = false) -> AccessHostIdentity {
        AccessHostIdentity(
            bindings: [.init(
                connectionId: "principal-aurora",
                issuer: "https://agents.example.com",
                audience: "https://omnesis.example.com/mcp",
                state: expired ? "expired" : "active",
                agents: [
                    .init(
                        id: "agent-1",
                        person: "maya@example.com",
                        agent: "instance:researcher-1",
                        levelId: "level-notes-capture",
                        beyondConnection: true
                    ),
                    .init(id: "agent-2", person: "maya@example.com", agent: "instance:mail-sorter", levelId: nil),
                    .init(
                        id: "agent-3",
                        person: "jamie@example.com",
                        agent: "instance:planner",
                        levelId: accessCanonicalOverview.levels[0].id
                    ),
                ],
                defaults: [.init(person: "maya@example.com", levelId: accessCanonicalOverview.levels[0].id)]
            )],
            audiences: ["https://omnesis.example.com/mcp", "https://192.0.2.20:7600/mcp"]
        )
    }

    static let accessHook = AccessConnectionHook(
        url: "https://agents.example.com/omnesis",
        host: "agents.example.com",
        lastDeliveryAt: Int64(Date().timeIntervalSince1970 * 1000) - 7_200_000,
        previousSecretSigning: true
    )

    static func accessConnection(_ id: String) -> AccessConnectionDetail {
        AccessConnectionDetail(
            id: id,
            overview: accessConnectedAgentsOverview,
            nowMillis: Int64(Date().timeIntervalSince1970 * 1000)
        )!
    }

    static let integrationDevice = DeviceRecord(
        id: "device-speaker",
        name: "Kitchen speaker",
        kind: "integration",
        pairedAt: 1_700_000_000_000,
        lastSeenAt: 1_700_000_360_000,
        revokedAt: nil,
        accessLevelId: accessCanonicalOverview.levels[0].id
    )
}

@available(iOS 17.0, *)
#Preview("Connect an agent") {
    AgentConnectView(previewModel: PreviewMocks.agentConnectModel(at: .away)).environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Connect an agent — it arrived") {
    AgentConnectView(previewModel: PreviewMocks.agentConnectModel(at: .machine, arrival: true)).environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Set up Claude Code at home") {
    AgentSetupView(model: PreviewMocks.agentConnectModel(at: .home), agentId: "claude-code") { _ in }
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Set up OpenClaw") {
    AgentSetupView(
        model: PreviewMocks.agentConnectModel(at: .away),
        agentId: "openclaw",
        previewPairing: PreviewMocks.agentPairing
    ) { _ in }
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Set up OpenClaw — address not on the certificate") {
    AgentSetupView(
        model: PreviewMocks.agentConnectModel(at: .machine, addresses: PreviewMocks.agentAddressesOnTailscale),
        agentId: "openclaw"
    ) { _ in }
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Connection") {
    NavigationStack {
        AccessConnectionView(
            connectionId: "principal-aurora",
            overview: PreviewMocks.accessConnectedAgentsOverview,
            previewHosts: PreviewMocks.accessHosts()
        )
    }
    .environment(AppStore.preview(statusSnapshot: PreviewMocks.ownerActionsSnapshot))
}

@available(iOS 17.0, *)
#Preview("Agent host") {
    NavigationStack {
        AccessHostView(
            connection: PreviewMocks.accessConnection("principal-aurora"),
            overview: PreviewMocks.accessConnectedAgentsOverview,
            identity: PreviewMocks.accessHosts(),
            previewHook: .init(available: true, hook: PreviewMocks.accessHook)
        )
    }
    .environment(AppStore.preview(statusSnapshot: PreviewMocks.ownerActionsSnapshot))
}
#endif
