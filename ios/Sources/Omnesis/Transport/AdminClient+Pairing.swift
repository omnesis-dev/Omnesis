// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension AdminClient {
    /// POST `/admin/devices/pair` — mint a one-time pairing code (default
    /// 10-min TTL) for a device kind; the gateway grants that kind's
    /// canonical scopes. The new device exchanges the code for a real token
    /// via the public `POST /devices/pair`. Returns the code + its expiry.
    /// `name` and `accessLevelId` are for an integration: what it is called and
    /// the access level its questions are answered under.
    public func createPairing(
        kind: String,
        repairDeviceId: String? = nil,
        name: String? = nil,
        accessLevelId: String? = nil,
        stepUp: GatewayStepUp.Confirm? = nil
    ) async throws
        -> PendingPairing {
        struct Body: Encodable {
            let kind: String
            let repairDeviceId: String?
            let name: String?
            let accessLevelId: String?
        }
        let body = try encoder.encode(
            Body(kind: kind, repairDeviceId: repairDeviceId, name: name, accessLevelId: accessLevelId)
        )
        let (data, _) = try await dispatch(method: "POST", path: "/admin/devices/pair", body: body, stepUp: stepUp)
        return try decodeOrThrow(PendingPairing.self, from: data)
    }
}
