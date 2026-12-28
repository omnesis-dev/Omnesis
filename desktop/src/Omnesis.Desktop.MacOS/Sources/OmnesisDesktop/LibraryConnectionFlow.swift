// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Observation
import Omnesis

@MainActor @Observable
final class DesktopLibraryConnectionFlow {
    private(set) var status: CloudRelayStatus?
    private(set) var working = false
    private(set) var failure: String?
    private(set) var recheckRequested = false
    private var context: DesktopAPIContext?
    private var generation = UUID()
    private var request: Task<Void, Never>?

    enum Summary: Equatable {
        case loading, signIn, reconnecting, checking, repair, ready
    }

    var readiness: DesktopRelayReadiness? {
        status.map { DesktopRelayReadiness($0) }
    }

    /// Only the coordinator verifies the probe age and certificate expiry. Never turn a
    /// tunnel connection or the acknowledgement of a reconnect into a green setup check.
    func summary(route: DesktopHomeServiceReadiness.Status) -> Summary {
        guard let status, let readiness else { return failure == nil ? .loading : .repair }
        guard CloudRelayPresentation.accountLinked(status) else { return .signIn }
        if recheckRequested { return .reconnecting }
        switch readiness {
        case .notConnected: return .signIn
        case .certificateFailed, .unreachable: return .repair
        case .settingUp: return .checking
        case .reconnecting:
            if status.tunnel?.state == "connecting" { return .reconnecting }
            // The first few missed probes are retried before the server reports an error.
            if status.tunnel?.state == "online", status.publicMcp?.ready == false { return .checking }
            return .repair
        case .ready:
            guard status.tunnel?.state == "online", ["valid", "expiring"].contains(status.certificate?.state ?? "") else { return .repair }
            if route == .checking { return .checking }
            return route == .ready ? .ready : .repair
        }
    }

    func bind(_ context: DesktopAPIContext?) {
        guard self.context !== context else { return }
        cancel()
        self.context = context
        status = nil
        failure = nil
        recheckRequested = false
    }

    func cancel() {
        generation = UUID()
        request?.cancel()
        request = nil
        working = false
    }

    func load() async {
        await perform(reconnect: false, refresh: {})
    }

    func reconnect(refresh: @escaping () -> Void) async {
        await perform(reconnect: true, refresh: refresh)
    }

    private func perform(reconnect: Bool, refresh: @escaping () -> Void) async {
        if let request { await request.value
            return
        }
        guard let context, context.isCurrent else { return }
        let epoch = generation
        working = true
        let task = Task { [weak self] in
            do {
                let fresh: CloudRelayStatus = if reconnect { try await context.perform { try await $0.admin.cloudRelay(.reconnect) } }
                else { try await context.perform { try await $0.admin.cloudRelayStatus() } }
                guard let self, !Task.isCancelled, self.generation == epoch, self.context === context, context.isCurrent else { return }
                self.status = fresh
                self.failure = nil
                self.recheckRequested = reconnect
                if reconnect { refresh() }
            } catch {
                guard let self, !Task.isCancelled, self.generation == epoch, self.context === context, context.isCurrent else { return }
                self.status = nil
                self.recheckRequested = false
                self.failure = "The library’s remote connection could not be confirmed. Check this Mac’s internet connection and try again. Information already available here is kept."
            }
            guard let self, self.generation == epoch else { return }
            self.working = false
            self.request = nil
        }
        request = task
        await task.value
    }
}
