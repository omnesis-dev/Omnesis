// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// What the connect guide reads and does, apart from its screens so the logic lane can drive it.
struct AgentConnectService: Sendable {
    var overview: @Sendable () async throws -> AccessOverview
    var relay: @Sendable () async throws -> CloudRelayStatus?
    /// Nil from a gateway that runs no Tailscale device of its own.
    var tailscale: @Sendable () async throws -> AgentTailscaleAddress?
    var allowHome: @Sendable () async throws -> Void
    var certificate: @Sendable () async throws -> Data
    var devices: @Sendable () async throws -> [DeviceRecord]
    var pair: @Sendable (_ repairDeviceId: String?) async throws -> PendingPairing
}

@available(iOS 17.0, *)
@MainActor
@Observable
final class AgentConnectModel {
    private(set) var overview: AccessOverview?
    private(set) var guide: AgentConnectGuide?
    private(set) var arrival = AgentArrival()
    private(set) var loadError: Error?
    var location = AgentLocation.away
    private(set) var allowingHome = false
    private(set) var homeProblem: String?

    /// The address the owner picked at each location; the guide's own choice stands until they do.
    private var picked: [AgentLocation: String] = [:]
    /// The overview as it was when the guide opened, which an arrival is measured against.
    private var baseline: AccessOverview?
    private var relayStatus: CloudRelayStatus?
    private var tailscaleAddress: AgentTailscaleAddress?
    private let service: AgentConnectService?

    init(service: AgentConnectService?) {
        self.service = service
    }

    var addresses: [AgentAddress] {
        guide?.addresses(at: location) ?? []
    }

    var address: AgentAddress? {
        addresses.first { $0.resource == picked[location] } ?? guide?.initialAddress(at: location)
    }

    func pick(_ address: AgentAddress) {
        picked[location] = address.resource
    }

    /// Reads everything the guide shows. A failed relay or Tailscale read keeps the last answer: it only ever adds
    /// an address. The overview is what the guide cannot do without.
    func refresh() async {
        guard let service else { return }
        async let relay = try? service.relay()
        async let tailscale = try? service.tailscale()
        do {
            let overview = try await service.overview()
            relayStatus = await relay ?? relayStatus
            tailscaleAddress = await tailscale ?? tailscaleAddress
            guard !Task.isCancelled else { return }
            apply(overview, relay: relayStatus, tailscale: tailscaleAddress)
        } catch {
            guard !(error is CancellationError), !Task.isCancelled else { return }
            loadError = error
        }
    }

    func apply(_ overview: AccessOverview, relay: CloudRelayStatus? = nil, tailscale: AgentTailscaleAddress? = nil) {
        let opening = baseline == nil
        baseline = baseline ?? overview
        self.overview = overview
        loadError = nil
        guide = overview.oauth.map { oauth in
            AgentConnectGuide(
                oauth: oauth,
                relay: .init(status: relay, oauth: oauth),
                tailscale: .init(device: tailscale, oauth: oauth)
            )
        }
        if opening, let guide { location = guide.initialLocation }
        arrival = AgentArrival.since(baseline ?? overview, now: overview)
    }

    func allowHomeNetwork() async {
        guard let service, !allowingHome else { return }
        allowingHome = true
        homeProblem = nil
        defer { allowingHome = false }
        do {
            try await service.allowHome()
            await refresh()
        } catch {
            homeProblem = accessActionFailure(error, fallback: String(localized: "Couldn't change that. Try again."))
        }
    }

    /// Writes the gateway's certificate where a share sheet can read it, under the name the trust step expects.
    func certificateFile(named name: String) async throws -> URL {
        guard let service else { throw GatewayClient.Error.invalidResponse }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(name)
        try await service.certificate().write(to: file, options: .atomic)
        return file
    }

    func reconnectableDevices(harness: String) async -> [DeviceRecord] {
        // Without the list the code pairs a machine as usual, which a connected one still reconnects through.
        await agentReconnectableDevices((try? service?.devices()) ?? [], harness: harness)
    }

    func createPairingCode(repairing device: DeviceRecord?) async throws -> PendingPairing {
        guard let service else { throw GatewayClient.Error.invalidResponse }
        return try await service.pair(device?.id)
    }
}
