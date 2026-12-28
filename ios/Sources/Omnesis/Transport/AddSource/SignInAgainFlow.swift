// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// Signing in again to an account whose sources are already there.
@MainActor
@Observable
final class SignInAgainFlow: SignInHost {
    enum Stage: Equatable {
        case working(String)
        /// Nothing can run the sign-in while its computer is offline.
        case offline
        case credentials(CredentialsAsk)
        case signIn
        case signInFailed(SourceSignIn.Problem)
        /// The browser was signed in to another account.
        case wrongAccount(String)
        case done(SignInRecord)
        case failed(String)
    }

    let group: SignInAgainGroup
    private(set) var stage: Stage
    private(set) var signIn: SourceSignIn?
    private(set) var isSavingCredentials = false
    private(set) var credentialsProblem: String?
    private(set) var offer: SourceOffer?
    private(set) var deviceName: String

    @ObservationIgnored private let gateway: AddSourceGateway
    @ObservationIgnored private let onChange: () -> Void
    @ObservationIgnored private var hasLeft = false
    @ObservationIgnored private var accountCredentials: [String: String]?

    init(
        group: SignInAgainGroup,
        deviceName: String,
        gateway: AddSourceGateway,
        onChange: @escaping () -> Void = {}
    ) {
        self.group = group
        self.deviceName = deviceName
        self.gateway = gateway
        self.onChange = onChange
        stage = .working(AddSourceCopy.starting)
    }

    /// A flow stopped at one stage, for previews.
    convenience init(
        group: SignInAgainGroup,
        deviceName: String,
        offer: SourceOffer,
        gateway: AddSourceGateway,
        showing stage: Stage,
        signIn: SourceSignIn? = nil
    ) {
        self.init(group: group, deviceName: deviceName, gateway: gateway)
        self.offer = offer
        self.stage = stage
        self.signIn = signIn
    }

    var providerName: String {
        offer?.provider.name ?? group.providerType.capitalized
    }

    private var host: SourceOffer.Host {
        SourceOffer.Host(id: group.deviceId, name: deviceName)
    }

    /// Finds the source's sign-in on its computer and starts it.
    func start() async {
        guard offer == nil, !hasLeft else { return }
        SetupInProgress.begin(self)
        stage = .working(AddSourceCopy.starting)
        do {
            let offers = try await gateway.sourceOffers()
            guard !hasLeft else { return }
            guard let offer = offers.first(where: { $0.id == group.sourceType }),
                  offer.hosts.contains(where: { $0.id == group.deviceId }) else {
                stage = .offline
                return
            }
            self.offer = offer
            deviceName = offer.hosts.first { $0.id == group.deviceId }?.name ?? deviceName
            runSignIn()
        } catch {
            if !hasLeft { stage = .failed(AddSourceFailure.message(for: error)) }
        }
    }

    /// Tries again from wherever it stopped.
    func retrySignIn() {
        accountCredentials = nil
        if offer == nil {
            Task { await start() }
        } else {
            runSignIn()
        }
    }

    /// Leaves the flow, and stops a sign-in that is still running.
    func leave() {
        hasLeft = true
        SetupInProgress.end(self)
        signIn?.cancel()
    }

    private func runSignIn() {
        guard let offer, !hasLeft else { return }
        let signIn = SourceSignIn(gateway: gateway)
        self.signIn = signIn
        stage = .signIn
        let request = SignInRequest(
            sourceType: offer.id,
            deviceId: group.deviceId,
            accountId: group.accountId,
            credentials: accountCredentials
        )
        Task { [weak self] in
            let outcome = await signIn.run(request, acceptsAuthCode: offer.acceptsAuthCode)
            guard let self, self.signIn === signIn, !hasLeft else { return }
            self.signIn = nil
            await settle(outcome)
        }
    }

    private func settle(_ outcome: SourceSignIn.Outcome) async {
        switch outcome {
        case .cancelled: break
        case .failed(let problem):
            if let fileKey = problem.missingCredentials {
                await askForCredentials(fileKey)
            } else {
                stage = .signInFailed(problem)
            }
        case .finished(let record):
            guard record.accountIds.contains(group.accountId) else {
                stage = record.accountIds.isEmpty
                    ? .signInFailed(.init(message: AddSourceCopy.signInFailed))
                    : .wrongAccount(record.accountIds.joined(separator: ", "))
                return
            }
            await finish(record)
        }
    }

    private func finish(_ record: SignInRecord) async {
        stage = .working(AddSourceCopy.refreshing)
        do {
            try await gateway.finishSigningInAgain(
                deviceId: group.deviceId, providerType: group.providerType, accountId: group.accountId
            )
            onChange()
            stage = .done(record)
        } catch {
            stage = .failed(AddSourceFailure.message(for: error))
        }
    }

    // MARK: - Credentials

    func changeCredentials() {
        guard let fileKey = offer?.credentials?.fileKey else { return }
        Task { await askForCredentials(fileKey, again: true) }
    }

    private func askForCredentials(_ fileKey: String, again: Bool = false) async {
        stage = .working(AddSourceCopy.checking)
        do {
            var ask = try await gateway.credentialsAsk(fileKey: fileKey, on: host)
            guard !hasLeft else { return }
            ask?.opensOnFields = again
            stage = ask.map { .credentials($0) } ?? .failed(AddSourceCopy.errorFallback)
        } catch {
            if !hasLeft { stage = .failed(AddSourceFailure.message(for: error)) }
        }
    }

    func submitCredentials(_ fields: [String: String]) {
        guard case .credentials(let ask) = stage, !isSavingCredentials else { return }
        credentialsProblem = nil
        if ask.isAccount {
            accountCredentials = fields
            runSignIn()
            return
        }
        isSavingCredentials = true
        Task {
            defer { isSavingCredentials = false }
            do {
                try await gateway.saveCredentials(fileKey: ask.spec.fileKey, deviceId: group.deviceId, fields: fields)
                runSignIn()
            } catch {
                credentialsProblem = AddSourceFailure.message(for: error)
            }
        }
    }
}
