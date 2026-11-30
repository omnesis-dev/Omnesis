// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How every surface reads a running sync's progress, so Settings, the
/// sources list, a source's detail and phone setup say the same thing.
///
/// The phase is the source's own words, shown as they arrive; nothing here
/// knows which source it describes.
extension SourceSyncStatus.Progress {
    /// Share done, 0…1: the reported percentage, otherwise processed of
    /// total. Nil when the sync has not said how long its list is — a
    /// running count is not a share of anything.
    public var fraction: Double? {
        if let percentComplete {
            return min(1, max(0, percentComplete / 100))
        }
        guard let total, total > 0, let processed else { return nil }
        return min(1, max(0, Double(processed) / Double(total)))
    }

    /// "2,340 of 5,787" with a total, "1,284" without one, nil before
    /// anything has been counted.
    public var countText: String? {
        guard let processed else { return nil }
        if let total {
            return "\(processed.formatted()) of \(max(total, processed).formatted())"
        }
        return processed > 0 ? processed.formatted() : nil
    }

    /// The phase in words for a person, or nil. `bootstrap` and
    /// `incremental` are the source SDK's names for the kind of cycle, sent
    /// by desktop sources in the same field; they describe no step.
    public var displayPhase: String? {
        guard let phase, !phase.isEmpty, !Self.cycleKinds.contains(phase) else { return nil }
        return phase
    }

    private static let cycleKinds: Set<String> = ["bootstrap", "incremental"]

    /// The one line to show: a source's own `message` as it is; otherwise
    /// the phase and its count ("Checking your library · 2,340 of 5,787"),
    /// the phase alone before anything is counted, or — from a source that
    /// names no phase — the count, as "1,284 photos processed" when it has
    /// no total.
    public func line(unitName: String? = nil) -> String? {
        if let message, !message.isEmpty { return message }
        switch (displayPhase, countText) {
        case (let phase?, let count?): return "\(phase) · \(count)"
        case (let phase?, nil): return phase
        case (nil, let count?):
            guard total == nil else { return count }
            return unitName.map { "\(count) \($0) processed" } ?? "\(count) processed"
        case (nil, nil): return nil
        }
    }
}

extension SourceSyncStatus {
    /// The progress of a sync that is running now; nil in any other state,
    /// where a leftover meter would describe a pass that has ended.
    public var runningProgress: Progress? {
        state == "syncing" ? progress : nil
    }
}
