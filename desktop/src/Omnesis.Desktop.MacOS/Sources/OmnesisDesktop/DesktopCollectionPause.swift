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

    /// Turns one source's collecting on or off.
    typealias Apply = (_ id: String, _ enabled: Bool) async throws -> Void

    @discardableResult func pause(installation: String, sources: [DesktopSource], collector: String?, context: DesktopAPIContext) async -> Int {
        await pause(installation: installation, sources: sources, collector: collector) { id, enabled in
            try await context.mutateSourceCollection(id, sync: false, enabled: enabled)
        }
    }

    @discardableResult func resume(installation: String, sources: [DesktopSource], context: DesktopAPIContext) async -> Int {
        await resume(installation: installation, sources: sources) { id, enabled in
            try await context.mutateSourceCollection(id, sync: false, enabled: enabled)
        }
    }

    /// Records every source it is about to pause before asking, so quitting halfway still lets
    /// Resume find them, then keeps only those that paused, with those it paused before that are
    /// still off. Returns how many could not be paused.
    @discardableResult func pause(installation: String, sources: [DesktopSource], collector: String?, apply: Apply) async -> Int {
        let still = stillPaused(installation, sources: sources)
        let targets = Self.local(sources, collector: collector).filter(\.enabled).map(\.id)
        remember(installation, ids: still + targets)
        let done = await change(targets, enabled: false, apply: apply)
        remember(installation, ids: still + done.changed + done.unsure)
        return targets.count - done.changed.count - done.unsure.count
    }

    /// Turns back on what the pause turned off, and keeps recorded any source that did not turn
    /// back on, so the pause still reads as in effect until it does. Returns how many did not.
    @discardableResult func resume(installation: String, sources: [DesktopSource], apply: Apply) async -> Int {
        let targets = stillPaused(installation, sources: sources)
        let done = await change(targets, enabled: true, apply: apply)
        remember(installation, ids: targets.filter { !done.changed.contains($0) })
        return targets.count - done.changed.count - done.unsure.count
    }

    /// The recorded sources that are still off; a source turned back on elsewhere is no longer the pause's.
    private func stillPaused(_ installation: String, sources: [DesktopSource]) -> [String] {
        let ids = paused[installation] ?? []
        return sources.filter { ids.contains($0.id) && !$0.enabled }.map(\.id)
    }

    /// Applies the change to each source in turn. A cancelled request may or may not have reached
    /// the library, so it and the ones after it are reported as unsure.
    private func change(_ ids: [String], enabled: Bool, apply: Apply) async -> (changed: [String], unsure: [String]) {
        working = true
        defer { working = false }
        var changed: [String] = []
        for (index, id) in ids.enumerated() {
            do {
                try await apply(id, enabled)
                changed.append(id)
            } catch {
                if DesktopPlainFailure.isCancellation(error) { return (changed, Array(ids[index...])) }
                Self.log.error("A source could not be \(enabled ? "resumed" : "paused", privacy: .public): \(error.localizedDescription, privacy: .private)")
            }
        }
        return (changed, [])
    }

    private func remember(_ installation: String, ids: [String]) {
        paused[installation] = ids.isEmpty ? nil : Array(Set(ids)).sorted()
        defaults.set(paused, forKey: Self.key)
    }
}
