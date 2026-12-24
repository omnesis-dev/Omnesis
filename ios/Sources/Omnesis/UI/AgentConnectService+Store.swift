// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import Foundation

@available(iOS 17.0, *)
extension AppStore {
    /// The connect guide's reads and actions on the paired gateway, or nil before there is one.
    var agentConnectService: AgentConnectService? {
        guard let access, let admin else { return nil }
        let hasTailscaleDevice = statusSnapshot?.tailscaleEmbed == true
        return AgentConnectService(
            overview: { try await access.overview() },
            relay: {
                do {
                    return try await admin.cloudRelayStatus()
                } catch GatewayClient.Error.notFound {
                    return nil
                }
            },
            tailscale: { hasTailscaleDevice ? try await access.agentTailscaleAddress() : nil },
            allowHome: { try await access.allowHomeNetworkAgents(stepUp: StepUpSystemBrowser.confirm) },
            certificate: { try await access.gatewayCertificate() },
            devices: { try await admin.listDevices() },
            pair: { repairDeviceId in
                try await admin.createPairing(kind: "agent", repairDeviceId: repairDeviceId, stepUp: StepUpSystemBrowser.confirm)
            }
        )
    }
}
#endif
