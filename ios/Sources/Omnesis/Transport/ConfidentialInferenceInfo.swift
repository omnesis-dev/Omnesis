// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How a provider preset or backend keeps inference confidential: requests
/// are encrypted to an attested hardware enclave the gateway verifies before
/// sending anything. Mirrors the `confidential` object the gateway serves on
/// presets (`provider`, optional enclave and configuration repository) and on
/// backends (the same plus the verification `state`). Its presence is what
/// marks a provider or backend confidential; an older gateway omits it.
public struct ConfidentialInferenceInfo: Decodable, Equatable, Hashable, Sendable {
    /// The confidential-inference provider (e.g. `"tinfoil"`).
    public let provider: String
    /// A backend's enclave verification state: `verified`, `failed` or
    /// `pending`. Nil on a preset.
    public let state: String?
    public let enclaveUrl: String?
    public let configRepo: String?

    public init(provider: String, state: String? = nil, enclaveUrl: String? = nil, configRepo: String? = nil) {
        self.provider = provider
        self.state = state
        self.enclaveUrl = enclaveUrl
        self.configRepo = configRepo
    }
}
