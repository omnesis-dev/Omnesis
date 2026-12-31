// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Observation

@MainActor @Observable
final class DesktopSourceFlow {
    private(set) var descriptor: DesktopDescriptor
    private(set) var advertisedHosts: [DesktopDescriptor.Host]
    private(set) var descriptorDeviceId: String?
    private(set) var needsDescriptorReview = false
    var isCurrentAPI: (() -> Bool)?
    /// The pages showing this setup. Another one can take over before the first is gone.
    @ObservationIgnored var pages = 0
    private(set) var api: DesktopAPI
    var deviceId: String {
        didSet {
            if oldValue != deviceId {
                generation += 1
                busy = false
                descriptorDeviceId = nil
                observation?.cancel()
                observation = nil
                stopCatching()
                invalidateCollectionAccess()
            }
        }
    }

    private var pathDrafts: [String: [String: String]] = [:]
    var params: [String: String] = [:] {
        didSet {
            if oldValue != params { invalidateCollectionAccess() }
            forgetProblems(oldValue, params)
        }
    }

    /// The values chosen under More settings, by name. One left alone has none.
    var settings: [String: String] = [:] {
        didSet { forgetProblems(oldValue, settings) }
    }

    /// Whether the selected computer applies settings while it adds a source.
    private var appliesSettings = false

    var credentials: [String: String] = [:] {
        didSet { forgetProblems(oldValue, credentials) }
    }

    var accounts: [String] = []
    var selectedAccounts: Set<String> = []
    var flowId: String?
    var auth: AuthSnapshot?
    var answer: [String: String] = [:] {
        didSet {
            if oldValue != answer { answerFailure = nil }
            forgetProblems(oldValue, answer)
        }
    }

    var error: String?
    /// What is wrong with the values of the step on screen, by the name of the field, until they change.
    private(set) var fieldProblems: [String: String] = [:]
    /// Why the answer to the sign-in's question did not get through. The question is still open.
    private(set) var answerFailure: String?
    /// The sign-in worked, for another account than the one this source collects.
    private(set) var signedInElsewhere = false
    /// Shown while the sign-in can't be checked for a passing reason; the watch keeps trying.
    var connectionStatus: String?
    /// The wait before the next sign-in read after that many failed in a row.
    @ObservationIgnored var pollBackoff: (Int) -> Duration = DesktopSourceText.backoff(after:)
    /// How long a sign-in that should finish by itself may take before its step offers to take the
    /// link from the browser's address bar instead.
    @ObservationIgnored var redirectPatience: Duration = .seconds(60)
    /// The browser came back to this Mac, and its answer is on the way to the collecting computer.
    private(set) var signInReturned = false
    /// How the browser came back without access. It is no reason not to offer the sign-in again.
    private(set) var browserRefusal: BrowserRefusal?
    enum BrowserRefusal { case declined, ended }
    @ObservationIgnored private var catcher: DesktopSignInCatcher?
    /// What the sign-in was started without, once it has started over another way.
    @ObservationIgnored private var skippedWays: [String]?
    /// Set from leaving a sign-in for another way until the new one says what it needs.
    private var leavingWay = false
    /// The next sign-in page opens by itself: the person already asked for it.
    @ObservationIgnored var opensNextPage = false
    /// The page open in the browser ends at the library, which alone says when it is done.
    @ObservationIgnored private var endsAtLibrary = false
    /// Shows the app again once the browser is done. Tests record it instead.
    @ObservationIgnored var bringForward: () -> Void = { NSApplication.shared.activate() }
    var busy = false
    var complete = false
    var needsCredentials = false
    var credentialsStep = 0
    /// The steps are where the person registers what a hidden field holds.
    var sawCredentialsSteps = false
    var gatewayOrigin: String?
    var notices: [AuthSnapshot.Notice] = []
    var pendingMove: DesktopSourceSettingsSnapshot?
    var keptPausedAfterMove = false
    /// It finished by moving a source here and added none.
    var moved: Bool {
        complete && addedAccounts.isEmpty && (movingSource != nil || !moveAttemptedAccounts.isEmpty)
    }

    /// The accounts this setup brought into the library.
    var addedAccounts: [String] = []
    /// The accounts that were there before and are collected with a new sign-in.
    var renewedAccounts: [String] = []
    let access = DesktopCollectionAccessFlow()
    var needsAccess = false
    private var unverifiedAccessChoices: Set<String> = []
    let movingSource: DesktopSource?
    private var processedAccounts: Set<String> = []
    private var moveAttemptedAccounts: Set<String> = []
    private let existingAccountId: String?
    private let targetHostId: String?
    private let repairSourceId: String?
    private var credentialsCollected = false
    private var sharedCredentialsSaved = false
    private var freshAccountRequested = false
    private var generation = 0
    private var retryAvailableAt: Date?
    private var observation: Task<Void, Never>?
    private var presentationCleanup: Task<Void, Never>?

    init(
        descriptor: DesktopDescriptor,
        api: DesktopAPI,
        accountId: String? = nil,
        hostId: String? = nil,
        movingSource: DesktopSource? = nil,
        repairSourceId: String? = nil
    ) {
        self.descriptor = descriptor
        advertisedHosts = descriptor.devices ?? []
        self.api = api
        existingAccountId = accountId
        targetHostId = hostId
        self.movingSource = movingSource
        self.repairSourceId = repairSourceId
        deviceId = Self.host(among: descriptor.devices ?? [], target: hostId, local: api.connection.collectorDeviceId)
    }

    private static func host(among hosts: [DesktopDescriptor.Host], target: String?, local: String?) -> String {
        // An explicitly targeted member must never turn into a sibling's sign-in.
        if let target { return hosts.contains(where: { $0.id == target }) ? target : "" }
        return hosts.first(where: { $0.id == local })?.id ?? hosts.first?.id ?? ""
    }

    /// A value that changed is no longer the one a problem was about.
    private func forgetProblems(_ old: [String: String], _ new: [String: String]) {
        guard !fieldProblems.isEmpty, old != new else { return }
        fieldProblems = fieldProblems.filter { old[$0.key] == new[$0.key] }
    }

    /// No computer that is on can collect this source, so nothing here can go on until one can.
    var hasNoComputer: Bool {
        deviceId.isEmpty && !complete && !descriptor.hasCompanionGuide
    }

    /// This Mac collects for the library, but not this source: only other computers can.
    var onlyOthersCollect: Bool {
        guard let local = api.connection.collectorDeviceId, !deviceId.isEmpty else { return false }
        return !advertisedHosts.contains { $0.id == local }
    }

    /// Takes the first computer that can collect this source once the library lists one.
    func look(in descriptors: [DesktopDescriptor]) {
        guard hasNoComputer, let hosts = descriptors.first(where: { $0.id == descriptor.id })?.devices else { return }
        advertisedHosts = hosts
        let found = Self.host(among: hosts, target: targetHostId, local: api.connection.collectorDeviceId)
        guard !found.isEmpty else { return }
        error = nil
        deviceId = found
    }

    private func requireRepairTarget(_ current: Int) async throws {
        if let repairSourceId { try await api.requireSourceRepair(repairSourceId, deviceId: deviceId) }
        try check(current)
    }

    /// The settings a new source can be given before its first item, where the computer supports it.
    var addTimeSettings: [DesktopAddTimeSetting] {
        guard appliesSettings, targetHostId == nil, movingSource == nil, !isRepair else { return [] }
        return DesktopAddTimeSetting.offered(by: descriptor)
    }

    /// Whether the form holds anything to change after a sign-in that stopped.
    var asksForDetails: Bool {
        descriptor.params?.isEmpty == false || !addTimeSettings.isEmpty
    }

    private var chosenSettings: [(setting: DesktopAddTimeSetting, value: String)] {
        addTimeSettings.compactMap { item in
            let value = (settings[item.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return value.isEmpty ? nil : (item, value)
        }
    }

    private var selectedParams: [String: String] {
        let names = Set((descriptor.params ?? []).map(\.name))
        return params.filter { names.contains($0.key) }
    }

    private var selectedCredentials: [String: String] {
        var selected: [String: String] = [:]
        for field in descriptor.credentials?.fields ?? [] {
            let value = credentials[field.name] ?? (field.hidden == true && sawCredentialsSteps ? field.default.map(expand) : nil)
            if field.hidden == true, value?.isEmpty != false { continue }
            selected[field.name] = value
        }
        return selected
    }

    private func bindSelectedDescriptor(_ current: Int, requireUnchanged: Bool = false) async throws {
        try check(current)
        let selected = deviceId
        let roster = try await api.devices()
        try check(current)
        guard selected == deviceId,
              let host = roster.first(where: { $0.id == selected && $0.revokedAt == nil && $0.needsPairing != true }) else {
            throw DesktopAPIError
                .message("The selected computer can’t collect this source right now. Make sure it’s on and connected.")
        }
        let fresh = try await api.descriptor(id: descriptor.id, deviceId: selected)
        try check(current)
        guard selected == deviceId else { throw CancellationError() }
        // Only the next setup needs the current guide; a sign-in that is under way goes on without it.
        let same = requireUnchanged ? descriptor.withoutCredentialsGuide == fresh.withoutCredentialsGuide : descriptor == fresh
        appliesSettings = host.capabilities?.sourceSettings == true
        let changed = !same || (descriptorDeviceId != nil && descriptorDeviceId != selected)
        let wasBound = descriptorDeviceId != nil
        if changed {
            descriptor = fresh
            descriptorDeviceId = selected
            credentialsCollected = false
            sharedCredentialsSaved = false
            needsCredentials = false
            access.invalidateEvidenceKeepingDenial()
            unverifiedAccessChoices = []
        }
        descriptor = fresh
        descriptorDeviceId = selected
        if let spec = fresh.credentials { credentials = spec.current(credentials) }
        if requireUnchanged, wasBound, changed {
            needsDescriptorReview = true
            throw DesktopAPIError
                .message("This source’s settings changed on the selected computer. Review them before connecting.")
        }
    }

    func prepareSelectedDevice() async {
        guard !descriptor.hasCompanionGuide else { return }
        guard isCurrentAPI?() != false else { return }
        guard !busy, !deviceId.isEmpty, descriptorDeviceId != deviceId else { return }
        busy = true
        let current = generation
        defer { if generation == current { busy = false } }
        do { try await bindSelectedDescriptor(current) }
        catch is CancellationError {} catch {
            if current == generation { self.error = DesktopSourceText.plain(error, fallback: Self.fallback) }
        }
    }

    /// Goes on with what was entered, and a sign-in under way, through the same library's new credential.
    func follow(_ next: DesktopAPI) {
        api = next
        guard let target = access.target else { return }
        access.configure(target, api: next)
        Task { [weak self] in
            guard let self, api === next else { return }
            await access.check(api: next)
        }
    }

    func invalidatePresentation() {
        generation += 1
        observation?.cancel()
        observation = nil
        stopCatching()
        access.invalidateSelection()
        descriptorDeviceId = nil
        busy = false
        leavingWay = false
        credentials = [:]
        let previous = flowId
        flowId = nil
        auth = nil
        if let previous {
            let joining = presentationCleanup
            let api = api
            presentationCleanup = Task {
                await joining?.value
                try? await api.mutate("POST", "admin/auth-flows/\(pathPart(previous))/cancel")
            }
        }
    }

    func expand(_ text: String) -> String {
        text.replacingOccurrences(of: "{gatewayOrigin}", with: gatewayOrigin ?? "{gatewayOrigin}")
    }

    func begin() async {
        guard !descriptor.hasCompanionGuide else { return }
        guard isCurrentAPI?() != false else { return }
        guard !needsDescriptorReview else { return }
        guard !busy, !complete else { return }
        guard !deviceId.isEmpty else { error = "No computer connected to your library can collect this source yet."
            return
        }
        busy = true
        error = nil
        fieldProblems = [:]
        leavingWay = false
        let current = generation
        defer { if generation == current { busy = false } }
        do {
            try await bindSelectedDescriptor(current)
            guard !descriptor.hasCompanionGuide else { return }
            try await requireRepairTarget(current)
            fieldProblems = try await api.problems(
                in: params, for: descriptor.params ?? [], descriptorId: descriptor.id, deviceId: deviceId
            ) { try check(current) }
            for (item, value) in chosenSettings {
                fieldProblems[item.id] = item.problem(with: value)
            }
            guard fieldProblems.isEmpty else { return }
            guard try await checkCollectionAccess(current, account: existingAccountId) else { return }
            if try await collectCredentialsIfNeeded(current) { return }
            try check(current)
            // Existing brokered/local accounts are offered before starting a fresh sign-in.
            if descriptor.hasDiscover, existingAccountId == nil, !freshAccountRequested {
                do {
                    struct Discovered: Decodable { let accounts: [String] }
                    let result: Discovered = try await api.request("POST", "admin/sources/discover", body: [
                        "descriptorId": descriptor.id, "deviceId": deviceId,
                    ])
                    try check(current)
                    let existing = try await api.sources()
                    try check(current)
                    let proven = (descriptor.params ?? []).compactMap { param -> String? in
                        guard !(params[param.name] ?? "").isEmpty else { return nil }
                        return param.provesLocalAvailabilityForAccount
                    }
                    accounts = Array(Set(result.accounts + proven)).sorted().filter { account in
                        !existing
                            .contains {
                                $0.type == descriptor.id && $0.accountId == account && $0
                                    .enabled && ($0.deviceId == deviceId || $0.members?.contains(deviceId) == true)
                            }
                    }
                    selectedAccounts = Set(accounts)
                    if !accounts.isEmpty { return }
                    if !descriptor.hasAuthFlow {
                        throw DesktopAPIError.message(result.accounts.isEmpty
                            ? "Omnesis found no account to connect on this computer."
                            : "Every account on this computer is already connected.")
                    }
                } catch is CancellationError { throw CancellationError() }
                catch { if !descriptor.hasAuthFlow { throw error } }
            }
            try check(current)
            if descriptor.hasAuthFlow {
                try await startAuthentication(current)
            } else {
                if descriptor.hasResolveAccountId == true {
                    struct Resolved: Decodable { let accountId: String }
                    let result: Resolved = try await api.request("POST", "admin/sources/resolve-account", body: [
                        "descriptorId": descriptor.id, "deviceId": deviceId, "params": selectedParams,
                    ])
                    try check(current)
                    accounts = [result.accountId]
                } else { accounts = ["local"] }
                selectedAccounts = Set(accounts)
                try await addAccounts(current)
            }
        } catch is CancellationError {}
        catch { if generation == current { self.error = DesktopSourceText.plain(error, fallback: Self.fallback) } }
    }

    private func check(_ current: Int) throws {
        guard generation == current, !Task.isCancelled, isCurrentAPI?() != false else { throw CancellationError() }
    }

    private func collectCredentialsIfNeeded(_ current: Int) async throws -> Bool {
        guard !descriptor.hasCompanionGuide else { throw DesktopAPIError.message("Open companion setup to continue.") }
        guard let spec = descriptor.credentials else { return false }
        if credentialsCollected {
            if spec.perAccount != true, !sharedCredentialsSaved {
                try await requireRepairTarget(current)
                try await api.mutate(
                    "POST",
                    "admin/credentials/\(pathPart(spec.fileKey))",
                    body: ["deviceId": deviceId, "fields": selectedCredentials]
                )
                try check(current)
                // What was chosen is no secret, and is offered again when the credentials are reviewed.
                let hidden = Set(spec.fields.filter { $0.hidden == true }.map(\.name))
                credentials = spec.current(credentials).filter { hidden.contains($0.key) }
                sharedCredentialsSaved = true
            }
            return false
        }
        guard spec.required == true || spec.perAccount == true else { return false }
        struct Entry: Decodable {
            let fileKey: String
            let configured: Bool
            let brokeredAccounts: [String]?
        }
        let status: DesktopAPI.Rows<Entry> = try await api.request("GET", "admin/credentials?deviceId=\(pathPart(deviceId))")
        try check(current)
        let entry = status.items.first { $0.fileKey == spec.fileKey }
        if spec.perAccount != true, entry?.configured == true { return false }
        if !freshAccountRequested, let brokered = entry?.brokeredAccounts, !brokered.isEmpty {
            let existing = try await api.sources()
            try check(current)
            if brokered
                .contains(where: { account in
                    !existing.contains(where: { $0.type == descriptor.id && $0.accountId == account })
                }) { return false }
        }
        // The collector remains authoritative if a legacy gateway omits this entry.
        guard entry != nil else { return false }
        if spec.fields
            .contains(where: { ($0.default ?? "").contains("{gatewayOrigin}") || ($0.placeholder ?? "").contains("{gatewayOrigin}") }) ||
            spec.wizard?.steps.contains(where: { $0.body.contains("{gatewayOrigin}") }) == true {
            struct Config: Decodable { let config: Body
                struct Body: Decodable { let gateway: Gateway? }
                struct Gateway: Decodable { let publicBaseUrl: String? }
            }
            let config: Config = try await api.request("GET", "admin/config")
            try check(current)
            gatewayOrigin = SourceValidation.publicOrigin(config.config.gateway?.publicBaseUrl)
            if gatewayOrigin == nil {
                struct Account: Decodable {
                    let publicOrigin: String?
                    let account: Link?
                    struct Link: Decodable { let linked: Bool }
                }
                let status: Account = try await api.request("GET", "admin/cloud-relay")
                try check(current)
                if status.account?.linked == true { gatewayOrigin = SourceValidation.publicOrigin(status.publicOrigin) }
            }
            guard gatewayOrigin != nil
            else {
                throw DesktopAPIError
                    .message(
                        "This provider needs your library’s public address. Connect your Omnesis account in Settings before continuing."
                    )
            }
        }
        for field in spec.shownFields where credentials[field.name] == nil {
            if let value = field.default { credentials[field.name] = expand(value) }
        }
        needsCredentials = true
        credentialsStep = 0
        return true
    }

    func selectHost(_ id: String) {
        guard targetHostId == nil, !busy, flowId == nil, deviceId != id else { return }
        // Never send one computer's chosen folders to another computer for validation.
        // Keep the draft available if the person switches back before connecting.
        let memberNames = Set(descriptor.memberScopedParamNames ?? [])
        var next = params
        for field in descriptor.params ?? [] where field.scope == "member" || memberNames.contains(field.name) {
            if field.type == "path" || descriptor.listSetting(for: field)?.of?.kind == "path" {
                pathDrafts[deviceId, default: [:]][field.name] = next.removeValue(forKey: field.name)
            }
        }
        next.merge(pathDrafts.removeValue(forKey: id) ?? [:]) { _, restored in restored }
        params = next
        for item in addTimeSettings where item.setting.kind == "path" || item.setting.of?.kind == "path" {
            settings[item.id] = nil
        }
        deviceId = id
        credentials = [:]
        credentialsCollected = false
        sharedCredentialsSaved = false
        needsCredentials = false
        error = nil
    }

    var canChooseHost: Bool {
        targetHostId == nil
    }

    /// Signing in again to an account Omnesis already collects.
    var isRepair: Bool {
        repairSourceId != nil || (existingAccountId != nil && movingSource == nil)
    }

    func continueCredentials() async {
        guard isCurrentAPI?() != false else { return }
        guard let spec = descriptor.credentials, !busy else { return }
        do {
            error = nil
            var problems: [String: String] = [:]
            for field in spec.shownFields {
                let value = credentials[field.name] ?? ""
                if value.contains("{gatewayOrigin}") {
                    throw DesktopAPIError.message("Your library’s public address is not available yet.")
                }
                problems[field.name] = if value.isEmpty {
                    field.required == false ? nil : "Enter \(field.label.lowercased())."
                } else {
                    SourceValidation.problem(value, pattern: field.pattern, hint: field.patternHint, label: field.label)
                }
            }
            fieldProblems = problems
            guard problems.isEmpty else { return }
            credentialsCollected = true
            needsCredentials = false
            await begin()
        } catch { self.error = DesktopSourceText.plain(error, fallback: Self.fallback) }
    }

    func authenticateAnotherAccount() async {
        guard isCurrentAPI?() != false else { return }
        guard canAuthenticateAnotherAccount, !busy else { return }
        error = nil
        let expectedGeneration = generation + 1
        await cancel(clearCredentials: descriptor.credentials?.perAccount == true)
        guard generation == expectedGeneration, error == nil, !Task.isCancelled else { return }
        accounts = []
        selectedAccounts = []
        answer = [:]
        freshAccountRequested = true
        await begin()
    }

    var canAuthenticateAnotherAccount: Bool {
        !descriptor.hasCompanionGuide && descriptor
            .hasAuthFlow && existingAccountId == nil && movingSource == nil && !complete && !needsDescriptorReview
    }

    var offersAnotherAccountAfterFailure: Bool {
        canAuthenticateAnotherAccount && error != nil && (auth?.state == "error" || !accounts.isEmpty)
    }

    var offersRegistrationRetry: Bool {
        error != nil && auth?.state == "completed" && !signedInElsewhere && !selectedAccounts.isEmpty && !complete
            && !needsDescriptorReview
    }

    /// `ways` are the library's own words for the ways to leave out, as a challenge gave them.
    private func startAuthentication(_ current: Int, without ways: [String]? = nil) async throws {
        guard !descriptor.hasCompanionGuide else { throw DesktopAPIError.message("Open companion setup to continue.") }
        stopCatching()
        browserRefusal = nil
        skippedWays = ways
        opensNextPage = ways != nil
        endsAtLibrary = false
        struct Started: Decodable { let flowId: String }
        var body: [String: Any] = [
            "sourceType": descriptor.id,
            "deviceId": deviceId,
            "params": selectedParams,
            "renders": ["redirect", "code", "qr", "fields", "widget", "wait"],
        ]
        var returns: [String: Any] = ["localhost": "caught", "page": libraryOrigin != nil]
        if let ways { returns["skip"] = ways }
        body["returns"] = returns
        if descriptor.credentials?.perAccount == true { body["credentials"] = selectedCredentials }
        if let existingAccountId { body["accountId"] = existingAccountId }
        try await requireRepairTarget(current)
        let result: Started = try await api.request("POST", "admin/auth-flows", body: body)
        // Even when the sheet closed during start, cancel the newly created remote flow.
        if current != generation || Task.isCancelled {
            try? await api.mutate("POST", "admin/auth-flows/\(pathPart(result.flowId))/cancel")
            throw CancellationError()
        }
        flowId = result.flowId
        accounts = []
        watch(current)
    }

    func add() async {
        guard !descriptor.hasCompanionGuide else { return }
        guard isCurrentAPI?() != false else { return }
        guard !busy else { return }
        busy = true
        error = nil
        let current = generation
        defer { if current == generation { busy = false } }
        do { try await addAccounts(current)
        } catch { if current == generation { self.error = DesktopSourceText.plain(error, fallback: Self.fallback) } }
    }

    private func addAccounts(_ current: Int) async throws {
        guard !descriptor.hasCompanionGuide else { throw DesktopAPIError.message("Open companion setup to continue.") }
        guard !needsDescriptorReview else { throw DesktopAPIError.message("Review the updated source settings before connecting.") }
        try await bindSelectedDescriptor(current, requireUnchanged: true)
        guard !descriptor.hasCompanionGuide else { throw DesktopAPIError.message("Open companion setup to continue.") }
        guard !selectedAccounts.isEmpty else { throw DesktopAPIError.message("Choose at least one account.") }
        let existing = try await api.sources()
        try check(current)
        try await requireRepairTarget(current)
        // Signing in again renews this account alone, whatever else the provider answered with.
        let signedIn = auth?.state == "completed"
        let renewing = signedIn && movingSource == nil ? existingAccountId : nil
        if signedIn, let wanted = movingSource?.accountId ?? renewing, !selectedAccounts.contains(wanted) {
            signedInElsewhere = true
            throw DesktopAPIError.message("You signed in to a different account. Sign in to the one this source collects.")
        }
        for account in renewing.map({ [$0] }) ?? selectedAccounts.sorted() {
            try check(current)
            if processedAccounts.contains(account) { continue }
            let configured = existing.first { $0.type == descriptor.id && $0.accountId == account && DesktopSourceActionPolicy(
                source: $0,
                devices: []
            ).members.contains(deviceId) }
            guard try await checkCollectionAccess(current, account: account, sourceId: configured?.id) else { return }
            if let movingSource, account != movingSource.accountId {
                throw DesktopAPIError.message("Sign in to the same account to move this source. Other accounts can be added separately.")
            }
            if let source = existing.first(where: { $0.type == descriptor.id && $0.accountId == account }) {
                if source.deviceId == deviceId || source.members?.contains(deviceId) == true {
                    if !source.enabled, existingAccountId == nil, movingSource == nil,
                       !moveAttemptedAccounts.contains(account) { try await api.mutate(
                        "PATCH",
                        "admin/sources/\(pathPart(source.id))",
                        body: ["enabled": true]
                    ) } else if isRepair || (source.enabled && movingSource == nil && !moveAttemptedAccounts.contains(account)) {
                        try await loadSignIn(account, current)
                    }
                    if movingSource != nil || moveAttemptedAccounts.contains(account) { keptPausedAfterMove = !source.enabled }
                    continue
                }
                guard let mode = source.multiDeviceMode, ["handoff", "replicated", "partitioned"].contains(mode) else {
                    let settings = try await api.sourceSettings(source.id)
                    _ = try settings.checkedRevision()
                    try check(current)
                    guard settings.source.multiDeviceMode == "exclusive", settings.source.accountId == account else {
                        throw DesktopAPIError.message("This account changed while you were connecting it. Go back and try again.")
                    }
                    auth = nil
                    pendingMove = settings
                    return
                }
                let localNames = Set(descriptor.memberScopedParamNames ?? [])
                    .union((descriptor.params ?? []).filter { $0.scope == "member" }.map(\.name))
                let memberParams = params.filter { localNames.contains($0.key) }
                var body: [String: Any] = ["deviceId": deviceId]
                if !memberParams.isEmpty { body["memberConfig"] = ["params": memberParams] }
                try await api.mutate("POST", "admin/sources/\(pathPart(source.id))/members", body: body)
            } else {
                if movingSource !=
                    nil { throw DesktopAPIError.message("This source was removed in the meantime. Add it again from Sources.") }
                var params = selectedParams, kept: [String: Any] = [:]
                for (item, value) in chosenSettings {
                    if item.omnesis { kept[item.id] = item.wireValue(value) } else { params[item.id] = value }
                }
                var body: [String: Any] = [
                    "descriptorId": descriptor.id, "deviceId": deviceId, "accountIds": [account], "params": params,
                ]
                if !kept.isEmpty { body["settings"] = kept }
                try await api.mutate("POST", "admin/sources/add", body: body)
                addedAccounts.append(account)
            }
        }
        try check(current)
        credentials = [:]
        complete = true
    }

    /// The collector keeps using the sign-in it had until it is told of the new one.
    private func loadSignIn(_ account: String, _ current: Int) async throws {
        guard auth?.state == "completed" else { return }
        try check(current)
        try await api.mutate("POST", "admin/sources/reauth-finalize", body: [
            "deviceId": deviceId, "providerType": descriptor.provider?.id ?? descriptor.id,
            "accountId": account, "sourceType": descriptor.id,
        ])
        if !addedAccounts.contains(account), !renewedAccounts.contains(account) { renewedAccounts.append(account) }
    }

    func confirmMove() async {
        guard isCurrentAPI?() != false else { return }
        guard !busy, let pendingMove else { return }
        busy = true
        error = nil
        let current = generation
        defer { if current == generation { busy = false } }
        do {
            try await bindSelectedDescriptor(current, requireUnchanged: true)
            guard try await checkCollectionAccess(current, account: pendingMove.source.accountId) else { return }
            let memberNames = Set(descriptor.memberScopedParamNames ?? [])
                .union((descriptor.params ?? []).filter { $0.scope == "member" }.map(\.name))
            let sharedFields = (descriptor.params ?? []).filter { !memberNames.contains($0.name) }
            var body: [String: Any] = try [
                "deviceId": deviceId, "expectedRevision": pendingMove.checkedRevision(),
            ]
            if !sharedFields.isEmpty {
                var config = (pendingMove.source.config ?? [:]).mapValues(\.jsonValue)
                var shared: [String: Any] = [:]
                if let existing = pendingMove.source.config?["params"] {
                    guard let object = existing.objectValue
                    else { throw DesktopAPIError.message("The source settings need repair before moving it.") }
                    shared = object.mapValues(\.jsonValue)
                }
                for field in sharedFields {
                    shared[field.name] = params[field.name] ?? ""
                }
                config["params"] = shared
                body["config"] = config
            }
            let local = params.filter { memberNames.contains($0.key) }
            if !local.isEmpty { body["memberConfig"] = ["params": local] }
            try check(current)
            moveAttemptedAccounts.insert(pendingMove.source.accountId)
            try await api.mutate("PATCH", "admin/sources/\(pathPart(pendingMove.source.id))", body: body)
            try check(current)
            keptPausedAfterMove = !pendingMove.source.enabled
            processedAccounts.insert(pendingMove.source.accountId)
            self.pendingMove = nil
            try await addAccounts(current)
        } catch {
            if current == generation {
                self.pendingMove = nil
                self.error = DesktopSourceText.plain(error, fallback: Self.fallback)
            }
        }
    }

    /// Follows the sign-in until it completes or fails. A read that fails for a passing reason is
    /// repeated with a growing wait and shown in `connectionStatus`; only a terminal flow state, or a
    /// refusal the gateway meant, ends the watch.
    private func watch(_ current: Int) {
        observation?.cancel()
        connectionStatus = nil
        observation = Task { [weak self] in
            guard let self, let flowId else { return }
            defer { if generation == current { stopCatching() } }
            var failures = 0
            while !Task.isCancelled {
                do {
                    let next: AuthSnapshot
                    do {
                        next = try await api.request("GET", "admin/auth-flows/\(pathPart(flowId))")
                    } catch let error where DesktopSourceText.isTransient(error) {
                        try check(current)
                        failures += 1
                        _ = DesktopSourceText.plain(error, fallback: Self.fallback) // logs the cause
                        connectionStatus = Self.reconnecting
                        try await Task.sleep(for: pollBackoff(failures))
                        continue
                    }
                    try check(current)
                    failures = 0
                    connectionStatus = nil
                    let changed = next.pendingChallenge?.id != auth?.pendingChallenge?.id
                    auth = next
                    leavingWay = false
                    if changed, next.pendingChallenge != nil { stopCatching() }
                    if changed, endsAtLibrary, next.state != "error" {
                        endsAtLibrary = false
                        bringForward()
                    }
                    if changed {
                        answer = next.pendingChallenge?.challenge.prefill ?? [:]
                        fieldProblems = [:]
                        answerFailure = nil
                    }
                    if next.state == "completed" {
                        notices = next.resolvedNotices ?? []
                        accounts = next.resolvedAccountIds ?? next.resolvedAccountId.map { [$0] } ?? []
                        selectedAccounts = Set(accounts)
                        try await addAccounts(current)
                        return
                    }
                    if next.state == "error" {
                        retryAvailableAt = next.errorDetail?.retryAfterMs.map { Date().addingTimeInterval(Double(max(0, $0)) / 1000) }
                        if next.errorDetail?.code == "missing-credentials", descriptor.credentials != nil {
                            credentialsCollected = false
                            sharedCredentialsSaved = false
                            needsCredentials = true
                        }
                        if let message = next.errorMessage { DesktopSourceText.log(message) }
                        error = failure(of: next)
                        return
                    }
                    try await Task.sleep(for: .seconds(1))
                } catch is CancellationError { return }
                catch {
                    if generation == current, !Task.isCancelled {
                        connectionStatus = nil
                        self.error = DesktopSourceText.plain(error, fallback: Self.fallback)
                    }
                    return
                }
            }
        }
    }

    /// What the person reads about a sign-in that ended with an error.
    private func failure(of ended: AuthSnapshot) -> String {
        if browserRefusal == .declined { return Self.nothingConnected }
        if browserRefusal == .ended { return Self.notConnected }
        let remedy = ended.errorDetail?.remedy
        if wasCancelled, ended.errorMessage?.isEmpty != false, remedy?.isEmpty != false { return Self.nothingConnected }
        guard accessKeyWasRefused || wasCancelled else { return remedy ?? "The sign-in didn’t finish. Try again." }
        // The source names what was refused, which its remedy may leave out. It
        // also says "denied" when a platform turns the account down.
        let said = ended.errorMessage?.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = [said, remedy.flatMap { said?.contains($0) == true ? nil : $0 }].compactMap { $0 }.filter { !$0.isEmpty }
        guard !parts.isEmpty else { return "The provider didn’t accept the details you entered." }
        return parts.map { ".!?…".contains($0.suffix(1)) ? $0 : "\($0)." }.joined(separator: " ")
    }

    /// The sign-in is over, whether or not the source could be added with it.
    var signInEnded: Bool {
        ["error", "completed"].contains(auth?.state ?? "")
    }

    /// The person turned the request down at the provider.
    var wasCancelled: Bool {
        guard auth?.state == "error" else { return false }
        return browserRefusal.map { $0 == .declined } ?? (auth?.errorDetail?.code == "denied")
    }

    /// The provider does not know the access key the person entered, and there is a form to enter it again.
    var accessKeyWasRefused: Bool {
        auth?.state == "error" && auth?.errorDetail?.code == "credential-rejected" && descriptor.credentials != nil
    }

    /// Whether a sign-in opened at `url` in this Mac's browser can end here on behalf of the computer that
    /// collects the source: the library allows it, and the address is one this Mac can listen on. This Mac's
    /// own collector listens for its sign-ins itself.
    func catchesReturn(of url: URL) -> Bool {
        guard auth?.pendingChallenge?.challenge.catchable == true else { return false }
        return deviceId != api.connection.collectorDeviceId
            && DesktopSignInPlan(authorizationURL: url.absoluteString) != nil
    }

    /// Where a sign-in page sends the browser: this library, at an address the person's browser reaches.
    /// Nil when that address is not a safe one to send a sign-in to.
    private var libraryOrigin: String? {
        DesktopReturnPage.origin(api.connection.capture?.url ?? api.connection.url)
    }

    /// What to start over without to have the sign-in end the next way, when there is one.
    var otherWay: [String]? {
        auth?.pendingChallenge?.challenge.otherWay.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// Every way the sign-in can come back, when the library lists them.
    var returnWays: [SourceReturnWay] {
        auth?.pendingChallenge?.challenge.ways?.list ?? []
    }

    /// The sign-in asks for a browser and can start over to end another way.
    var hasAnotherWay: Bool {
        otherWay != nil || !returnWays.isEmpty
    }

    /// The sign-in was left for another way and the new one has not said what it needs.
    var isChangingWay: Bool {
        leavingWay && auth == nil && error == nil
    }

    /// Opens the sign-in at `url` with `browser`, once this Mac is ready for its return. When something
    /// else on this Mac holds the address it returns to, the sign-in goes another way if it can, and
    /// otherwise opens as it would without this Mac listening. True once the page is open.
    func openSignIn(at url: URL, in browser: (URL) -> Bool) async -> Bool {
        let challenge = auth?.pendingChallenge?.challenge
        if await !catchReturn(of: url), let otherWay, otherWay != skippedWays {
            await signIn(without: otherWay)
            return false
        }
        guard auth != nil else { return false }
        var address = url
        if challenge?.via == "page", let page = challenge?.page, let libraryOrigin,
           let start = DesktopReturnPage.start(page, authorizationURL: url.absoluteString, library: libraryOrigin)
           .flatMap(URL.init(string:)) { address = start }
        guard browser(address) else { return false }
        endsAtLibrary = challenge?.catchable == true
            && (challenge?.via == "page" || (challenge?.via == "gateway" && (hasAnotherWay || skippedWays != nil)))
        return true
    }

    /// Leaves this sign-in for one that comes back another way than `ways`, and opens its page.
    func signIn(without ways: [String]) async {
        guard isCurrentAPI?() != false, !busy, let previous = flowId, auth?.pendingChallenge != nil else { return }
        generation += 1
        let current = generation
        observation?.cancel()
        observation = nil
        stopCatching()
        flowId = nil
        auth = nil
        answer = [:]
        error = nil
        connectionStatus = nil
        leavingWay = true
        busy = true
        defer { if generation == current { busy = false } }
        try? await api.mutate("POST", "admin/auth-flows/\(pathPart(previous))/cancel")
        do {
            try check(current)
            try await startAuthentication(current, without: ways)
        } catch is CancellationError {}
        catch { if generation == current { self.error = DesktopSourceText.plain(error, fallback: Self.fallback) } }
    }

    /// Listens for the browser coming back from `url`; called before the page opens. False when something on
    /// this Mac already holds the address, most likely another collector waiting for this very sign-in.
    @discardableResult func catchReturn(of url: URL) async -> Bool {
        guard catchesReturn(of: url), let flowId, let plan = DesktopSignInPlan(authorizationURL: url.absoluteString),
              catcher?.plan != plan else { return true }
        stopCatching()
        let current = generation
        guard let started = await DesktopSignInCatcher.start(plan: plan, pages: Self.returnPages) else {
            return generation != current
        }
        guard generation == current, self.flowId == flowId, catcher == nil else {
            started.close()
            return true
        }
        catcher = started
        Task { [weak self] in
            let returned = await started.result()
            guard let self, catcher === started else { return }
            stopCatching()
            guard let returned else { return }
            signInReturned = true
            bringForward()
            await deliver(returned, to: flowId, current)
        }
        return true
    }

    private func stopCatching() {
        catcher?.close()
        catcher = nil
        signInReturned = false
    }

    /// Hands what the browser brought back to the library, again and again while it cannot be reached: the
    /// provider gives a code only once.
    private func deliver(_ returned: DesktopSignInReturn, to flowId: String, _ current: Int) async {
        var failures = 0
        while generation == current {
            do {
                try await send(returned, to: flowId, current)
                return
            } catch is CancellationError { return }
            catch let error where DesktopSourceText.isTransient(error) {
                guard generation == current else { return }
                failures += 1
                connectionStatus = Self.reconnecting
                try? await Task.sleep(for: pollBackoff(failures))
            } catch {
                guard generation == current else { return }
                signInReturned = false
                // Refused because the sign-in already moved on, which the watch reports.
                if case DesktopAPIError.refusal(status: 409, code: _, message: _) = error { return }
                self.error = DesktopSourceText.plain(error, fallback: Self.fallback)
                return
            }
        }
    }

    private func send(_ returned: DesktopSignInReturn, to flowId: String, _ current: Int) async throws {
        switch returned {
        case .code(let code, let scope):
            try await requireRepairTarget(current)
            var body = ["code": code]
            if let scope { body["scope"] = scope }
            try await api.mutate("POST", "admin/auth-flows/\(pathPart(flowId))/code", body: body)
        case .refused(let denied):
            browserRefusal = denied ? .declined : .ended
            try await api.mutate(
                "POST", "admin/auth-flows/\(pathPart(flowId))/cancel", body: ["reason": denied ? "denied" : "failed"]
            )
        }
    }

    /// Finishes the sign-in at `page` with what the person pasted: its last address, or the code itself.
    private func sendPasted(_ text: String, page: URL?, to flowId: String, _ current: Int) async throws {
        guard let returned = DesktopSignInReturn(pasted: text, authorizationURL: page?.absoluteString) else {
            throw DesktopAPIError.message(Self.otherAddress)
        }
        try await send(returned, to: flowId, current)
    }

    func submitAnswer() async {
        guard isCurrentAPI?() != false else { return }
        guard !busy, let flowId, let pending = auth?.pendingChallenge, pending.expectsAnswer else { return }
        busy = true
        answerFailure = nil
        let current = generation
        defer { if current == generation { busy = false } }
        do {
            try await requireRepairTarget(current)
            let challenge = pending.challenge
            if let deadline = challenge.expiration, deadline < Date() {
                throw DesktopAPIError.message("This sign-in step expired. Cancel and start again.")
            }
            if challenge.kind == "redirect" {
                guard let text = answer["url"], !text.isEmpty else { throw DesktopAPIError.message("Paste the address of the last page.") }
                try await sendPasted(text, page: challenge.url, to: flowId, current)
            } else {
                guard let values = try checkedAnswer(to: challenge) else { return }
                try await api.mutate(
                    "POST",
                    "admin/auth-flows/\(pathPart(flowId))/answer",
                    body: ["challengeId": pending.id, "answer": values]
                )
            }
            try check(current)
            answer = [:]
            error = nil
        } catch { if current == generation { refuseAnswer(error) } }
    }

    /// What the person answered, or nil while an answer isn't what its question asks: `fieldProblems` then says which.
    private func checkedAnswer(to challenge: AuthSnapshot.Challenge) throws -> [String: String]? {
        var given: [String: String] = [:]
        var problems: [String: String] = [:]
        switch challenge.kind {
        case "code":
            let code = (answer["code"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            given["code"] = code
            problems["code"] = code.isEmpty ? "Enter the confirmation code." : SourceValidation.problem(
                code, pattern: challenge.pattern, hint: challenge.patternHint, label: "the code"
            )
        case "fields":
            for field in challenge.fields ?? [] {
                let value = (answer[field.name] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                problems[field.name] = field.problem(with: value)
                if !value.isEmpty { given[field.name] = value }
            }
        default: throw DesktopAPIError.message("This sign-in step cannot accept an answer.")
        }
        fieldProblems = problems
        return problems.isEmpty ? given : nil
    }

    private func refuseAnswer(_ error: Error) {
        switch error {
        case is CancellationError: break
        // Another question already took the place of this one, which the watch reports.
        case DesktopAPIError.refusal(status: 409, code: _, message: _): break
        default: answerFailure = DesktopSourceText.plain(error, fallback: "Omnesis couldn’t send that. Try again.")
        }
    }

    func submitLegacyCode() async {
        guard isCurrentAPI?() != false else { return }
        guard !busy, descriptor.acceptsAuthCode == true, let flowId,
              auth?.pendingChallenge == nil, let text = answer["code"], !text.isEmpty else { return }
        busy = true
        answerFailure = nil
        let current = generation
        defer { if current == generation { busy = false } }
        do {
            try await sendPasted(text, page: auth?.authUrl, to: flowId, current)
            try check(current)
            answer = [:]
        } catch { if current == generation { refuseAnswer(error) } }
    }

    func submitWidgetResult(token: String?, metadata: [String: Any]?) async {
        guard isCurrentAPI?() != false else { return }
        guard let flowId, let token, !token.isEmpty, token.utf8.count <= 16384,
              let metadata, JSONSerialization.isValidJSONObject(metadata),
              let data = try? JSONSerialization.data(withJSONObject: metadata), data.count <= 65536,
              auth?.widget != nil || auth?.pendingChallenge?.challenge.kind == "widget" else { return }
        let current = generation
        do {
            try await requireRepairTarget(current)
            try await api.mutate("POST", "admin/auth-flows/\(pathPart(flowId))/widget-result", body: ["token": token, "metadata": metadata])
            try check(current)
        } catch is CancellationError {}
        catch DesktopAPIError
            .refusal(status: 409, code: _, message: _) { /* The flow may already have completed after an earlier widget result. */ }
        catch { if current == generation { self.error = DesktopSourceText.plain(error, fallback: Self.fallback) } }
    }

    var canRetryAuthentication: Bool {
        if wasCancelled || browserRefusal != nil { return true }
        guard let code = auth?.errorDetail?.code else { return true }
        // An access key leads to the same account every time; signing in leads to the one chosen there.
        if code == "identity-mismatch" { return descriptor.credentials?.perAccount != true }
        return !["unsupported", "insecure-connection", "duplicate"].contains(code)
    }

    func reviewCredentials() async {
        guard isCurrentAPI?() != false else { return }
        guard let spec = descriptor.credentials, !busy else { return }
        await cancel(clearCredentials: false)
        credentialsCollected = false
        sharedCredentialsSaved = false
        credentialsStep = spec.wizard?.steps.count ?? 0
        needsCredentials = true
        error = nil
    }

    func reviewUpdatedSettings() async {
        guard isCurrentAPI?() != false, !busy, needsDescriptorReview else { return }
        generation += 1
        observation?.cancel()
        observation = nil
        // Only completed discovery/authentication or a pending move reaches this boundary.
        flowId = nil
        auth = nil
        accounts = []
        selectedAccounts = []
        needsDescriptorReview = false
        error = nil
        await begin()
    }

    func retry() async {
        guard isCurrentAPI?() != false else { return }
        guard canRetryAuthentication else { return }
        if let retryAvailableAt, retryAvailableAt > Date() {
            error = "The provider asked to wait a little before trying again."
            return
        }
        await cancel(clearCredentials: false)
        auth = nil
        error = nil
        await begin()
    }

    /// Back to the form with what was typed, once a sign-in stopped.
    func startOver() async {
        guard isCurrentAPI?() != false else { return }
        let expected = generation + 1
        await leave()
        guard generation == expected else { return }
        needsCredentials = false
        accounts = []
        selectedAccounts = []
        error = nil
    }

    /// Leaves the page: a sign-in under way ends, and what was typed is there when the page opens again.
    func leave() async {
        credentialsCollected = false
        await cancel(clearCredentials: false)
    }

    func cancel(clearCredentials: Bool = true) async {
        access.cancel()
        generation += 1
        let current = generation
        busy = false
        leavingWay = false
        observation?.cancel()
        observation = nil
        stopCatching()
        let previous = flowId
        flowId = nil
        auth = nil
        pendingMove = nil
        processedAccounts = []
        moveAttemptedAccounts = []
        answer = [:]
        answerFailure = nil
        fieldProblems = [:]
        signedInElsewhere = false
        if clearCredentials { credentials = [:]
            for field in descriptor.params ?? [] where field.type == "secret" {
                params.removeValue(forKey: field.name)
            }
            for item in addTimeSettings where item.setting.kind == "secret" {
                settings[item.id] = nil
            }
            credentialsCollected = false
        }
        let cleanup = presentationCleanup
        presentationCleanup = nil
        await cleanup?.value
        guard !complete else { return }
        addedAccounts = []
        renewedAccounts = []
        guard let previous else { return }
        do { try await api.mutate("POST", "admin/auth-flows/\(pathPart(previous))/cancel") }
        catch { if generation == current { self.error = DesktopSourceText.plain(error, fallback: Self.fallback) } }
    }

    private func checkCollectionAccess(_ current: Int, account: String?, sourceId: String? = nil) async throws -> Bool {
        guard !descriptor.hasCompanionGuide else { return false }
        guard descriptorDeviceId == deviceId
        else { throw DesktopAPIError.message("Omnesis is still getting the selected computer ready. Try again in a moment.") }
        if descriptor.permissionRequirements?.isEmpty == true, !access.unresolvedDenial, !access.memberAccessProblem { needsAccess = false
            return true
        }
        let target = DesktopAccessTarget(
            descriptorId: descriptor.id,
            deviceId: deviceId,
            sourceId: sourceId ?? repairSourceId,
            accountId: account,
            params: sourceId == nil && repairSourceId == nil ? selectedParams : [:]
        )
        access.configure(target, api: api)
        needsAccess = true
        await access.check(api: api)
        try check(current)
        let requestedTrial = (access.observation?.scopeDigest).map { unverifiedAccessChoices.contains(target.id + ":" + $0) } ?? false
        unverifiedAccessChoices = unverifiedAccessChoices.filter { !$0.hasPrefix(target.id + ":") }
        if access.allowsCollection, !access.memberAccessProblem { needsAccess = false
            return true
        }
        if !access.unresolvedDenial, !access.memberAccessProblem, api.connection.collectorDeviceId == target.deviceId,
           access.hasManagedPublicationGuard, [.unavailable, .unsupported].contains(access.state),
           requestedTrial {
            needsAccess = false
            return true
        }
        return false
    }

    func continueAfterAccess() async {
        if !accounts.isEmpty { await add() } else { await begin() }
    }

    private func invalidateCollectionAccess() {
        access.invalidateSelection()
        unverifiedAccessChoices = []
        needsAccess = false
    }

    func tryCollectionToCheckAccess() async {
        guard isCurrentAPI?() != false else { return }
        guard let local = api.connection.collectorDeviceId, let target = access.target, target.deviceId == local,
              access.hasManagedPublicationGuard,
              !access.memberAccessProblem, let digest = access.observation?.scopeDigest, !access.unresolvedDenial, [
                  .unavailable,
                  .unsupported
              ].contains(access.state) else { return }
        unverifiedAccessChoices.insert(target.id + ":" + digest)
        await continueAfterAccess()
    }
}

extension DesktopSourceFlow {
    static let reconnecting = "Omnesis can’t check on the sign-in right now. It keeps trying."
    static let nothingConnected = "Nothing was connected."
    static let notConnected = "The provider ended the sign-in without giving access. Nothing was connected. Try again."
    static let otherAddress = "That isn’t the address this sign-in ended on. Copy it from the last page and paste it again."
    static let returnPages = DesktopSignInCatcher.Pages(
        done: DesktopSignInPage(title: "You can close this page", text: "Omnesis has what it needs. Go back to the app to finish."),
        refused: DesktopSignInPage(title: "Access was not given", text: "Nothing was connected. Go back to Omnesis to try again.")
    )
    static let fallback = "Omnesis couldn’t finish connecting this source. Check that the computer collecting it is on, then try again."
}
