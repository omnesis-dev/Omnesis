// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Observation

@MainActor @Observable
final class DesktopMacServerPowerFlow {
    enum Status: Equatable { case needed, checking, ready, sleepEnabled, onBattery, unavailable }
    private(set) var status = Status.needed
    /// What the last completed check saw, for steps and caveats that depend on the kind of Mac.
    private(set) var observation: DesktopMacServerPowerObservation?
    var laptop: Bool {
        observation?.laptop ?? false
    }

    var autoRestartOff: Bool {
        observation?.autoRestart == false
    }
    var ready: Bool {
        status == .ready
    }

    /// How this Mac comes back after a restart, once a check has read it.
    var restart: DesktopMacServerGuidance.RestartNote? {
        DesktopMacServerGuidance.restart(for: observation)
    }

    /// A laptop that sleeps is a supported library: it pauses and devices catch up when it wakes.
    /// Only a desktop Mac kept as the library needs the person when it sleeps or can't be checked,
    /// or when it could start Omnesis after a restart but doesn't.
    var needsPerson: Bool {
        guard !laptop else { return false }
        return [.sleepEnabled, .onBattery, .unavailable].contains(status) || restart?.needsPerson == true
    }

    /// Whether the last check has an answer that leaves nothing to do.
    var satisfied: Bool {
        switch status {
        case .needed, .checking: false
        case .ready: !needsPerson
        case .sleepEnabled, .onBattery, .unavailable: laptop
        }
    }

    private var generation = UUID()
    private var pending: Task<DesktopMacServerPowerObservation, Never>?
    private var refreshAfterPending = false
    private let probe: @Sendable () async -> DesktopMacServerPowerObservation
    private let observeChanges: Bool
    private var monitoringEnabled = true
    @ObservationIgnored private var watcher: DesktopMacServerPowerWatcher?

    init(probe: (@Sendable () async -> DesktopMacServerPowerObservation)? = nil) {
        if let probe { self.probe = probe
            observeChanges = false
        } else { self.probe = { await DesktopMacServerPowerInspector.check() }
            observeChanges = true
        }
    }

    func refresh() async {
        guard monitoringEnabled else { return }
        guard pending == nil else {
            if status == .needed { refreshAfterPending = true }
            return
        }
        if observeChanges {
            if watcher == nil {
                watcher = DesktopMacServerPowerWatcher { [weak self] in
                    guard let self else { return }
                    self.invalidate()
                    Task { await self.refresh() }
                }
            }
            guard watcher?.start() == true else { invalidate()
                status = .unavailable
                return
            }
        }
        let current = generation
        // A re-check keeps the last answer shown until the new one arrives; only a Mac with no
        // current answer shows that it is checking.
        if status == .needed { status = .checking }
        let probe = probe
        let work = Task { await probe() }
        pending = work
        let result = await withTaskCancellationHandler(operation: { await work.value }, onCancel: { work.cancel() })
        pending = nil
        guard generation == current else {
            if refreshAfterPending {
                refreshAfterPending = false
                // A new request must not inherit the canceled caller that owned the old check.
                let next = Task { await self.refresh() }
                await next.value
            }
            return
        }
        // The page that asked may have closed: the last answer stands until the next check.
        guard !Task.isCancelled else {
            if status == .checking { status = .needed }
            return
        }
        if observation != result { observation = result }
        let next: Status = switch result.status {
        case .ready: .ready
        case .sleepEnabled: .sleepEnabled
        case .onBattery: .onBattery
        case .unavailable: .unavailable
        }
        if status != next { status = next }
    }

    func invalidate() {
        generation = UUID()
        pending?.cancel()
        refreshAfterPending = pending != nil
        status = .needed
    }

    func startMonitoring() async {
        monitoringEnabled = true
        await refresh()
    }

    func stopMonitoring() {
        monitoringEnabled = false
        invalidate()
        refreshAfterPending = false
        watcher?.stop()
    }
}
