// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Display projection of a resolved model assignment — what the UI
/// shows for "which model is configured for this role" / "which model
/// answers now". Computed server-side via `resolveModelDisplay`; mirrors
/// `ModelDisplay` in `@omnesis/core/models/provider-brands.ts`. Served
/// by `GET /agent/model` (current agent model) and inside the
/// `assignmentDisplays` map of `GET /admin/models`.
public struct ModelDisplay: Decodable, Equatable, Sendable {
    /// Provider brand id (a `PROVIDER_BRANDS` key) — drives `ProviderIcon`.
    public let providerId: String
    /// Human-readable provider label, from the brand registry.
    public let providerLabel: String
    /// Friendly model name (catalog display name, else the raw model id).
    public let modelName: String
    /// Whether the assignment is currently usable (file present / key set).
    public let available: Bool
    /// True when something is configured for this role; false when the
    /// role is unresolved / disabled.
    public let configured: Bool
    /// True when the model runs on a confidential backend: requests reach it
    /// only encrypted, through a hardware enclave the gateway has verified.
    /// Absent on older gateways and ordinary backends → false.
    public let confidential: Bool

    public init(
        providerId: String,
        providerLabel: String,
        modelName: String,
        available: Bool,
        configured: Bool,
        confidential: Bool = false
    ) {
        self.providerId = providerId
        self.providerLabel = providerLabel
        self.modelName = modelName
        self.available = available
        self.configured = configured
        self.confidential = confidential
    }

    private enum CodingKeys: String, CodingKey {
        case providerId, providerLabel, modelName, available, configured, confidential
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        providerId = try values.decode(String.self, forKey: .providerId)
        providerLabel = try values.decode(String.self, forKey: .providerLabel)
        modelName = try values.decode(String.self, forKey: .modelName)
        available = try values.decode(Bool.self, forKey: .available)
        configured = try values.decode(Bool.self, forKey: .configured)
        confidential = try values.decodeIfPresent(Bool.self, forKey: .confidential) ?? false
    }
}

extension CapabilityMeta {
    /// The effective model can match an explicit override, so use the saved assignment.
    public func followsAgent(in overview: ModelsOverview) -> Bool {
        fallbackRole == "agent" && overview.modelSettings[role]?.assignment == nil
    }
}
