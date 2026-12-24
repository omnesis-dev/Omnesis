// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// Where a source's one-time history import stands.
enum HistoryImportPhase: Equatable {
    case form
    case running(HistoryImportProgress?, cancelling: Bool)
    case done(HistoryImportSummary)
    /// Ended without importing everything, and why.
    case failed(String)
    case cancelled

    var isRunning: Bool {
        if case .running = self { return true }
        return false
    }
}

/// Starts a source's history import and follows it. The import runs on the
/// computer that hosts the source, so closing the sheet or leaving the source
/// does not stop it: coming back shows it as it stands.
@available(iOS 17.0, *)
@MainActor
@Observable
final class HistoryImportModel {
    /// What an import needs from the paired gateway.
    struct Gateway {
        var start: @MainActor (_ values: [String: String]) async throws -> String
        var follow: @MainActor (
            _ flowId: String,
            _ onEvent: @escaping @MainActor (HistoryImportEvent) -> Void
        ) async throws
            -> Void
        var cancel: @MainActor (_ flowId: String) async throws -> Void
    }

    private(set) var phase: HistoryImportPhase
    @ObservationIgnored private var flowId: String?
    @ObservationIgnored private var work: Task<Void, Never>?

    init(phase: HistoryImportPhase = .form) {
        self.phase = phase
    }

    deinit {
        work?.cancel()
    }

    func start(_ values: [String: String], gateway: Gateway) {
        guard !phase.isRunning else { return }
        phase = .running(nil, cancelling: false)
        work = Task { [weak self] in
            do {
                let flowId = try await gateway.start(values)
                self?.flowId = flowId
                try await gateway.follow(flowId) { self?.apply($0) }
            } catch is CancellationError {
                return
            } catch {
                self?.fail(error)
            }
        }
    }

    /// Ask the computer to stop. What it already imported stays.
    func cancel(gateway: Gateway) async {
        guard let flowId, case .running(let progress, cancelling: false) = phase else { return }
        phase = .running(progress, cancelling: true)
        do {
            try await gateway.cancel(flowId)
            guard phase.isRunning else { return }
            work?.cancel()
            end(.cancelled)
        } catch {
            // Still running as far as anyone knows, so the button comes back.
            if case .running(let latest, _) = phase { phase = .running(latest, cancelling: false) }
        }
    }

    /// Back to the form, once an import ended.
    func reset() {
        if !phase.isRunning { phase = .form }
    }

    private func apply(_ event: HistoryImportEvent) {
        guard case .running(_, let cancelling) = phase else { return }
        switch event {
        case .progress(let progress): phase = .running(progress, cancelling: cancelling)
        case .finished(let summary): end(.done(summary))
        case .failed(let reason): end(.failed(reason ?? SourceAdminCopy.importDidNotStart))
        }
    }

    private func fail(_ error: Error) {
        guard phase.isRunning else { return }
        // Once started, "not found" means the gateway no longer knows the import.
        let forgotten = flowId != nil && error as? GatewayClient.Error == .notFound
        end(.failed(forgotten ? SourceAdminCopy.importUnknown : gatewayActionError(error)))
    }

    private func end(_ phase: HistoryImportPhase) {
        flowId = nil
        self.phase = phase
    }
}

/// The history imports of the paired gateway's sources, kept while the app
/// runs so that leaving a source's page never loses one.
@available(iOS 17.0, *)
@MainActor
final class HistoryImports {
    private var models: [String: HistoryImportModel] = [:]

    func model(for sourceId: String) -> HistoryImportModel {
        if let model = models[sourceId] { return model }
        let model = HistoryImportModel()
        models[sourceId] = model
        return model
    }

    /// Stops following every import, as when the phone is unpaired. What runs
    /// on a computer goes on there.
    func forgetAll() {
        models = [:]
    }
}
