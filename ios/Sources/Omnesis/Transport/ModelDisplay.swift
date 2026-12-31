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
    /// Matches CAPABILITY_TO_CATALOG on the gateway. Activating a catalog entry
    /// always targets the original capability, even when it shares Agent’s catalog.
    static let imageDescriptionsRole = "image-captioner"

    /// Whether the downloadable models can do `role`: they read no pictures.
    public static func offersLocalModels(for role: String) -> Bool {
        role != imageDescriptionsRole
    }

    public static func catalogRole(for role: String) -> String? {
        switch role {
        case "embedder": "embed"
        case "agent", "privacy-reviewer", "background-agent", "watch-compiler", "watch-judge", "entailment-verifier",
             imageDescriptionsRole: "agent"
        case "transcriber": "transcribe"
        default: nil
        }
    }

    /// Older gateways already defaulted the Watch compiler to Agent.
    public var defaultsToAgent: Bool {
        fallbackRole == "agent" || (fallbackRole == nil && role == "watch-compiler")
    }

    /// Why the model chosen for this, or the default it follows, cannot be used at all: its backend was removed, say,
    /// or a Responses-only model was picked for the Watch judge. It needs attention though no model can be displayed.
    public func unresolvedModelReason(in overview: ModelsOverview) -> String? {
        guard let resolved = overview.inference.assignments[role], resolved.kind == "unresolved",
              let reason = resolved.reason, !reason.isEmpty else { return nil }
        return reason
    }

    /// The effective model can match an explicit override, so use the saved assignment.
    public func followsAgent(in overview: ModelsOverview) -> Bool {
        defaultsToAgent && overview.modelSettings[role]?.assignment == nil
    }

    public func modelChoiceLabel(in overview: ModelsOverview) -> String? {
        guard overview.modelSettings[role] != nil, followsAgent(in: overview) else { return nil }
        guard overview.assignmentDisplays[role]?.available == true else {
            return String(localized: "The Agent model is unavailable for this capability.")
        }
        return String(localized: "Uses the Agent model")
    }
}
