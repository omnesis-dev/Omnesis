// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Mints and stores the Safari extension's web-capture credential. The app's
/// own paired token stays in its Keychain group, which the extension is not
/// entitled to read.
public struct SafariCaptureCredentialProvisioner: Sendable {
    public typealias Request = @Sendable (URLRequest) async throws -> (Data, URLResponse)

    private let pairing: Pairing
    private let store: PairingStore
    private let request: Request

    public init(pairing: Pairing, store: PairingStore, session: URLSessionLike) {
        self.init(pairing: pairing, store: store) { request in
            try await session.data(for: request)
        }
    }

    public init(pairing: Pairing, store: PairingStore, request: @escaping Request) {
        self.pairing = pairing
        self.store = store
        self.request = request
    }

    /// Idempotent for one pairing. A credential the gateway refused, or one
    /// minted for another device or an earlier pairing of this one, is
    /// replaced by a new one; a changed address or trust rule keeps the token.
    /// `isCurrent` is asked before anything is stored, and after the gateway
    /// has answered, so a credential for a pairing that ended or changed
    /// meanwhile is never stored.
    public func ensure(isCurrent: @Sendable () async -> Bool = { true }) async throws {
        guard pairing.url.scheme?.lowercased() == "https" else {
            throw SafariCaptureCredentialError.insecurePairing
        }
        let trust = try pairingTrust()
        if let stored = try SafariCaptureCredentials.stored(keychain: store),
           stored.deviceId == pairing.deviceId,
           stored.generation == pairing.pairingGeneration,
           !stored.token.isEmpty,
           !SafariCaptureCredentials.isRejected(stored, keychain: store) {
            let current = credential(token: stored.token, trust: trust)
            guard current != stored, await isCurrent() else { return }
            try SafariCaptureCredentials.commit(current, keychain: store)
            return
        }

        guard let url = URL(string: "/admin/tokens", relativeTo: pairing.url)?.absoluteURL else {
            throw SafariCaptureCredentialError.insecurePairing
        }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = "POST"
        urlRequest.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        urlRequest.httpBody = try JSONEncoder().encode(
            MintBody(
                deviceId: pairing.deviceId,
                scopes: [SafariCaptureCredentials.scope],
                name: "safari"
            )
        )
        let (data, response) = try await request(urlRequest)
        guard let http = response as? HTTPURLResponse else {
            throw SafariCaptureCredentialError.invalidResponse
        }
        guard (200 ... 299).contains(http.statusCode) else {
            throw SafariCaptureCredentialError.serverError(
                status: http.statusCode,
                body: String(data: data, encoding: .utf8) ?? ""
            )
        }
        guard let minted = try? JSONDecoder().decode(MintResponse.self, from: data),
              minted.deviceId == pairing.deviceId,
              minted.scopes == [SafariCaptureCredentials.scope],
              !minted.token.isEmpty
        else {
            throw SafariCaptureCredentialError.invalidResponse
        }
        guard await isCurrent() else { return }

        try SafariCaptureCredentials.commit(credential(token: minted.token, trust: trust), keychain: store)
    }

    /// The pin and direct addresses the pairing's own transport trusts,
    /// checked for the pairing's TLS mode. A pairing without a verified
    /// connection is refused before anything is asked of the gateway.
    private struct Trust {
        var fingerprint: String?
        var spkiFingerprint: String?
        var directCandidates: [GatewayDirectCandidate]?
    }

    private func pairingTrust() throws -> Trust {
        func pin(_ value: String?) throws -> String {
            guard let value, value.count == 64, value.allSatisfy(\.isHexDigit) else {
                throw SafariCaptureCredentialError.insecurePairing
            }
            return value.lowercased()
        }
        var trust = Trust(directCandidates: pairing.tlsMode.isStrict ? pairing.directCandidates : nil)
        switch pairing.tlsMode {
        case .system:
            break
        case .pinnedLeaf, .pinnedLeafStrict:
            trust.fingerprint = try pin(pairing.fingerprint)
        case .pinnedKeyStrict:
            trust.spkiFingerprint = try pin(pairing.spkiFingerprint)
        case .legacy:
            throw SafariCaptureCredentialError.insecurePairing
        }
        return trust
    }

    /// The credential for this pairing, holding `token`.
    private func credential(token: String, trust: Trust) -> SafariCaptureCredentials.StoredCredential {
        .init(
            url: pairing.url.absoluteString,
            token: token,
            deviceId: pairing.deviceId,
            generation: pairing.pairingGeneration,
            tlsMode: pairing.tlsMode.rawValue,
            fingerprint: trust.fingerprint,
            spkiFingerprint: trust.spkiFingerprint,
            directCandidates: trust.directCandidates
        )
    }

    private struct MintBody: Encodable {
        let deviceId: String
        let scopes: [String]
        let name: String
    }

    private struct MintResponse: Decodable {
        let deviceId: String
        let scopes: [String]
        let token: String
    }
}
