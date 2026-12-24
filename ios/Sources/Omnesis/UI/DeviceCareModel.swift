// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// How an action on a device ended.
struct DeviceCareAnswer: Equatable {
    let ok: Bool
    let text: String
}

/// Looks after paired devices: updates them, checks their health, and takes
/// back what they were given. The list itself belongs to the screen.
@available(iOS 17.0, *)
@MainActor
@Observable
final class DeviceCareModel {
    /// The version an update moves a device to; nil while unknown, and
    /// nothing is offered then.
    private(set) var target: String?
    /// The latest health check of each device; nil on a gateway that has none
    /// to give.
    private(set) var health: [String: DeviceDoctorEntry]?
    /// A health check is being asked for.
    private(set) var asking = false
    /// Bumped around every request for a check, so a read that overlapped it
    /// is dropped.
    @ObservationIgnored private var healthGeneration = 0

    init(target: String? = nil, health: [String: DeviceDoctorEntry]? = nil) {
        self.target = target
        self.health = health
    }

    var checksOutstanding: Bool {
        health?.values.contains(where: \.outstanding) == true
    }

    /// Reads what the cards need. A gateway that lacks a route simply has
    /// nothing to offer for it.
    func refresh(_ client: AdminClient) async {
        if let known = try? await client.fleetUpdateTarget() { target = known }
        await refreshHealth(client)
    }

    func refreshHealth(_ client: AdminClient) async {
        let generation = healthGeneration
        guard let entries = try? await client.fleetDoctor(), generation == healthGeneration else { return }
        health = Dictionary(entries.map { ($0.deviceId, $0) }) { $1 }
    }

    /// Ask one device for a health check, or every device that can run one
    /// when `deviceId` is nil.
    func runHealth(_ deviceId: String?, client: AdminClient) async throws -> DeviceCareAnswer? {
        guard !asking else { return nil }
        asking = true
        healthGeneration += 1
        defer {
            asking = false
            healthGeneration += 1
        }
        let entries = try await client.runFleetDoctor(deviceIds: deviceId.map { [$0] })
        health = (health ?? [:]).merging(entries.map { ($0.deviceId, $0) }) { $1 }
        guard deviceId == nil else { return nil }
        let asked = entries.contains(where: \.outstanding)
        return DeviceCareAnswer(ok: asked, text: asked ? DeviceCareCopy.healthAsked : DeviceCareCopy.healthNoneAvailable)
    }

    /// Asked is not updated: the version on the device's card tells that.
    func update(_ devices: [DeviceRecord], client: AdminClient) async throws -> DeviceCareAnswer {
        let outcomes = try await client.requestFleetUpdate(deviceIds: devices.map(\.id)).devices
        var lines = outcomes.filter(\.declined).map { "\($0.name): \($0.detail ?? $0.state)" }
        let ok = lines.isEmpty
        let asked = outcomes.filter { !$0.declined }.map(\.name)
        if !asked.isEmpty { lines.append(DeviceCareCopy.updateAsked(asked.joined(separator: ", "))) }
        return DeviceCareAnswer(ok: ok, text: lines.joined(separator: "\n"))
    }

    /// Revoke a device as its owner reviewed it. A gateway whose answer to
    /// "what does this stop" moved since refuses, and says to look again.
    func revoke(
        _ device: DeviceRecord, stopTrusting signIn: TrustedSignIn?, client: AdminClient
    ) async throws
        -> DeviceCareAnswer {
        do {
            try await client.revokeDevice(id: device.id, impactFingerprint: RevocationReview(device).fingerprint)
        } catch let error as GatewayClient.Error where error.gatewayCode == "DEVICE_REVOCATION_IMPACT_CHANGED" {
            return DeviceCareAnswer(ok: false, text: DeviceCareCopy.revokeChanged)
        }
        if let signIn {
            do {
                try await client.stopTrustingSignIn(id: signIn.id)
            } catch {
                let text = DeviceCareCopy.revokeStillTrusts(label: signIn.label, error: gatewayActionError(error))
                return DeviceCareAnswer(ok: false, text: text)
            }
        }
        return DeviceCareAnswer(ok: true, text: "Revoked \(device.name).")
    }

    func withdrawRelay(_ device: DeviceRecord, client: AdminClient) async throws -> DeviceCareAnswer {
        try await client.withdrawRelayPushConsent(deviceId: device.id)
        return DeviceCareAnswer(ok: true, text: DeviceCareCopy.withdrawn(device.name))
    }
}
