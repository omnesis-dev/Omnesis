// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// What the gateway says about a paired device beyond its name: the build it
// runs and the update the gateway can ask of it, whether it can still trust
// the gateway, how it is notified, and what revoking it stops.

/// The gateway's verdict on updating a device: `current`, `update`, or
/// `refused` with the reason it will not command the device.
public struct DeviceUpdateDisposition: Decodable, Equatable, Hashable, Sendable {
    public let kind: String
    public var code: String?
    public var reason: String?

    public init(kind: String, code: String? = nil, reason: String? = nil) {
        self.kind = kind
        self.code = code
        self.reason = reason
    }
}

/// Whether a device can follow the gateway's certificate: `stranded` or
/// `pinned-renews` when it cannot.
public struct DeviceTlsTrust: Decodable, Equatable, Hashable, Sendable {
    public let status: String
    public var rotatedAt: String?
    public var renewsAt: String?
    public var remedy: String?
    /// Updating the device lets it follow the renewal.
    public var updateFollows: Bool?
}

public struct DeviceAgentAuthorization: Decodable, Equatable, Hashable, Sendable {
    public var status: String?
}

public struct DevicePushPlan: Decodable, Equatable, Hashable, Sendable {
    public var reasonCode: String?
}

/// The owner let this phone's notifications go through the relay. `grantedAt`
/// is Unix ms.
public struct DeviceRelayConsent: Decodable, Equatable, Hashable, Sendable {
    public var appId: String?
    public var grantedAt: Double?
}

/// What revoking an agent device stops, bound to the revoke by `fingerprint`.
public struct DeviceRevocationImpact: Decodable, Equatable, Hashable, Sendable {
    public struct Credential: Decodable, Equatable, Hashable, Sendable {
        public var principalName: String?
        public var credentialLabel: String?
    }

    public var fingerprint: String?
    public var corpusCredentials: [Credential]?
}

/// What became of one device's update request. It never says the device runs
/// the new build; its version does.
public struct FleetUpdateOutcome: Decodable, Equatable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let state: String
    public var detail: String?

    public var declined: Bool {
        state == "refused" || state == "failed"
    }
}

public struct FleetUpdateResponse: Decodable, Equatable, Sendable {
    public var targetVersion: String?
    public let devices: [FleetUpdateOutcome]
}

/// Another program runs this gateway and depends on parts of its setup, from
/// `/status`.
public struct ManagedInstallation: Decodable, Equatable, Sendable {
    public struct Item: Decodable, Equatable, Sendable {
        public let kind: String
        public var id: String?

        public init(kind: String, id: String? = nil) {
            self.kind = kind
            self.id = id
        }
    }

    public var managerId: String?
    public let by: String
    public let owns: [Item]

    public init(managerId: String? = nil, by: String, owns: [Item]) {
        self.managerId = managerId
        self.by = by
        self.owns = owns
    }

    /// Whether the device must stay paired: revoking it or its tokens is
    /// refused.
    public func keepsDevicePaired(_ deviceId: String) -> Bool {
        owns.contains { $0.kind == "device" && $0.id == deviceId }
    }
}

extension AdminClient {
    /// GET `/admin/fleet/target` — the version a commanded device is told to
    /// reach.
    public func fleetUpdateTarget() async throws -> String {
        struct Target: Decodable { let targetVersion: String }
        let (data, _) = try await dispatch(method: "GET", path: "/admin/fleet/target", body: nil, fresh: true)
        return try decodeOrThrow(Target.self, from: data).targetVersion
    }

    /// POST `/admin/fleet/update` — ask these devices to update themselves.
    public func requestFleetUpdate(deviceIds: [String]) async throws -> FleetUpdateResponse {
        let (data, _) = try await dispatch(
            method: "POST", path: "/admin/fleet/update", body: encoder.encode(["deviceIds": deviceIds])
        )
        return try decodeOrThrow(FleetUpdateResponse.self, from: data)
    }

    /// DELETE `/admin/devices/:id` bound to the revocation impact the owner
    /// reviewed: 409 `DEVICE_REVOCATION_IMPACT_CHANGED` when it moved since.
    public func revokeDevice(id: String, impactFingerprint: String?) async throws {
        guard let impactFingerprint else { return try await revokeDevice(id: id) }
        _ = try await dispatch(
            method: "DELETE",
            path: "/admin/devices/\(percentEncode(id))?impactFingerprint=\(percentEncode(impactFingerprint))",
            body: nil
        )
    }

    /// DELETE `/admin/devices/:id/push-relay-consent` — its notifications
    /// stop going through the relay.
    public func withdrawRelayPushConsent(deviceId: String) async throws {
        _ = try await dispatch(
            method: "DELETE", path: "/admin/devices/\(percentEncode(deviceId))/push-relay-consent", body: nil
        )
    }

    /// DELETE `/admin/cloud-relay/trusted-sign-ins/:id` — devices signing in
    /// with it wait for approval again.
    public func stopTrustingSignIn(id: String) async throws {
        _ = try await dispatch(
            method: "DELETE", path: "/admin/cloud-relay/trusted-sign-ins/\(percentEncode(id))", body: nil
        )
    }
}
