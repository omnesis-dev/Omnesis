// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The service the owner lets decide pending privacy approvals.
public struct ApprovalHookSettings: Decodable, Equatable, Sendable {
    public let enabled: Bool
    public let url: String?
    /// The PEM key the service signs decisions with; nil when it holds only the bearer credential.
    public let publicKey: String?

    public init(enabled: Bool, url: String?, publicKey: String?) {
        self.enabled = enabled
        self.url = url
        self.publicKey = publicKey
    }

    public static let off = ApprovalHookSettings(enabled: false, url: nil, publicKey: nil)
}

/// Saved settings with the credential the gateway shows only once.
public struct ApprovalHookGrant: Decodable, Equatable, Sendable {
    public let settings: ApprovalHookSettings
    public let bearerToken: String

    private enum CodingKeys: String, CodingKey { case bearerToken }

    public init(settings: ApprovalHookSettings, bearerToken: String) {
        self.settings = settings
        self.bearerToken = bearerToken
    }

    public init(from decoder: Decoder) throws {
        settings = try ApprovalHookSettings(from: decoder)
        bearerToken = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .bearerToken)
    }
}

/// The approval hook. Saving it and rotating its credential need the owner's passkey where the
/// gateway holds one; turning it off never does.
extension PrivacyClient {
    private static let approvalHookPath = "/admin/privacy/approval-hook"

    public func approvalHook() async throws -> ApprovalHookSettings {
        let (data, _) = try await dispatch(method: "GET", path: Self.approvalHookPath, body: nil)
        return try decodeOrThrow(ApprovalHookSettings.self, from: data)
    }

    public func saveApprovalHook(
        url: String,
        publicKey: String?,
        stepUp: @escaping GatewayStepUp.Confirm
    ) async throws
        -> ApprovalHookGrant {
        var fields = ["url": url]
        fields["publicKey"] = publicKey
        let (data, _) = try await dispatch(
            method: "PUT",
            path: Self.approvalHookPath,
            body: JSONEncoder().encode(fields),
            stepUp: stepUp
        )
        return try decodeOrThrow(ApprovalHookGrant.self, from: data)
    }

    public func rotateApprovalHook(stepUp: @escaping GatewayStepUp.Confirm) async throws -> ApprovalHookGrant {
        let (data, _) = try await dispatch(
            method: "POST",
            path: "\(Self.approvalHookPath)/rotate",
            body: nil,
            stepUp: stepUp
        )
        return try decodeOrThrow(ApprovalHookGrant.self, from: data)
    }

    public func disableApprovalHook() async throws {
        _ = try await dispatch(method: "DELETE", path: Self.approvalHookPath, body: nil)
    }
}
