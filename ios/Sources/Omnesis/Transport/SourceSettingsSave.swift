// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How a save of the source settings editor ended.
public struct SourceSettingsSaveReport: Equatable, Sendable {
    public enum Outcome: Equatable, Sendable {
        /// Every change was saved; the message says what happens next, and
        /// the notice, when there is one, why a resync asked for did not start now.
        case saved(String, notice: String?)
        /// The stored values moved since the editor read them; read them again.
        case changedElsewhere
        /// The gateway refused values of one scope, each for the reason
        /// given by setting name, to be shown under that setting.
        case invalid(scope: SettingScope, problems: [String: String])
        /// A change was refused; the message is the gateway's.
        case failed(String)
    }

    /// The newest view any request returned, or the one the save started from.
    public let settings: SourceSettings
    /// The scopes whose changes were saved, so their drafts can go.
    public let savedScopes: [SettingScope]
    public let outcome: Outcome
}

extension SourceSettingsEditing {
    /// The requests a save sends: `changes` in order and, with `resync`, the
    /// ask to read the source again. One change carries the ask itself.
    /// Several go without it, followed by a request that carries nothing
    /// else and names no device, so the gateway reads again every copy the
    /// save reaches rather than only the last device's.
    public static func requests(_ changes: [ScopedSettingsChange], resync: Bool) -> [SourceSettingsChange] {
        var requests = changes.map(\.change)
        guard resync, !requests.isEmpty else { return requests }
        if requests.count == 1 {
            requests[0].resync = true
        } else {
            requests.append(SourceSettingsChange(resync: true))
        }
        return requests
    }

    /// Send `changes` in order, each naming the revision the previous answer
    /// returned, and stop at the first refusal. With `resync`, the source is
    /// read again once they are saved (see `requests`); nothing resyncs
    /// otherwise. A resync the gateway refuses or defers leaves the save a
    /// success, with a notice saying why.
    public static func save(
        _ changes: [ScopedSettingsChange],
        from settings: SourceSettings,
        resync: Bool,
        patch: (SourceSettingsChange) async throws -> SourceSettingsChangeResult
    ) async
        -> SourceSettingsSaveReport {
        var current = settings
        var savedScopes: [SettingScope] = []
        var suggested: [String] = []
        var resyncStarted = false
        var notice: String?
        for (index, request) in requests(changes, resync: resync).enumerated() {
            let scope = changes.indices.contains(index) ? changes[index].scope : nil
            var change = request
            if scope != nil { change.revision = current.revision }
            do {
                let result = try await patch(change)
                current = result.settings
                if let scope { savedScopes.append(scope) }
                suggested += result.resyncSuggested.filter { !suggested.contains($0) }
                resyncStarted = resyncStarted || result.resyncStarted
                if let refused = result.resyncRefused {
                    notice = SourceSettingsCopy.resyncRefused(refused.message)
                } else if result.resyncPending {
                    notice = SourceSettingsCopy.resyncPending
                }
            } catch {
                guard let scope else {
                    // Every value is saved; only the resync asked for after them failed.
                    notice = SourceSettingsCopy.resyncRefused(message(for: error))
                    break
                }
                return SourceSettingsSaveReport(
                    settings: current,
                    savedScopes: savedScopes,
                    outcome: refusal(error, scope: scope, settings: current)
                )
            }
        }
        let labels = suggested.map { name in current.fields.first { $0.name == name }?.label ?? name }
        return SourceSettingsSaveReport(
            settings: current,
            savedScopes: savedScopes,
            outcome: .saved(
                SourceSettingsCopy.savedMessage(resyncStarted: resyncStarted, suggestedLabels: resync ? [] : labels),
                notice: notice
            )
        )
    }

    private static func refusal(_ error: Error, scope: SettingScope, settings: SourceSettings) -> SourceSettingsSaveReport.Outcome {
        if isSettingsChanged(error) { return .changedElsewhere }
        let problems = fieldProblems(for: error, settings: settings)
        return problems.isEmpty ? .failed(message(for: error)) : .invalid(scope: scope, problems: problems)
    }

    /// Whether the gateway refused a change because the settings moved since they were read.
    public static func isSettingsChanged(_ error: Error) -> Bool {
        (error as? GatewayClient.Error)?.gatewayCode == "SETTINGS_CHANGED"
    }

    /// The words to show for a refused request: the gateway's own when it sent some.
    public static func message(for error: Error) -> String {
        if let gateway = error as? GatewayClient.Error {
            if let message = gateway.gatewayMessage { return message }
            if case .serverError(let status, _) = gateway { return "HTTP \(status)" }
        }
        return error.localizedDescription
    }
}
