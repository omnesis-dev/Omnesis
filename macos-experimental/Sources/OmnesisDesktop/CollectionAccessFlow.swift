// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import CryptoKit
import DesktopCore
import Foundation
import Observation

struct DesktopAccessTarget: Identifiable, Equatable, Encodable {
    let descriptorId: String
    let deviceId: String
    let sourceId: String?
    let accountId: String?
    let params: [String: String]
    var id: String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return SHA256.hash(data: (try? encoder.encode(self)) ?? Data()).map { String(format: "%02x", $0) }.joined()
    }
}

/// A click authorizes one return from Settings. macOS may quit the app before it comes
/// back to the foreground. Only a configured local Full Disk Access visit can cross that
/// launch boundary, and only the first replacement process can use it.
@MainActor
final class DesktopAccessSettingsVisit {
    private static let key = "desktop.pendingFullDiskAccessVisit.v1"
    private struct Receipt: Codable {
        let opened: Date
        let scope: String
    }

    private let defaults: UserDefaults?
    private var current: UUID?
    private var previous: Receipt?

    init(defaults: UserDefaults?) {
        self.defaults = defaults
        if let data = defaults?.data(forKey: Self.key) {
            defaults?.removeObject(forKey: Self.key)
            previous = try? JSONDecoder().decode(Receipt.self, from: data)
        }
    }

    /// Keep no account, file path, source name or credential in preferences. A joined
    /// library may use a different local proxy after the app restarts.
    private func scope(_ target: DesktopAccessTarget, store: DesktopStore) -> String? {
        let state = store.state
        guard store.nativeOwnerReady, store.applicationInstallationCurrent, store.installationIdentityReady,
              state.canOpenLibrary, !state.usesLibraryOnly, state.stopped != true, state.pending == nil,
              let installation = state.installationId, let mode = state.mode, let connection = state.connection,
              store.api?.connection == connection, let app = connection.deviceId, !app.isEmpty,
              !target.deviceId.isEmpty, target.deviceId == connection.collectorDeviceId, target.sourceId != nil,
              mode == "home" || connection.capture != nil else { return nil }
        let parts = [
            installation, mode, app, target.id, connection.capture?.url.absoluteString ?? "", connection.capture?.fingerprint ?? "",
        ]
        guard let data = try? JSONEncoder().encode(parts) else { return nil }
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    func opened(store: DesktopStore, fullDiskTarget: DesktopAccessTarget?, now: Date = Date()) -> UUID {
        let visit = UUID()
        current = visit
        previous = nil
        defaults?.removeObject(forKey: Self.key)
        if let fullDiskTarget, let scope = scope(fullDiskTarget, store: store) {
            if let data = try? JSONEncoder().encode(Receipt(opened: now, scope: scope)) { defaults?.set(data, forKey: Self.key) }
        }
        return visit
    }

    func returned(_ visit: UUID) -> Bool {
        guard current == visit else { return false }
        current = nil
        defaults?.removeObject(forKey: Self.key)
        return true
    }

    /// A fresh probe after launch is mandatory. A transient failure during collector
    /// startup must not cause another restart. Consume before any asynchronous command.
    func recover(
        store: DesktopStore, api: DesktopAPI, flow: DesktopCollectionAccessFlow,
        now: Date = Date(), execute: @MainActor () async throws -> BridgeValue
    ) async {
        guard let previous else { return }
        guard (0..<600).contains(now.timeIntervalSince(previous.opened)) else {
            self.previous = nil
            return
        }
        guard !Task.isCancelled, store.api === api, let context = store.apiContext, context.isCurrent,
              store.localSourceDescriptorsReady, store.permissionContext == store.collectionAccess.context,
              let target = flow.target, store.collectionAccess.flows[target.id] === flow,
              scope(target, store: store) == previous.scope, !flow.waitingForStartup,
              // A transport error is not evidence from the local collector.
              !flow.restarting, let observation = flow.observation else { return }
        let local = store.localDescriptors.first { $0.id == target.descriptorId }?.permissionRequirements
        guard local?.contains(where: { requirement in
            requirement.actions.contains { $0.kind == .settings && $0.category == .fullDiskAccess }
                && requirement.actions.contains { $0.kind == .restart }
        }) == true else { return }
        guard observation.status == .denied || observation.status == .unavailable else {
            self.previous = nil
            return
        }
        guard !store.busy else { return }
        self.previous = nil
        await flow.restartCollector(api: api) {
            try context.check()
            return try await execute()
        }
    }
}

extension DesktopAPI {
    func collectionAccess(_ target: DesktopAccessTarget) async throws -> DesktopPermissionObservation {
        var body: [String: Any] = ["deviceId": target.deviceId, "descriptorId": target.descriptorId]
        if target.sourceId == nil { body["params"] = target.params }
        if let source = target.sourceId { body["sourceId"] = source }
        if let account = target.accountId { body["accountId"] = account }
        let result: DesktopPermissionObservation = try await request("POST", "admin/sources/permissions", body: body)
        guard result.deviceId == target.deviceId, result.descriptorId == target.descriptorId, result.sourceId == target.sourceId,
              result.target == "unverified", result.evidenceDate != nil, result.scopeDigest.range(
                  of: "^[a-f0-9]{64}$",
                  options: .regularExpression
              ) != nil else {
            throw DesktopAPIError.message("The access check answered for a different source or computer. Omnesis checks again.")
        }
        return result
    }
}

@MainActor @Observable
final class DesktopCollectionAccessFlow {
    enum State: Equatable { case needed, checking, available, denied, unavailable, unsupported, notRequired }
    private(set) var target: DesktopAccessTarget?
    private(set) var observation: DesktopPermissionObservation?
    private(set) var state = State.needed
    private(set) var failure: String?
    var navigationMessage: String?
    var restartSuggested = false
    private(set) var restarting = false
    private(set) var unresolvedDenial = false
    private(set) var memberAccessProblem = false
    enum Recovery: Equatable { case idle, waiting, requesting(UUID), failed }
    private(set) var recovery = Recovery.idle
    private var generation = UUID()
    private var request: Task<Void, Never>?
    private var apiIdentity: ObjectIdentifier?
    private var deniedScopeDigest: String?
    private var appliedHealthEvidence: String?
    private var verifiedCollection = false
    // A configured collector can report unavailable until its source instances are loaded.
    // Keep the underlying result unverified and retry promptly during initial discovery.
    static let startupWindow: Duration = .seconds(15)
    private var initialDeadline: ContinuousClock.Instant?
    private(set) var waitingForStartup = false
    /// What the last check found, while a routine recheck of it is pending.
    private var recheckingFrom: State?
    private let probe: @MainActor (DesktopAPI, DesktopAccessTarget) async throws -> DesktopPermissionObservation
    init(probe: @escaping @MainActor (DesktopAPI, DesktopAccessTarget) async throws -> DesktopPermissionObservation = { api, target in
        try await api.collectionAccess(target)
    }) {
        self.probe = probe
    }

    var allowsCollection: Bool {
        verifiedCollection && (state == .available || state == .notRequired)
    }

    /// What the Setup page shows: while a routine recheck of allowed access is pending, the last
    /// answer stays on screen instead of going back to checking. Decisions use `allowsCollection`.
    var shownAllowsCollection: Bool {
        allowsCollection || (state == .checking && [.available, .notRequired].contains(recheckingFrom))
    }

    /// `state` as pages show it: a routine recheck keeps the last answer on screen until the new one.
    var shownState: State {
        if waitingForStartup, !unresolvedDenial, !memberAccessProblem { return .checking }
        return state == .checking ? recheckingFrom ?? .checking : state
    }

    var hasManagedPublicationGuard: Bool {
        observation?.publicationGuard == "managed-v1" && observation?.requirements?.contains(where: \.blocking) == true
    }

    func configure(_ target: DesktopAccessTarget, api: DesktopAPI, startupWindow: Duration = .zero) {
        guard self.target != target || apiIdentity != ObjectIdentifier(api) else { return }
        cancel()
        self.target = target
        recovery = .idle
        initialDeadline = startupWindow > .zero && target.sourceId != nil && target.deviceId == api.connection.collectorDeviceId
            ? ContinuousClock.now.advanced(by: startupWindow) : nil
        waitingForStartup = false
        apiIdentity = ObjectIdentifier(api)
        observation = nil
        verifiedCollection = false
        state = .needed
        failure = nil
        navigationMessage = nil
        restartSuggested = false
        unresolvedDenial = false
        memberAccessProblem = false
        deniedScopeDigest = nil
        appliedHealthEvidence = nil
    }

    func check(api: DesktopAPI) async {
        guard !Task.isCancelled, let target, apiIdentity == ObjectIdentifier(api) else { return }
        if let request {
            await request.value // Includes applying the evidence, not just receiving it.
            return
        }
        let current = generation
        recheckingFrom = allowsCollection || [.denied, .unavailable, .unsupported].contains(state) ? state : nil
        observation = nil // Previous success is not current while fresh evidence is pending.
        verifiedCollection = false
        state = .checking
        failure = nil
        let pending = Task { [self] in
            defer { if generation == current { request = nil
                recheckingFrom = nil
            } }
            do {
                try Task.checkCancellation()
                let result = try await probe(api, target)
                guard !Task.isCancelled, generation == current, self.target == target else { return }
                observation = result
                let allowed = result.allowsCollection
                verifiedCollection = allowed
                switch result.status {
                case .readable: state = allowed ? .available : .unsupported
                case .notRequired: state = allowed ? .notRequired : .unsupported
                case .denied:
                    state = .denied
                    recovery = .waiting
                case .unavailable: state = .unavailable
                case .unsupported: state = .unsupported
                }
                if result.status == .denied { unresolvedDenial = true
                    deniedScopeDigest = result.scopeDigest
                } else if allowed || deniedScopeDigest != result.scopeDigest { unresolvedDenial = false
                    deniedScopeDigest = nil
                }
            } catch {
                guard generation == current else { return }
                if Task.isCancelled { state = .needed
                    return
                }
                state = .unavailable
                failure = "Omnesis can’t check access on that computer right now. Keep it awake and connected; Omnesis keeps checking."
            }
            if let deadline = initialDeadline {
                waitingForStartup = state == .unavailable && ContinuousClock.now < deadline
                if !waitingForStartup { initialDeadline = nil }
            }
        }
        request = pending
        await withTaskCancellationHandler(operation: { await pending.value }, onCancel: { pending.cancel() })
    }

    /// Opening the coach on a healthy source must be read-only. A confirmed grant after a
    /// denial earns one sync request. Only the collector can confirm that it actually ran.
    func requestRecovery(
        api: DesktopAPI,
        retry: Bool = false,
        sync: @MainActor (DesktopAccessTarget) async throws -> Void
    ) async {
        guard let target, target.sourceId != nil, apiIdentity == ObjectIdentifier(api), allowsCollection,
              recovery == (retry ? .failed : .waiting), !Task.isCancelled else { return }
        let attempt = Recovery.requesting(UUID())
        recovery = attempt
        do {
            try await sync(target)
            if recovery == attempt { recovery = .idle }
        } catch {
            if recovery == attempt { recovery = .failed }
        }
    }

    func cancel() {
        generation = UUID()
        request?.cancel()
        request = nil
        restarting = false
        recheckingFrom = nil
        if state == .checking { state = .needed }
    }

    func invalidateEvidenceKeepingDenial() {
        cancel()
        observation = nil
        verifiedCollection = false
        state = .needed
    }

    func invalidateSelection() {
        cancel()
        target = nil
        recovery = .idle
        observation = nil
        verifiedCollection = false
        unresolvedDenial = false
        memberAccessProblem = false
        deniedScopeDigest = nil
        appliedHealthEvidence = nil
        state = .needed
        navigationMessage = nil
    }

    func restartCollector(api: DesktopAPI, execute: @MainActor () async throws -> BridgeValue) async {
        guard let target, apiIdentity == ObjectIdentifier(api), target.deviceId == api.connection.collectorDeviceId, !restarting,
              request == nil else { return }
        let current = generation
        restarting = true
        observation = nil
        verifiedCollection = false
        state = .needed
        defer { if generation == current { restarting = false } }
        do {
            struct Acknowledgement: Decodable { let kind: String
                let status: String
                let deviceId: String
                let permissionRecheckRequired: Bool
            }
            let value = try await execute()
            let ack = try JSONDecoder().decode(Acknowledgement.self, from: JSONEncoder().encode(value))
            guard ack.kind == "desktopCollectorRestart", ack.status == "ready", ack.deviceId == target.deviceId,
                  ack.permissionRecheckRequired else {
                throw DesktopAPIError.message("The collection restart could not be confirmed for this Mac.")
            }
            guard generation == current, !Task.isCancelled else { return }
            navigationMessage = "Collection restarted. Checking its access again…"
        } catch {
            guard generation == current else { return }
            navigationMessage = "The restart was not confirmed. Its access must still be checked; your source choices are kept."
        }
        guard generation == current else { return }
        await check(api: api) // Neither acknowledgment nor cancellation proves file access.
    }

    func foreground(api: DesktopAPI) async {
        // A quick return from System Settings can carry a real permission change.
        // Coalesce the request in check(), without discarding a later activation.
        await check(api: api)
    }

    func observeDenial(scopeDigest: String, checkedAt: String) {
        let key = scopeDigest + ":" + checkedAt
        guard appliedHealthEvidence != key else { return }
        appliedHealthEvidence = key
        initialDeadline = nil
        waitingForStartup = false
        memberAccessProblem = true
        let date = ISO8601DateFormatter()
        date.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let observed = observation, observed.allowsCollection, let prior = observed.evidenceDate,
           let denial = date.date(from: checkedAt) ?? ISO8601DateFormatter().date(from: checkedAt), denial <= prior { return }
        // A changed digest is a different scope: require a new check, never reuse old approval.
        recovery = .idle
        let matches = observation?.scopeDigest == scopeDigest
        cancel()
        observation = nil
        verifiedCollection = false
        state = matches ? .denied : .needed
        unresolvedDenial = matches
        deniedScopeDigest = matches ? scopeDigest : nil
    }

    func observeSuccessfulCollection() {
        if memberAccessProblem, allowsCollection { recovery = .idle }
        memberAccessProblem = false
    }
}

@MainActor @Observable
final class DesktopCollectionAccessRegistry {
    private(set) var flows: [String: DesktopCollectionAccessFlow] = [:]
    private(set) var context = ""
    private var apiIdentity: ObjectIdentifier?
    var ready: Bool {
        flows.values.allSatisfy { $0.allowsCollection && !$0.memberAccessProblem }
    }

    /// `ready` as the Setup page shows it, keeping allowed access shown through a routine recheck.
    var shownReady: Bool {
        flows.values.allSatisfy { $0.shownAllowsCollection && !$0.memberAccessProblem }
    }

    func configure(targets: [DesktopAccessTarget], api: DesktopAPI?, context: String) {
        guard self.context != context else { return }
        let previous = api.map(ObjectIdentifier.init) == apiIdentity ? flows : [:]
        for flow in flows.values {
            flow.invalidateEvidenceKeepingDenial()
        }
        flows = [:]
        self.context = context
        apiIdentity = api.map(ObjectIdentifier.init)
        guard let api else { return }
        for target in targets {
            // Retain known member failures across metadata refreshes. A root check
            // must not erase a descendant denial while collection is retrying.
            let flow = previous[target.id] ?? DesktopCollectionAccessFlow()
            flow.configure(target, api: api, startupWindow: DesktopCollectionAccessFlow.startupWindow)
            flows[target.id] = flow
        }
    }

    func foreground(api: DesktopAPI?) async {
        guard let api, apiIdentity == ObjectIdentifier(api) else { return }
        let expected = context
        let owned = flows
        for flow in owned.values {
            guard !Task.isCancelled, context == expected else { return }
            await flow.foreground(api: api)
        }
    }

    func observe(
        api: DesktopAPI?, refreshInterval: Duration = .seconds(30),
        afterCheck: @MainActor (DesktopCollectionAccessFlow) async -> Void = { _ in }
    ) async {
        guard let api else { return }
        let owned = flows
        let expectedContext = context
        defer {
            if context == expectedContext { for flow in owned.values {
                flow.cancel()
            } }
        }
        var retrying = false
        while !Task.isCancelled {
            for flow in owned.values where !retrying || flow.waitingForStartup {
                guard !Task.isCancelled, context == expectedContext else { return }
                await flow.check(api: api)
                guard !Task.isCancelled, context == expectedContext else { return }
                await afterCheck(flow)
            }
            retrying = owned.values.contains(where: \.waitingForStartup)
            do { try await Task.sleep(for: retrying ? min(refreshInterval, .seconds(3)) : refreshInterval) } catch { return }
        }
    }
}
