// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
import os

/// "Pause collecting on this Mac" from the menu bar: pauses every source only this Mac collects and
/// remembers which ones, so resuming turns back on exactly those and leaves sources the person paused
/// themselves alone. A source other computers also collect is left running: pausing it would stop
/// them too.
@MainActor @Observable
final class DesktopCollectionPause {
    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "menu")
    private let defaults: UserDefaults
    private(set) var working = false
    /// The sources the menu paused, per library installation.
    private(set) var paused: [String: [String]]

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        paused = (defaults.dictionary(forKey: Self.key) as? [String: [String]]) ?? [:]
    }

    private static let key = "dev.omnesis.desktop.pausedSources"

    /// Sources this Mac alone collects.
    static func local(_ sources: [DesktopSource], collector: String?) -> [DesktopSource] {
        guard let collector else { return [] }
        return sources.filter { $0.deviceId == collector && ($0.members ?? [collector]).allSatisfy { $0 == collector } }
    }

    /// Whether the menu's pause is in effect: something it paused is still paused.
    func isPaused(installation: String?, sources: [DesktopSource]) -> Bool {
        guard let installation, let ids = paused[installation], !ids.isEmpty else { return false }
        return sources.contains { ids.contains($0.id) && !$0.enabled }
    }

    func pause(installation: String, sources: [DesktopSource], collector: String?, context: DesktopAPIContext) async {
        let targets = Self.local(sources, collector: collector).filter(\.enabled)
        await change(targets.map(\.id), enabled: false, context: context)
        remember(installation, ids: (paused[installation] ?? []) + targets.map(\.id))
    }

    func resume(installation: String, sources: [DesktopSource], context: DesktopAPIContext) async {
        let ids = paused[installation] ?? []
        let targets = sources.filter { ids.contains($0.id) && !$0.enabled }.map(\.id)
        await change(targets, enabled: true, context: context)
        remember(installation, ids: [])
    }

    private func change(_ ids: [String], enabled: Bool, context: DesktopAPIContext) async {
        working = true
        defer { working = false }
        for id in ids {
            do {
                try await context.mutateSourceCollection(id, sync: false, enabled: enabled)
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { return }
                Self.log.error("A source could not be \(enabled ? "resumed" : "paused", privacy: .public): \(error.localizedDescription, privacy: .private)")
            }
        }
    }

    private func remember(_ installation: String, ids: [String]) {
        paused[installation] = ids.isEmpty ? nil : Array(Set(ids)).sorted()
        defaults.set(paused, forKey: Self.key)
    }
}
