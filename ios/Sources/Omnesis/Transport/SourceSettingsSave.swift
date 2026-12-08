// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How a save of the source settings editor ended.
public struct SourceSettingsSaveReport: Equatable, Sendable {
    public enum Outcome: Equatable, Sendable {
        /// Every change was saved; the message says what happens next.
        case saved(String)
        /// The stored values moved since the editor read them; read them again.
        case changedElsewhere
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
    /// Send `changes` in order, each naming the revision the previous answer
    /// returned, and stop at the first refusal. With `resync`, the last
    /// request also reads the source again in place; nothing resyncs
    /// otherwise.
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
        for (index, scoped) in changes.enumerated() {
            var change = scoped.change
            change.revision = current.revision
            if resync, index == changes.count - 1 { change.resync = true }
            do {
                let result = try await patch(change)
                current = result.settings
                savedScopes.append(scoped.scope)
                suggested += result.resyncSuggested.filter { !suggested.contains($0) }
                resyncStarted = resyncStarted || result.resyncStarted
            } catch {
                let outcome: SourceSettingsSaveReport.Outcome = isSettingsChanged(error)
                    ? .changedElsewhere
                    : .failed(message(for: error))
                return SourceSettingsSaveReport(settings: current, savedScopes: savedScopes, outcome: outcome)
            }
        }
        let labels = suggested.map { name in current.fields.first { $0.name == name }?.label ?? name }
        return SourceSettingsSaveReport(
            settings: current,
            savedScopes: savedScopes,
            outcome: .saved(SourceSettingsCopy.savedMessage(
                resyncStarted: resync || resyncStarted,
                suggestedLabels: labels
            ))
        )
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
