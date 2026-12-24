// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The original pairing that owns a durable capture. Tokens, credential
/// generations and selected transport routes may change without changing it.
public struct NotePairingOwner: Codable, Equatable, Sendable {
    public let origin: String
    public let deviceId: String

    public init?(baseURL: URL, deviceId: String) {
        guard !deviceId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              let scheme = components.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = components.host?.lowercased(), !host.isEmpty,
              components.user == nil, components.password == nil else { return nil }
        components.scheme = scheme
        components.host = host
        if components.port == (scheme == "https" ? 443 : 80) { components.port = nil }
        components.path = ""
        components.query = nil
        components.fragment = nil
        guard let origin = components.url?.absoluteString else { return nil }
        self.origin = origin
        self.deviceId = deviceId
    }

    public var metadata: [String: String] {
        ["captureOwnerOrigin": origin, "captureOwnerDeviceId": deviceId]
    }

    public init?(metadata: [String: Any]) {
        guard let origin = metadata["captureOwnerOrigin"] as? String,
              let url = URL(string: origin),
              let deviceId = metadata["captureOwnerDeviceId"] as? String else { return nil }
        self.init(baseURL: url, deviceId: deviceId)
    }
}
