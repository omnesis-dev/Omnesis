// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The credentials a sign-in needs before it can start.
struct CredentialsAsk: Equatable {
    var providerName: String
    /// With the gateway's own address written in.
    var spec: SourceCredentialsSpec
    var deviceName: String
    /// The provider turned down what it was given: the form opens on its
    /// fields, and the guide to getting them stays one step back.
    var opensOnFields = false

    /// The credentials are the account itself: they go with the sign-in and
    /// are stored by the source once it knows whose they are.
    var isAccount: Bool {
        spec.perAccount == true
    }
}

/// What the sign-in screens drive, whether a source is being added or an
/// account signed in to again.
@MainActor
protocol SignInHost: AnyObject {
    var signIn: SourceSignIn? { get }
    var isSavingCredentials: Bool { get }
    var credentialsProblem: String? { get }
    func submitCredentials(_ fields: [String: String])
    func retrySignIn()
    func changeCredentials()
}

extension AddSourceGateway {
    /// The credentials to ask for before `offer`'s sign-in, or nil when it can
    /// start. A lookup that fails does not stop it: the sign-in says itself
    /// when credentials are missing.
    func credentialsAsk(
        for offer: SourceOffer,
        on device: SourceOffer.Host,
        isAdded: (String) -> Bool
    ) async
        -> CredentialsAsk? {
        guard let spec = offer.credentials,
              let entries = try? await credentialsEntries(deviceId: device.id) else { return nil }
        let entry = entries.first { $0.fileKey == spec.fileKey }
        guard CredentialsNeed.isNeeded(spec, entry: entry, isAdded: isAdded), let entry else { return nil }
        return await ask(entry, on: device)
    }

    /// The credentials the provider keeps under `fileKey`.
    func credentialsAsk(fileKey: String, on device: SourceOffer.Host) async throws -> CredentialsAsk? {
        guard let entry = try await credentialsEntries(deviceId: device.id).first(where: { $0.fileKey == fileKey }) else {
            return nil
        }
        return await ask(entry, on: device)
    }

    private func ask(_ entry: SourceCredentialsEntry, on device: SourceOffer.Host) async -> CredentialsAsk {
        await CredentialsAsk(
            providerName: entry.providerName,
            spec: entry.spec.expanding(gatewayOrigin: gatewayOrigin()),
            deviceName: device.name
        )
    }
}
