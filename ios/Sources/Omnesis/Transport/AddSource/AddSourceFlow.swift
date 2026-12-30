// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// Adding one source, from picking it in the catalogue to what came of it.
@MainActor
@Observable
final class AddSourceFlow: SignInHost {
    enum Stage: Equatable {
        case working(String)
        /// Set up from the source's own companion app.
        case guide(SourceSetupGuide?)
        case join(ListedSource, hostName: String, candidates: [HostDevice], members: [HostDevice])
        case configure(ListedSource, members: [HostDevice])
        case enable(ListedSource, mode: String)
        case exclusive(ListedSource, hostName: String)
        case paused(ListedSource, hostName: String)
        /// No connected computer can read it yet.
        case noComputer
        case pickComputer([SourceOffer.Host])
        case form
        case choose(AccountOffer)
        case credentials(CredentialsAsk)
        case signIn
        case signInFailed(SourceSignIn.Problem)
        case done(AddSourceReport)
        case notice(String)
        case failed(String)
    }

    /// Changing one computer's part in a source that exists already.
    private struct MemberChange {
        let source: ListedSource
        let isJoin: Bool
    }

    private(set) var offer: SourceOffer
    private(set) var stage: Stage
    private(set) var device: SourceOffer.Host?
    private(set) var signIn: SourceSignIn?
    private(set) var isCheckingForm = false
    private(set) var isSavingCredentials = false
    private(set) var credentialsProblem: String?
    /// Why the computer that was picked cannot be used.
    private(set) var pickProblem: String?
    var form: AddSourceForm

    @ObservationIgnored private let gateway: AddSourceGateway
    @ObservationIgnored private var catalogue: SourceCatalogue
    /// Called when the sources the gateway lists have changed.
    @ObservationIgnored private let onChange: () -> Void
    @ObservationIgnored private var hosts: [SourceOffer.Host] = []
    @ObservationIgnored private var memberChange: MemberChange?
    /// The computer that takes the source on once its mode is enabled.
    @ObservationIgnored private var joinAfterEnabling: SourceOffer.Host?
    @ObservationIgnored private var runningIds: Set<String> = []
    /// The values and settings the add goes ahead with.
    @ObservationIgnored private var params: [String: String] = [:]
    @ObservationIgnored private var settings: [String: JSONValue] = [:]
    @ObservationIgnored private var accountCredentials: [String: String]?
    @ObservationIgnored private var signedIn: SignInRecord?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var hasLeft = false

    init(
        offer: SourceOffer,
        catalogue: SourceCatalogue,
        gateway: AddSourceGateway,
        onChange: @escaping () -> Void = {}
    ) {
        self.offer = offer
        self.catalogue = catalogue
        self.gateway = gateway
        self.onChange = onChange
        form = AddSourceForm(memberOf: offer)
        stage = .working(AddSourceCopy.checking)
    }

    /// A flow stopped at one stage, for previews.
    convenience init(
        offer: SourceOffer,
        gateway: AddSourceGateway,
        showing stage: Stage,
        device: SourceOffer.Host? = nil,
        form: AddSourceForm? = nil,
        signIn: SourceSignIn? = nil
    ) {
        self.init(offer: offer, catalogue: SourceCatalogue(offers: [offer]), gateway: gateway)
        self.stage = stage
        self.device = device
        self.signIn = signIn
        if let form { self.form = form }
        hasStarted = true
    }

    @ObservationIgnored private var hasStarted = false

    /// Opens the stage the source's present state calls for.
    func start() {
        guard !hasStarted else { return }
        hasStarted = true
        SetupInProgress.begin(self)
        if offer.hasSetupGuide {
            stage = .guide(offer.setupGuide)
            return
        }
        show(catalogue.state(of: offer))
    }

    private func show(_ state: SourceSetupState) {
        switch state {
        case .add: pick(from: offer.hosts)
        case .accounts(_, _, let free): pick(from: free ?? offer.hosts)
        case .paused(let source, let hostName): stage = .paused(source, hostName: hostName)
        case .join(let source, let hostName, let candidates, let members):
            stage = .join(source, hostName: hostName, candidates: candidates, members: members)
        case .enable(let source, _, let mode): stage = .enable(source, mode: mode)
        case .exclusive(let source, let hostName): stage = .exclusive(source, hostName: hostName)
        case .configure(let source, _, let members): stage = .configure(source, members: members)
        case .configured(_, let hostName): stage = .notice(AddSourceCopy.alreadySetUp(offer.name, hostName))
        }
    }

    /// Leaves the flow, and stops a sign-in that is still running.
    func leave() {
        hasLeft = true
        SetupInProgress.end(self)
        signIn?.cancel()
        work?.cancel()
    }

    /// Runs one request at a time, and drops what comes back after leaving.
    private func perform(_ stageWhileWorking: Stage?, _ action: @escaping @MainActor () async throws -> Stage?) {
        guard work == nil, !hasLeft else { return }
        if let stageWhileWorking { stage = stageWhileWorking }
        work = Task { [weak self] in
            let next: Stage?
            do {
                next = try await action()
            } catch {
                next = .failed(AddSourceFailure.message(for: error))
            }
            guard let self else { return }
            work = nil
            guard !hasLeft, let next else { return }
            go(to: next)
        }
    }

    private func go(to next: Stage) {
        stage = next
        if next == .signIn { runSignIn() }
    }

    // MARK: - Choosing a computer

    private func pick(from hosts: [SourceOffer.Host]) {
        self.hosts = hosts
        if hosts.isEmpty {
            stage = .noComputer
        } else if hosts.count == 1 {
            use(hosts[0])
        } else {
            stage = .pickComputer(hosts)
        }
    }

    /// Asks again which computers can read the source, and goes on once one
    /// can. A gateway that does not answer leaves the page waiting.
    func lookForComputer() async {
        guard stage == .noComputer, let latest = try? await gateway.catalogue() else { return }
        guard stage == .noComputer, !hasLeft, let found = latest.offers.first(where: { $0.id == offer.id }) else { return }
        offer = found
        catalogue = latest
        show(catalogue.state(of: found))
    }

    /// Goes on with the source on `host`.
    func use(_ host: SourceOffer.Host) {
        pickProblem = nil
        perform(.working(AddSourceCopy.checking)) { [self] in
            do {
                runningIds = try await gateway.runningSourceIds(deviceId: host.id)
            } catch {
                let problem = AddSourceFailure.message(for: error)
                guard hosts.count > 1 else { return .failed(problem) }
                pickProblem = problem
                return .pickComputer(hosts)
            }
            device = host
            form = AddSourceForm(adding: offer, on: catalogue.devices.first { $0.id == host.id })
            return form.isEmpty ? try await afterForm() : .form
        }
    }
}

// MARK: - A source that exists already

extension AddSourceFlow {
    func join(_ source: ListedSource, from device: HostDevice) {
        change(MemberChange(source: source, isJoin: true), on: device)
    }

    func configure(_ source: ListedSource, on device: HostDevice) {
        change(MemberChange(source: source, isJoin: false), on: device)
    }

    private func change(_ change: MemberChange, on device: HostDevice) {
        guard work == nil else { return }
        self.device = SourceOffer.Host(id: device.id, name: device.name)
        memberChange = change
        form = AddSourceForm(memberOf: offer)
        if form.isEmpty {
            perform(.working(AddSourceCopy.adding)) { [self] in try await apply(change) }
        } else {
            stage = .form
        }
    }

    private func apply(_ change: MemberChange) async throws -> Stage? {
        guard let device else { return nil }
        let source = change.source
        guard change.isJoin else {
            try await gateway.changeMemberParams(sourceId: source.id, deviceId: device.id, params: form.params)
            onChange()
            return .done(.single(AddSourceCopy.updatedTitle(device.name), AddSourceCopy.updatedTail))
        }
        try await gateway.joinSource(sourceId: source.id, deviceId: device.id, params: form.params)
        onChange()
        var report = AddSourceReport()
        report.join(named(source.id), by: device, mode: source.multiDeviceMode)
        return .done(report)
    }

    func enable(_ source: ListedSource, mode: String) {
        perform(.working(AddSourceCopy.checking)) { [self] in
            try await gateway.changeMode(sourceId: source.id, mode: mode)
            onChange()
            if let device = joinAfterEnabling { return await join(source, by: device, afterEnabling: mode) }
            catalogue.sources = try await gateway.listedSources()
            switch catalogue.state(of: offer) {
            case .join(let source, let hostName, let candidates, let members):
                return .join(source, hostName: hostName, candidates: candidates, members: members)
            case .configure(let source, _, let members):
                return .configure(source, members: members)
            default:
                return .notice(AddSourceCopy.nowShared(named(source.id)))
            }
        }
    }

    private func join(_ source: ListedSource, by device: SourceOffer.Host, afterEnabling mode: String) async -> Stage {
        var report = signInReport()
        do {
            try await gateway.joinSource(sourceId: source.id, deviceId: device.id, params: memberParams)
            onChange()
            report.join(named(source.id), by: device, mode: mode)
        } catch {
            report.lines.append(.init(title: AddSourceCopy.nowShared(named(source.id))))
            report.refuse(named(source.id), AddSourceFailure.message(for: error))
        }
        return .done(report)
    }

    func resume(_ source: ListedSource, hostName: String) {
        perform(.working(AddSourceCopy.checking)) { [self] in
            try await gateway.resumeSource(sourceId: source.id)
            onChange()
            return .done(.single(AddSourceCopy.resumedTitle(named(source.id)), AddSourceCopy.resumedTail(hostName)))
        }
    }
}

// MARK: - The form, and the accounts it leads to

extension AddSourceFlow {
    /// Checks the form here and on the computer, then goes on.
    func submitForm() {
        guard work == nil else { return }
        form.problems = form.localProblems()
        guard form.problems.isEmpty, let device else { return }
        isCheckingForm = true
        perform(nil) { [self] in
            var problems: [String: String] = [:]
            for check in form.checks {
                do {
                    problems[check.name] = try await gateway.objection(
                        toParam: check.name, value: check.value, offerId: offer.id, deviceId: device.id
                    )
                } catch {
                    problems[check.name] = AddSourceFailure.message(for: error)
                }
            }
            isCheckingForm = false
            form.problems = problems
            guard problems.isEmpty, !hasLeft else { return nil }
            if let memberChange {
                stage = .working(AddSourceCopy.adding)
                return try await apply(memberChange)
            }
            return try await afterForm()
        }
    }

    private func afterForm() async throws -> Stage? {
        guard let device else { return nil }
        params = form.params
        settings = form.chosenSettings
        if offer.hasDiscover, offer.hasAuthFlow || offer.authType == "local" { return try await discover(on: device) }
        if offer.hasAuthFlow { return await beforeSignIn(on: device) }
        stage = .working(AddSourceCopy.adding)
        guard offer.authType == "local", offer.hasResolveAccountId else { return await register(["local"]) }
        let account = try await gateway.resolveAccount(offerId: offer.id, deviceId: device.id, params: params)
        return await register([account])
    }

    // MARK: - Accounts

    private func discover(on device: SourceOffer.Host) async throws -> Stage? {
        stage = .working(AddSourceCopy.discovering(offer.name))
        let accounts: [String]
        do {
            accounts = try await gateway.discoverAccounts(offerId: offer.id, deviceId: device.id)
        } catch {
            guard offer.hasAuthFlow else { throw error }
            return await beforeSignIn(on: device)
        }
        let added = accounts.filter { runningIds.contains("\(offer.id):\($0)") }
        let fresh = accounts.filter { !added.contains($0) }
        if !fresh.isEmpty { return .choose(AccountOffer(fresh: fresh, alreadyAdded: added, isFromSignIn: false)) }
        if offer.hasAuthFlow { return await beforeSignIn(on: device) }
        return accounts.isEmpty
            ? .failed(AddSourceCopy.notFound(offer.name, device.name))
            : .notice(AddSourceCopy.allAdded(offer.name, device.name))
    }

    /// Adds the accounts the person ticked.
    func add(_ accounts: [String]) {
        guard !accounts.isEmpty else { return }
        perform(.working(AddSourceCopy.adding)) { [self] in await register(accounts) }
    }

    /// Signs in to an account other than the ones offered.
    func connectDifferentAccount() {
        guard let device else { return }
        perform(.working(AddSourceCopy.starting)) { [self] in await beforeSignIn(on: device) }
    }

    // MARK: - Signing in

    private func beforeSignIn(on device: SourceOffer.Host) async -> Stage {
        accountCredentials = nil
        let ask = await gateway.credentialsAsk(for: offer, on: device) {
            catalogue.source(offer, account: $0) != nil
        }
        return ask.map { .credentials($0) } ?? .signIn
    }

    func submitCredentials(_ fields: [String: String]) {
        guard case .credentials(let ask) = stage, let device else { return }
        credentialsProblem = nil
        if ask.isAccount {
            accountCredentials = fields
            go(to: .signIn)
            return
        }
        isSavingCredentials = true
        perform(nil) { [self] in
            defer { isSavingCredentials = false }
            do {
                try await gateway.saveCredentials(fileKey: ask.spec.fileKey, deviceId: device.id, fields: fields)
                return .signIn
            } catch {
                credentialsProblem = AddSourceFailure.message(for: error)
                return nil
            }
        }
    }

    func retrySignIn() {
        guard let device else { return }
        perform(.working(AddSourceCopy.starting)) { [self] in await beforeSignIn(on: device) }
    }

    func changeCredentials() {
        guard let fileKey = offer.credentials?.fileKey else { return }
        askForCredentials(fileKey, again: true)
    }

    private func askForCredentials(_ fileKey: String, again: Bool = false) {
        guard let device else { return }
        perform(.working(AddSourceCopy.checking)) { [self] in
            guard var ask = try await gateway.credentialsAsk(fileKey: fileKey, on: device) else {
                return .failed(AddSourceCopy.errorFallback)
            }
            ask.opensOnFields = again
            return .credentials(ask)
        }
    }

    private func runSignIn() {
        guard let device else { return }
        let signIn = SourceSignIn(gateway: gateway)
        self.signIn = signIn
        signedIn = nil
        let request = SignInRequest(
            sourceType: offer.id,
            deviceId: device.id,
            params: params.isEmpty ? nil : params,
            credentials: accountCredentials
        )
        Task { [weak self, acceptsAuthCode = offer.acceptsAuthCode] in
            let outcome = await signIn.run(request, acceptsAuthCode: acceptsAuthCode)
            guard let self, self.signIn === signIn, !hasLeft else { return }
            self.signIn = nil
            settle(outcome)
        }
    }

    private func settle(_ outcome: SourceSignIn.Outcome) {
        switch outcome {
        case .cancelled: break
        case .failed(let problem):
            if let fileKey = problem.missingCredentials {
                askForCredentials(fileKey)
            } else {
                stage = .signInFailed(problem)
            }
        case .finished(let record):
            guard !record.accountIds.isEmpty else {
                stage = .signInFailed(.init(message: AddSourceCopy.signInFailed))
                return
            }
            signedIn = record
            let next = AccountOffer.afterSignIn(record.accountIds, offer: offer, catalogue: catalogue)
            if let choice = next.choose { stage = .choose(choice) } else { add(next.add) }
        }
    }

    // MARK: - Adding

    private var memberParams: [String: String] {
        params.filter { offer.memberNames.contains($0.key) }
    }

    /// The source's name, with its account when it has one of its own.
    private func named(_ sourceId: String) -> String {
        ownAccount(sourceId).map { "\(offer.name) (\($0))" } ?? offer.name
    }

    /// The account a source reads, unless it is simply what is on its computer.
    private func ownAccount(_ sourceId: String) -> String? {
        let account = sourceAccountOf(sourceId)
        return account.isEmpty || account == "local" ? nil : account
    }

    private func signInReport() -> AddSourceReport {
        AddSourceReport(notices: signedIn?.notices ?? [], accessEndsAt: signedIn?.accessEndsAt)
    }

    /// Settles every account on the chosen computer. One that cannot be is
    /// reported beside the ones that were, instead of stopping them.
    private func register(_ accounts: [String]) async -> Stage? {
        guard let device else { return nil }
        let known = accounts.compactMap { catalogue.source(offer, account: $0) }
        let fresh = accounts.filter { catalogue.source(offer, account: $0) == nil }
        var report = signInReport()
        for source in known {
            if fresh.isEmpty, known.count == 1, needsModeFirst(source, on: device) {
                joinAfterEnabling = device
                return .enable(source, mode: offer.multiDeviceMode)
            }
            await settle(source, on: device, into: &report)
        }
        if !fresh.isEmpty { await add(fresh, on: device, into: &report) }
        onChange()
        return report.lines.isEmpty ? .notice(AddSourceCopy.alreadySetUp(offer.name, device.name)) : .done(report)
    }

    /// Whether the one source there is has to take on its type's way of
    /// sharing before this computer can join it.
    private func needsModeFirst(_ source: ListedSource, on device: SourceOffer.Host) -> Bool {
        offer.singleInstance && offer.multiDeviceMode != "exclusive" && source.multiDeviceMode == "exclusive"
            && source.enabled && !source.isHosted(by: device.id)
    }

    private func settle(_ source: ListedSource, on device: SourceOffer.Host, into report: inout AddSourceReport) async {
        do {
            switch ExistingAccountChoice(source, deviceId: device.id, catalogue: catalogue) {
            case .refused(let reason):
                report.refuse(named(source.id), reason)
            case .member where signedIn == nil:
                report.refuse(named(source.id), AddSourceCopy.refusedMember(device.name))
            case .member:
                // The computer still runs on the sign-in this one replaced.
                try await gateway.finishSigningInAgain(
                    deviceId: device.id, providerType: offer.provider.id, accountId: source.accountId
                )
                report.renew(offer.name, account: ownAccount(source.id))
            case .join:
                try await gateway.joinSource(sourceId: source.id, deviceId: device.id, params: memberParams)
                report.join(named(source.id), by: device, mode: source.multiDeviceMode)
            }
        } catch {
            report.refuse(named(source.id), AddSourceFailure.message(for: error))
        }
    }

    private func add(_ accounts: [String], on device: SourceOffer.Host, into report: inout AddSourceReport) async {
        do {
            let added = try await gateway.addSource(AddSourceRequest(
                deviceId: device.id,
                descriptorId: offer.id,
                accountIds: accounts,
                params: params.isEmpty ? nil : params,
                settings: settings.isEmpty ? nil : settings
            ))
            for id in added {
                // An account found on the computer was never signed in to, so the source's name carries it.
                if signedIn == nil {
                    report.add(named(id))
                } else {
                    report.add(offer.name, account: ownAccount(id))
                }
            }
        } catch {
            let reason = AddSourceFailure.message(for: error)
            for account in accounts {
                report.refuse(named("\(offer.id):\(account)"), reason)
            }
        }
    }
}
