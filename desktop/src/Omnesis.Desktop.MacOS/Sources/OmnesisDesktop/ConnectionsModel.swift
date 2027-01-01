// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Observation
import Omnesis

struct DesktopAccessEnvelope: Decodable {
    let overview: AccessOverview
    let oauth: OAuth?

    var canConnectFirstAssistant: Bool {
        oauth != nil && !overview.principals.contains { $0.revokedAt == nil }
    }

    struct OAuth: Decodable {
        let resource: String
        let resources: [Resource]?
        struct Resource: Decodable { let resource: String
            let certificatePending: Bool?
            let publiclyTrusted: Bool?
        }
    }

    private enum CodingKeys: String, CodingKey { case oauth }
    init(from decoder: Decoder) throws {
        overview = try AccessOverview(from: decoder)
        oauth = try decoder.container(keyedBy: CodingKeys.self).decodeIfPresent(OAuth.self, forKey: .oauth)
    }
}

extension DesktopRelayReadiness {
    init(_ status: CloudRelayStatus) {
        self.init(
            enabled: status.enabled,
            linked: status.account?.linked,
            certificateState: status.certificate?.state,
            tunnelState: status.tunnel?.state,
            addressReady: status.publicMcp?.ready == true,
            certificateError: status.certificate?.lastError,
            addressError: status.publicMcp?.lastError
        )
    }
}

@MainActor @Observable
final class DesktopConnections {
    var mcpURL: URL?
    var gatewayOrigin: URL?
    var overview: AccessOverview?
    var failure: String?
    /// Whether the secure address can be handed to a new device, as last read.
    var readiness: DesktopRelayReadiness?
    /// Set while every new device waits for the owner's approval after a security incident.
    var hold: DesktopSecurityHold?
    /// What the hold names as its reason: certificate fingerprints or the changed record's digest.
    var holdEvidence: [String] = []
    private var scope: DesktopAPIContext?
    /// Reads may overlap, as when a page is shown again before the read it cancelled has ended: the newest answer counts.
    private var started = 0
    private var answered = 0

    func load(context: DesktopAPIContext) async {
        if scope !== context {
            scope = context
            overview = nil
            mcpURL = nil
            gatewayOrigin = nil
            readiness = nil
            hold = nil
            holdEvidence = []
        }
        guard context.isCurrent else { return }
        started += 1
        let read = started
        failure = nil
        do {
            async let cloudRequest = context.perform { try await $0.admin.cloudRelayStatus() }
            async let accessRequest: DesktopAccessEnvelope = context.request("GET", "admin/access")
            let (cloud, access) = try await (cloudRequest, accessRequest)
            guard scope === context, context.isCurrent, !Task.isCancelled, read > answered else { return }
            answered = read
            overview = access.overview
            readiness = DesktopRelayReadiness(cloud)
            holdEvidence = cloud.incidentHold?.certificates ?? []
            hold = cloud.incidentHold.flatMap { held in
                DesktopSecurityHold(
                    evidence: held.certificates,
                    certificateIncidents: cloud.certificateMonitor?.incidents.compactMap(\.certificateFingerprint) ?? []
                )
            }
            let resources = access.oauth?.resources?.map(\.resource) ?? access.oauth.map { [$0.resource] } ?? []
            let url = try DesktopRelayAddress.mcp(
                enabled: cloud.enabled,
                ready: readiness == .ready,
                advertised: cloud.publicMcp?.url,
                authorizedResources: resources
            )
            mcpURL = url
            gatewayOrigin = try DesktopRelayAddress.gatewayOrigin(mcp: url)
        } catch {
            guard scope === context, context.isCurrent, !Task.isCancelled, read >= answered else { return }
            answered = read
            mcpURL = nil
            gatewayOrigin = nil
            if error is DesktopRelayAddress.Failure, let readiness, readiness != .ready { failure = readiness.message }
            else {
                readiness = nil
                failure = connectionFailureMessage(error, fallback: "Your library connection could not be checked. Try again.")
            }
        }
    }

    /// What a waiting request is decided with. The library already checked the address the assistant
    /// used, and it may have none of its own to hand out.
    func loadOverview(context: DesktopAPIContext) async {
        failure = nil
        do {
            let access: DesktopAccessEnvelope = try await context.request("GET", "admin/access")
            guard context.isCurrent, !Task.isCancelled else { return }
            overview = access.overview
        } catch {
            guard context.isCurrent, !Task.isCancelled else { return }
            overview = nil
            failure = connectionFailureMessage(error, fallback: "This request could not be opened. Try again.")
        }
    }

    /// Only repeat the read-only address lookup. A permission request or pairing code must
    /// never be reissued by the timer. Stop when the person leaves or the library changes.
    func loadReadyAddress(context: DesktopAPIContext, interval: Duration = .seconds(5)) async {
        while context.isCurrent, !Task.isCancelled {
            await load(context: context)
            guard context.isCurrent, !Task.isCancelled, waitingForAddress else { return }
            do { try await Task.sleep(for: interval) } catch { return }
        }
    }

    /// Whether the address is missing only for now: the page keeps checking instead of asking for a retry.
    /// A phone can use the address only once its certificate is issued, so an address that is
    /// advertised but still being set up counts as missing.
    var waitingForAddress: Bool {
        readiness?.resolvesByItself == true
    }
}

@MainActor @Observable
final class DesktopPhonePairing {
    var kind = "ios"
    /// The device a repair code brings back with its sources and history; nil pairs a new phone.
    var repairDeviceId: String?
    var pending: PendingPairing?
    var payload: String?
    /// Phones of this kind that can use the library, online or not, as last read.
    private(set) var observedPhones: [DesktopDevice] = []
    /// The phone that joined with this flow's code: a phone that was not there when the code was
    /// issued or, for a repair, the repaired phone once it is paired again. Nil until that happens.
    private(set) var joined: DesktopDevice?
    var failure: String?
    var working = false
    private var generation = UUID()
    private var observation: Task<Void, Never>?
    /// Every phone of this kind as first read for this code; nil until a read succeeds.
    private var baseline: DesktopDeviceBaseline?
    private struct Issued { let code: String
        let api: DesktopAPI
    }

    private var issued: Issued?
    private var cleanup: (context: DesktopAPIContext, id: UUID)?
    private struct Withdrawal: Hashable {
        let api: ObjectIdentifier
        let code: String
    }

    private var withdrawals: [Withdrawal: Task<Void, Never>] = [:]
    private var presentationClosed = false
    private var creation: Task<Void, Never>?
    /// How long to wait before checking a secure address that is not ready yet again.
    var addressRetryInterval: Duration = .seconds(5)

    /// Whether a code is being prepared or waited for: the code area shows progress, not a button.
    var preparing: Bool {
        creation != nil || working
    }

    private var closing: Task<Void, Never>?

    /// Presentation owns the whole Create operation, including its connection lookup.
    /// `renewal` replaces a code that ran out by itself: it never opens a passkey confirmation the
    /// person didn't ask for, and says a new code needs one instead.
    @discardableResult
    func requestCode(context: DesktopAPIContext, connections: DesktopConnections, renewal: Bool = false) -> Task<Void, Never>? {
        guard !presentationClosed, creation == nil, context.isCurrent else { return nil }
        let task = context.run { [self] scope in
            defer { creation = nil }
            guard !presentationClosed, !Task.isCancelled else { return }
            // Reusable model cancellation must not join this creation task itself.
            await cancel()
            // An address that is only missing for now (still being set up, or reconnecting) is
            // checked again by itself until it is ready, so the person never has to retry.
            while !presentationClosed, scope.isCurrent, !Task.isCancelled {
                await connections.load(context: scope)
                guard !presentationClosed, scope.isCurrent, !Task.isCancelled else { return }
                if let origin = connections.gatewayOrigin, !connections.waitingForAddress {
                    await start(context: scope, gatewayOrigin: origin, renewal: renewal)
                    return
                }
                guard connections.waitingForAddress else { return }
                try? await Task.sleep(for: addressRetryInterval)
            }
        }
        creation = task
        return task
    }

    /// Revoke presentation authority now; join its producer before retiring any issued code.
    @discardableResult
    func closePresentation() -> Task<Void, Never> {
        if let closing { return closing }
        presentationClosed = true
        let previous = creation
        previous?.cancel()
        let task = Task { @MainActor [self] in
            await previous?.value
            await cancel()
        }
        closing = task
        return task
    }

    func start(context: DesktopAPIContext, gatewayOrigin: URL, renewal: Bool = false) async {
        guard !presentationClosed else { return }
        await cancel()
        guard !presentationClosed, context.isCurrent, !Task.isCancelled else { return }
        let api = context.api
        let attempt = UUID()
        generation = attempt
        observation?.cancel()
        payload = nil
        pending = nil
        observedPhones = []
        baseline = nil
        joined = nil
        failure = nil
        working = true
        defer { if generation == attempt { working = false } }
        var minted: PendingPairing?
        do {
            await refreshPhones(context: context)
            guard generation == attempt, !Task.isCancelled else { return }
            let code = try await context.perform(discard: { code, issuingAPI in
                await self.withdraw(code.pairingCode, api: issuingAPI)
            }) { try await (renewal ? $0.admin : $0.stepUpAdmin).createPairing(kind: self.kind, repairDeviceId: self.repairDeviceId) }
            minted = code
            guard generation == attempt else {
                await withdraw(code.pairingCode, api: api)
                return
            }
            issued = Issued(code: code.pairingCode, api: api)
            let cleanupID = try context.retainCleanup { [self] in
                await cancel()
                await withdraw(code.pairingCode, api: api)
            }
            cleanup = (context, cleanupID)
            let plan = try await context.perform { try await $0.admin.pairAddresses(pairingCode: code.pairingCode) }
            // systemTrust allows manual entry. Relay QR codes instead carry the
            // gateway's pin, supplied by buildPairQr for this exact authorized origin.
            guard let address = plan.addresses.first(where: {
                $0.kind == "relay" && $0.usable
                    && DesktopRelayAddress.matchesPhoneAddress($0.gatewayUrl, gatewayOrigin: gatewayOrigin)
            }) else { throw DesktopRelayAddress.Failure.notAvailable }
            let qr = try await context.perform { try await $0.admin.buildPairQr(
                pairingCode: code.pairingCode,
                gatewayUrl: address.gatewayUrl
            ) }
            guard generation == attempt else {
                await withdraw(code.pairingCode, api: api)
                return
            }
            pending = code
            payload = qr
            observation = context.run { [weak self] _ in
                while !Task.isCancelled {
                    do {
                        try await Task.sleep(for: .seconds(2))
                        guard let self, self.generation == attempt else { return }
                        // The page replaces an expired code by itself (`DesktopPairingExpiry`).
                        if Date().timeIntervalSince1970 * 1000 >= Double(code.expiresAt) { return }
                        await self.refreshPhones(context: context)
                    } catch is CancellationError { return }
                    catch {
                        if !Task.isCancelled { self?.failure = "Waiting for your phone. Check your connection, then try again." }
                        return
                    }
                }
            }
        } catch {
            if let minted { await withdraw(minted.pairingCode, api: api) }
            if generation == attempt {
                failure = DesktopStepUpMessage.pairing(error, device: "phone", renewal: renewal)
                    ?? connectionFailureMessage(error, fallback: "This phone could not be connected. Try again.")
                issued = nil
            }
        }
    }

    /// Reads the phones of this kind. The roster does not say which code a phone redeemed, so a
    /// phone counts as joined only when it differs from the first successful read for this code;
    /// a failed read changes nothing.
    func refreshPhones(context: DesktopAPIContext) async {
        let current = generation
        guard let roster = try? await context.perform({ try await $0.devices() }),
              generation == current, !Task.isCancelled else { return }
        let phones = roster.filter { $0.kind == kind }
        observedPhones = phones.filter { $0.revokedAt == nil }
        guard let baseline else {
            baseline = DesktopDeviceBaseline(phones)
            return
        }
        guard joined == nil, issued != nil else { return }
        joined = baseline.joined(phones, repairing: repairDeviceId)
    }

    func cancel() async {
        generation = UUID()
        let previous = observation
        previous?.cancel()
        observation = nil
        payload = nil
        pending = nil
        working = false
        let pending = issued
        issued = nil
        let retirement = cleanup
        await previous?.value
        if let pending { await withdraw(pending.code, api: pending.api) }
        if let retirement {
            retirement.context.releaseCleanup(retirement.id)
            if cleanup?.id == retirement.id { cleanup = nil }
        }
    }

    /// Cleanup authority is only the exact code minted by this instance on its issuing API.
    private func withdraw(_ code: String, api: DesktopAPI) async {
        let key = Withdrawal(api: ObjectIdentifier(api), code: code)
        if let existing = withdrawals[key] {
            await existing.value
            return
        }
        let cleanup = Task { @MainActor in
            do { try await self.revoke(code, api: api) }
            catch { self.failure = "The code could not be withdrawn. It will expire automatically." }
        }
        withdrawals[key] = cleanup
        await cleanup.value
    }

    private func revoke(_ code: String, api: DesktopAPI) async throws {
        try await api.mutate("DELETE", "admin/devices/pair", body: ["pairingCode": code])
    }
}

@MainActor @Observable
final class DesktopAgentAuthorization {
    var code = "" {
        didSet {
            if code != oldValue { clearRequest() }
        }
    }

    private(set) var request: AccessAuthorizationLookupEnvelope?
    private(set) var requestID: UUID?
    /// Until the owner separates them, Answer and Direct share one selection.
    struct SourceChoices {
        var allowed: Set<String> = []
        var includeFuture = false
        var filters = DesktopGrantDraft.Filters()

        mutating func setAllowed(_ id: String, _ value: Bool) {
            if value { allowed.insert(id) } else { allowed.remove(id) }
        }

        mutating func blockAll() {
            allowed = []
            includeFuture = false
        }

        func grant(for capability: String, overview: AccessOverview) throws -> (AccessSourceBoundary, [ScopePolicy]) {
            let available = overview.availableSourceIds
            guard !allowed.isEmpty, allowed.isSubset(of: available) else {
                throw DesktopAPIError.message("Choose at least one connected source to share.")
            }
            let boundary = AccessSourceBoundary(
                mode: includeFuture ? .denylist : .allowlist,
                sourceIds: (includeFuture ? available.subtracting(allowed) : allowed).sorted()
            )
            let policies = filters.shared(by: boundary, levelId: "new", capability: capability)
            guard overview.sourceFilters?.enabled == true || policies.isEmpty else {
                throw DesktopAPIError.message("Filter editing is unavailable. Reopen the connection request.")
            }
            return (boundary, policies)
        }
    }

    private var shared = SourceChoices()
    private var reading: SourceChoices?
    var separateSources = false {
        didSet {
            if separateSources, reading == nil { reading = shared }
        }
    }

    subscript(direct isDirect: Bool) -> SourceChoices {
        get { isDirect && separateSources ? (reading ?? shared) : shared }
        set {
            if isDirect && separateSources { reading = newValue } else { shared = newValue }
        }
    }

    var hasSelectedSources: Bool {
        (allowAnswers || allowDirect || allowNotes)
            && (!allowAnswers || !shared.allowed.isEmpty)
            && (!allowDirect || !self[direct: true].allowed.isEmpty)
    }

    var allowDirect = false
    var allowNotes = false
    var allowAnswers = true
    var reviewedAnswers = true
    var agentAppApprovals: AccessAgentAppApprovals?
    var watches: AccessWatchApproval = .off
    var policyFamilyId = ""
    /// Where its permissions come from, for a request whose library lets the owner choose.
    var choice = DesktopGrantChoice()
    var failure: String?
    /// The last approval was refused because what the owner was shown has changed since.
    private(set) var stale = false
    var busy = false
    enum Decision: Equatable { case approved, denied }
    private(set) var decision: Decision?
    /// The assistant that was allowed, to follow until it signed in.
    private(set) var approved: DesktopApprovedAssistant?
    private var requestContext: DesktopAPIContext?
    private var generation = UUID()
    private static let expired = "This request has expired. Start connecting again in your assistant."

    private func clearRequest() {
        generation = UUID()
        request = nil
        requestID = nil
        requestContext = nil
        shared = SourceChoices()
        reading = nil
        separateSources = false
        allowDirect = false
        allowNotes = false
        allowAnswers = true
        reviewedAnswers = true
        agentAppApprovals = nil
        watches = .off
        policyFamilyId = ""
        choice = DesktopGrantChoice()
        decision = nil
        approved = nil
        failure = nil
        stale = false
    }

    /// Whether it holds a request, or its outcome, that `context` found.
    func holds(_ context: DesktopAPIContext) -> Bool {
        decision != nil || (request != nil && requestContext === context)
    }

    private func isCurrent(_ identity: UUID, code: String, context: DesktopAPIContext) -> Bool {
        generation == identity && self.code == code && context.isCurrent
    }

    @discardableResult
    func requestLookup(context: DesktopAPIContext, overview: AccessOverview) -> Task<Void, Never>? {
        guard !busy, context.isCurrent else { return nil }
        let expectedGeneration = generation
        let enteredCode = code
        let typed = enteredCode.trimmingCharacters(in: .whitespacesAndNewlines)
        return context.run { scope in
            await self.lookup(
                expectedGeneration: expectedGeneration,
                enteredCode: enteredCode,
                context: scope,
                overview: overview
            ) { try await $0.lookup(code: typed) }
        }
    }

    /// Opens a request the overview already lists as waiting, without its code.
    @discardableResult
    func requestLookup(id: String, context: DesktopAPIContext, overview: AccessOverview) -> Task<Void, Never>? {
        guard !busy, context.isCurrent else { return nil }
        let expectedGeneration = generation
        let enteredCode = code
        return context.run { scope in
            await self.lookup(
                expectedGeneration: expectedGeneration,
                enteredCode: enteredCode,
                context: scope,
                overview: overview
            ) { try await $0.lookup(id: id) }
        }
    }

    private func lookup(
        expectedGeneration: UUID,
        enteredCode: String,
        context: DesktopAPIContext,
        overview: AccessOverview,
        find: @escaping @Sendable (AccessClient) async throws -> AccessAuthorizationLookupEnvelope
    ) async {
        // A queued Find action cannot clear consent belonging to a later code or lookup.
        guard !busy, isCurrent(expectedGeneration, code: enteredCode, context: context) else { return }
        clearRequest()
        let identity = generation
        busy = true
        defer { busy = false }
        do {
            let found = try await context.perform { api in
                guard self.isCurrent(identity, code: enteredCode, context: context) else { throw CancellationError() }
                let client = AccessClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
                return try await find(client)
            }
            try context.check()
            guard isCurrent(identity, code: enteredCode, context: context) else { return }
            guard found.request.status == "pending",
                  found.request.expiresAt > Int64(Date().timeIntervalSince1970 * 1000) else {
                throw DesktopAPIError.message(Self.expired)
            }
            request = found
            requestID = identity
            requestContext = context
            policyFamilyId = overview.defaultPolicyFamilyId ?? overview.policyFamilies.first?.id ?? ""
            reviewedAnswers = !policyFamilyId.isEmpty
            allowAnswers = true
            allowDirect = false
            if let proposal = found.connection {
                choice = DesktopGrantChoice(proposal, requiresAnswer: found.request.requiresAnswer, overview: overview)
            }
        } catch {
            if isCurrent(identity, code: enteredCode, context: context) {
                failure = connectionFailureMessage(
                    error,
                    fallback: "No connection request matches this code. Check the code and try again."
                )
            }
        }
    }

    func setFilter(_ policy: ScopePolicy?, sourceId: String, direct: Bool, requestID identity: UUID) {
        guard !busy, requestID == identity, self[direct: direct].allowed.contains(sourceId) else { return }
        self[direct: direct].filters.setPolicy(policy, sourceId: sourceId)
    }

    func needsWatchAccess(in overview: AccessOverview) -> Bool {
        allowAnswers && watches != .off
            && (!shared.includeFuture || shared.allowed != overview.availableSourceIds || !shared.filters.policies.isEmpty)
    }

    /// Whether the assistant's permissions are chosen on the page, as opposed to taken from what the library has.
    var choosesPermissions: Bool {
        request?.connection == nil || choice.access == .new
    }

    /// Why the choice of a connection or access level cannot be allowed yet, or nil.
    func choiceProblem(in overview: AccessOverview) -> String? {
        guard let request, request.connection != nil else { return nil }
        return choice.problem(requiresAnswer: request.request.requiresAnswer, overview: overview)
    }

    func canAllow(in overview: AccessOverview) -> Bool {
        choiceProblem(in: overview) == nil && (!choosesPermissions || (hasSelectedSources && !needsWatchAccess(in: overview)))
    }

    /// The permissions chosen on the page, checked against what the library has now.
    private func newRules(overview: AccessOverview, watchesAvailable: Bool) throws -> [AccessGrantRule] {
        guard let request, allowAnswers || allowDirect || allowNotes, !request.request.requiresAnswer || allowAnswers else {
            throw DesktopAPIError.message("This assistant needs permission to ask Omnesis questions.")
        }
        var rules: [AccessGrantRule] = []
        if allowAnswers {
            if reviewedAnswers {
                guard overview.policyFamilies.contains(where: { $0.id == policyFamilyId }) else {
                    throw DesktopAPIError.message("Choose a current privacy policy for answers.")
                }
            }
            let release: AccessAnswerRelease = reviewedAnswers ? .reviewed(policyFamilyId: policyFamilyId) : .unreviewed
            let (sources, policies) = try shared.grant(for: "answer", overview: overview)
            guard watches == .off || watchesAvailable else {
                throw DesktopAPIError.message("Watches aren’t available. Reopen this request to review the permissions.")
            }
            guard !needsWatchAccess(in: overview) else { throw DesktopAPIError.message(DesktopGrantDraft.watchesNeedAnswerMessage) }
            rules.append(.answer(
                sources: sources, release: release, watches: watches, agentAppApprovals: agentAppApprovals,
                scopePolicies: policies
            ))
        }
        if allowDirect {
            let (sources, policies) = try self[direct: true].grant(for: "direct", overview: overview)
            rules.append(.direct(sources: sources, scopePolicies: policies))
        }
        if allowNotes { rules.append(.notes) }
        return rules
    }

    func decide(
        approve: Bool, requestID identity: UUID, context: DesktopAPIContext, overview: AccessOverview, watchesAvailable: Bool = false
    ) async {
        guard let request, !busy, requestID == identity, generation == identity,
              requestContext === context, context.isCurrent else { return }
        let enteredCode = code
        busy = true
        failure = nil
        stale = false
        defer { busy = false }
        do {
            let decision: AccessAuthorizationDecision
            if approve {
                guard request.request.status == "pending",
                      request.request.expiresAt > Int64(Date().timeIntervalSince1970 * 1000) else {
                    throw DesktopAPIError.message(Self.expired)
                }
                let selection: AccessAuthorizationSelection
                if request.connection != nil {
                    if let problem = choiceProblem(in: overview) { throw DesktopAPIError.message(problem) }
                    selection = try choice.selection(in: overview) {
                        try newRules(overview: overview, watchesAvailable: watchesAvailable)
                    }
                } else {
                    selection = try .connect(
                        rules: newRules(overview: overview, watchesAvailable: watchesAvailable), credentialLabel: request.request.clientName
                    )
                }
                decision = .approve(selection)
            } else { decision = .deny }
            try await context.perform { api in
                guard self.isCurrent(identity, code: enteredCode, context: context), self.requestID == identity,
                      self.requestContext === context else { throw CancellationError() }
                let client = AccessClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
                // An edit after dispatch retires presentation, not the server decision already sent.
                try await client.decide(approvalId: request.request.approvalId, decision: decision)
            }
            try context.check()
            guard isCurrent(identity, code: enteredCode, context: context) else { return }
            let assistant = DesktopApprovedAssistant(
                connectionId: request.connection != nil && choice.access == .replace ? choice.replaced : nil,
                known: Set(overview.principals.map(\.id)), since: Int64(Date().timeIntervalSince1970 * 1000)
            )
            clearRequest()
            self.decision = approve ? .approved : .denied
            approved = approve ? assistant : nil
        } catch {
            if isCurrent(identity, code: enteredCode, context: context) {
                stale = DesktopGrantChoice.isStale(error)
                failure = DesktopGrantChoice.refusal(error)
                    ?? connectionFailureMessage(error, fallback: "This connection could not be saved. Try again.")
            }
        }
    }
}

/// Only the gateway's human error envelope and known local guidance are displayable here.
private func connectionFailureMessage(_ error: Error, fallback: String) -> String {
    if let message = (error as? GatewayClient.Error)?.gatewayMessage,
       !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return message }
    if let api = error as? DesktopAPIError, let message = api.errorDescription,
       !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return message }
    if let address = error as? DesktopRelayAddress.Failure { return address.localizedDescription }
    return fallback
}
