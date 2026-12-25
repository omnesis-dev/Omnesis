// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// Updates the computer that runs the gateway, and follows it through the restart in the middle.
///
/// The connection drops while the gateway restarts, which is expected and never a failure by
/// itself. The update is called done only once the gateway that answers reports the new version.
@MainActor
@Observable
final class HostUpdateModel {
    enum Phase: Equatable {
        case idle
        /// The gateway was asked to start and has not confirmed it yet.
        case starting(target: String)
        case updating(target: String, reconnecting: Bool)
        case updated(version: String)
        /// The updater finished, yet the gateway still answers with another version.
        case notRunning(target: String, running: String?)
        case failed(target: String, detail: String?)
        /// The gateway did not come back in time.
        case unreachable(target: String)
    }

    private(set) var plan: HostUpdateSnapshot.Plan?
    private(set) var version: String?
    private(set) var loaded = false
    private(set) var loadError: Error?
    private(set) var failure: Error?
    private(set) var phase: Phase = .idle
    /// The update the owner is asked to confirm, read again just before asking.
    var confirming: HostUpdateSnapshot.Plan?
    let frozen: Bool

    /// How long the gateway may stay away, or keep its old version, before the screen says so.
    static let patience: Duration = .seconds(900)
    static let settling: Duration = .seconds(90)

    @ObservationIgnored private let clock: any Clock<Duration>
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private var lastHeard: Date?
    @ObservationIgnored private var finishedAt: Date?

    init(clock: any Clock<Duration> = ContinuousClock(), now: @escaping () -> Date = Date.init) {
        self.clock = clock
        self.now = now
        frozen = false
    }

    /// A fixed state for previews.
    init(plan: HostUpdateSnapshot.Plan?, version: String?, phase: Phase = .idle, loadError: Error? = nil) {
        self.plan = plan
        self.version = version
        self.phase = phase
        self.loadError = loadError
        loaded = loadError == nil
        clock = ContinuousClock()
        now = Date.init
        frozen = true
    }

    var following: Bool {
        switch phase {
        case .starting, .updating: true
        default: false
        }
    }

    func load(_ admin: AdminClient?) async {
        guard !frozen, !following, let admin else { return }
        do {
            let snapshot = try await admin.hostUpdate()
            version = try await admin.runningGatewayVersion() ?? version
            loadError = nil
            loaded = true
            plan = snapshot.plan
            if case .unreachable(let target) = phase { phase = version == target ? .updated(version: target) : .idle }
            if let operation = snapshot.operation, operation.active {
                await follow(operation, admin)
            } else if phase == .idle, let operation = snapshot.operation, operation.state == "failed",
                      operation.targetVersion != version {
                phase = .failed(target: operation.targetVersion, detail: operation.detail)
            }
        } catch {
            if !Task.isCancelled { loadError = error }
        }
    }

    /// Reads the plan again, so what is confirmed is what will run.
    func review(_ admin: AdminClient?) async {
        guard !frozen, !following, let admin else { return }
        failure = nil
        do {
            let snapshot = try await admin.hostUpdate()
            plan = snapshot.plan
            if let operation = snapshot.operation, operation.active {
                await follow(operation, admin)
            } else {
                confirming = snapshot.plan.flatMap { $0.supported == false ? nil : $0 }
            }
        } catch {
            failure = error
        }
    }

    func start(_ plan: HostUpdateSnapshot.Plan, _ admin: AdminClient?) async {
        guard !frozen, !following, let admin else { return }
        failure = nil
        phase = .starting(target: plan.targetVersion)
        lastHeard = now()
        finishedAt = nil
        do {
            if let operation = try await admin.startHostUpdate(planId: plan.id) {
                await follow(operation, admin)
            }
        } catch let error as GatewayClient.Error where Self.refused(error) {
            phase = .idle
            failure = error
        } catch {
            // The connection dropped. The update may have started and be restarting the gateway.
            phase = .updating(target: plan.targetVersion, reconnecting: true)
        }
    }

    /// One look at the update under way; the screen calls it every couple of seconds.
    func poll(_ admin: AdminClient?) async {
        guard !frozen, following, let admin, let target else { return }
        do {
            let snapshot = try await admin.hostUpdate()
            lastHeard = now()
            plan = snapshot.plan
            guard let operation = snapshot.operation else {
                // No record of an update: it never started, unless the gateway already moved on.
                await conclude(target: target, admin)
                return
            }
            await follow(operation, admin)
        } catch {
            guard !Task.isCancelled else { return }
            if now().timeIntervalSince(lastHeard ?? now()) > Double(Self.patience.components.seconds) {
                phase = .unreachable(target: target)
            } else {
                phase = .updating(target: target, reconnecting: true)
            }
        }
    }

    /// Follows the update while the screen is shown.
    func run(_ admin: AdminClient?) async {
        while !Task.isCancelled, following {
            await poll(admin)
            try? await clock.sleep(for: .seconds(2))
        }
    }

    /// Whether the gateway itself said no, so nothing started. A proxy or the relay answering for a
    /// gateway that is already gone, or an answer cut short, says nothing about the update.
    private static func refused(_ error: GatewayClient.Error) -> Bool {
        switch error {
        case .serverError(let status, _): status != 502 && status != 504
        case .decoding, .invalidResponse: false
        default: true
        }
    }

    private var target: String? {
        switch phase {
        case .starting(let target), .updating(let target, _): target
        default: nil
        }
    }

    private func follow(_ operation: HostUpdateSnapshot.Operation, _ admin: AdminClient) async {
        lastHeard = now()
        switch operation.state {
        case "succeeded":
            await conclude(target: operation.targetVersion, admin)
        case "failed":
            phase = .failed(target: operation.targetVersion, detail: operation.detail)
        default:
            phase = .updating(target: operation.targetVersion, reconnecting: false)
        }
    }

    /// The updater is done; the version the gateway reports decides whether the update is.
    private func conclude(target: String, _ admin: AdminClient) async {
        do {
            let running = try await admin.runningGatewayVersion()
            version = running ?? version
            if running == target {
                phase = .updated(version: target)
                plan = nil
                return
            }
            // The gateway may still be on its way down to restart.
            let since = finishedAt ?? now()
            finishedAt = since
            phase = now().timeIntervalSince(since) > Double(Self.settling.components.seconds)
                ? .notRunning(target: target, running: running)
                : .updating(target: target, reconnecting: false)
        } catch {
            phase = .updating(target: target, reconnecting: true)
        }
    }
}
